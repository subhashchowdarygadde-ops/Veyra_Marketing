import { personalizationContext } from "@veyra-marketing/content-model/render";
import { sql } from "kysely";
import type { Clock } from "../../../shared/clock.js";
import { systemContext, type TenantContext } from "../../../shared/context.js";
import { withTenant, withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueSystemEmail } from "../../../shared/jobs.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import {
  Definition,
  TRIGGERS_BY_EVENT,
  UPDATABLE_FIELDS,
  WAIT_EVENTS,
  dueDateRuns,
  durationMs,
  nextTimeOfDay,
  triggerMatches,
  type Condition,
  type Node,
} from "../domain/definition.js";
import { evaluate, needs, type ContactFacts } from "../domain/evaluate.js";
import { notificationEmail } from "../domain/notify.js";
import type { JourneyPorts } from "./ports.js";
import { STEP_ATTEMPTS, endRun, logStep, scheduleStep } from "./runs.js";

const CONSUMER = "journeys";
/** Events older than this are not routed (after an outage, contacts do not enter days late). */
const ROUTE_LOOKBACK_MS = 2 * 86_400_000;
/** Steps one job runs before it hands over to a new job (and a new transaction). */
const MAX_STEPS_PER_JOB = 50;
const SENDING_PAUSED_WAIT_MS = 15 * 60_000;
const RATE_LIMIT_WAIT_MS = 5 * 60_000;
const DAILY_LIMIT_WAIT_MS = 15 * 60_000;

const WAIT_EVENT_TYPES = new Set(Object.values(WAIT_EVENTS));

type Result =
  | {
      kind: "next";
      next: string | null;
      outcome: "done" | "skipped";
      reason: string;
      message_id?: string;
      changed?: boolean;
    }
  | { kind: "wait"; until: Date; reason: string; event?: { type: string } }
  | { kind: "retry"; at: Date; reason: string }
  | { kind: "exit" }
  | { kind: "fail"; reason: string };

interface RunRow {
  id: string;
  journey_id: string;
  contact_id: string;
  status: string;
  current_node: string | null;
  step_seq: number;
  wake_at: Date | null;
  brand_id: string;
  journey_name: string;
  journey_status: string;
  number: number;
  definition: Definition;
}

/**
 * Runs journeys (worker, ADR-0008). The router turns domain events into entries and resolves event
 * waits; the step job moves one run forward until it waits, ends or has done 50 steps. Each job is
 * one transaction, so a step that fails is retried with nothing half done, and emails are queued with
 * the idempotency key journey:{run}:{step}. After the last attempt the run stops as failed with the
 * error in its trace (JRN-07).
 */
export class JourneyEngine {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly ports: JourneyPorts,
  ) {}

  // ------------------------------------------------------------------ router

  /**
   * Date triggers (JRN-02): for each active journey started by a contact's date, enters the contacts
   * whose date (moved by the offset) is today or yesterday in the organization's time zone, once the
   * chosen time has come. Each contact enters at most once per day and journey (the trigger id is
   * derived from both), and the entry rule is applied in the query, so a large day is worked
   * through in batches over successive runs.
   */
  async dates(batch = 2000): Promise<{ journeys: number; entered: number }> {
    const due = await withoutTenant(
      this.db,
      async (tx) =>
        (
          await sql<{
            id: string;
            organization_id: string;
          }>`SELECT * FROM app_journeys_with_trigger('date', 1000)`.execute(tx)
        ).rows,
    );
    let entered = 0;
    for (const { id, organization_id: orgId } of due)
      entered += await withTenant(this.db, orgId, async (tx) => {
        const j = await tx
          .selectFrom("journeys")
          .innerJoin("journey_versions", "journey_versions.id", "journeys.published_version_id")
          .innerJoin("organizations", "organizations.id", "journeys.organization_id")
          .select([
            "journeys.id",
            "journeys.status",
            "journey_versions.id as version_id",
            "journey_versions.number",
            "journey_versions.definition",
            "journey_versions.published_at",
            "organizations.time_zone",
          ])
          .where("journeys.id", "=", id)
          .executeTakeFirst();
        if (!j || j.status !== "active") return 0;
        const definition = Definition.parse(j.definition);
        const t = definition.trigger;
        if (t?.type !== "date") return 0;
        const zone = j.time_zone || "UTC";
        let kind: "created_at" | "date" | "datetime" = "created_at";
        let key = "";
        if (t.field.startsWith("custom:")) {
          key = t.field.slice(7);
          const f = await tx
            .selectFrom("custom_field_definitions")
            .select("data_type")
            .where("key", "=", key)
            .where("archived_at", "is", null)
            .executeTakeFirst();
          if (f?.data_type !== "date" && f?.data_type !== "datetime") return 0;
          kind = f.data_type;
        }
        const value =
          kind === "created_at"
            ? sql`(c.created_at AT TIME ZONE ${zone})::date`
            : kind === "date"
              ? sql`(CASE WHEN c.attributes->>${key} ~ '^\\d{4}-\\d{2}-\\d{2}$' THEN (c.attributes->>${key})::date END)`
              : sql`(CASE WHEN c.attributes->>${key} ~ '^\\d{4}-\\d{2}-\\d{2}T' THEN ((c.attributes->>${key})::timestamptz AT TIME ZONE ${zone})::date END)`;
        const { mode, period_days } = definition.entry;
        const ctx = systemContext(orgId, newId());
        let n = 0;
        for (const run of dueDateRuns(t, this.clock.now(), j.published_at, zone)) {
          const target = sql`${run.target}::date`;
          const matches =
            t.match === "on_date"
              ? sql`${value} = ${target}`
              : // Each year on the same month and day; 29 February falls on the 28th in other years.
                sql`(${value} <= ${target} AND (to_char(${value}, 'MM-DD') = to_char(${target}, 'MM-DD')
                  OR (to_char(${value}, 'MM-DD') = '02-29' AND to_char(${target}, 'MM-DD') = '02-28'
                      AND to_char(${target} + 1, 'MM-DD') = '03-01')))`;
          const trigger = sql`md5(${j.id}::text || c.id::text || ${run.day})::uuid`;
          const entry =
            mode === "once"
              ? sql`AND NOT EXISTS (SELECT 1 FROM journey_runs r WHERE r.journey_id = ${j.id} AND r.contact_id = c.id)`
              : mode === "once_per_period"
                ? sql`AND NOT EXISTS (SELECT 1 FROM journey_runs r WHERE r.journey_id = ${j.id} AND r.contact_id = c.id
                    AND r.entered_at > ${new Date(this.clock.now().getTime() - (period_days ?? 1) * 86_400_000)})`
                : sql``;
          const rows = (
            await sql<{ id: string; trigger_id: string }>`
              SELECT c.id, ${trigger} AS trigger_id FROM contacts c
              WHERE ${matches}
                AND NOT EXISTS (SELECT 1 FROM journey_runs r WHERE r.journey_id = ${j.id} AND r.trigger_event_id = ${trigger})
                AND NOT EXISTS (SELECT 1 FROM journey_runs r WHERE r.journey_id = ${j.id} AND r.contact_id = c.id
                  AND r.status IN ('active', 'waiting'))
                ${entry}
              ORDER BY c.id LIMIT ${batch}`.execute(tx)
          ).rows;
          for (const c of rows) if (await this.enter(tx, ctx, { ...j, definition }, c.id, c.trigger_id)) n++;
        }
        return n;
      });
    return { journeys: due.length, entered };
  }

  async route(limit = 2000): Promise<{ events: number; entered: number; resumed: number }> {
    const since = new Date(this.clock.now().getTime() - ROUTE_LOOKBACK_MS);
    const pending = await withoutTenant(
      this.db,
      async (tx) =>
        (
          await sql<{
            id: string;
            organization_id: string;
            event_type: string;
            payload: Record<string, unknown>;
            occurred_at: Date;
          }>`SELECT id, organization_id, event_type, payload, occurred_at FROM app_outbox_pending(${CONSUMER}, ${since}, ${limit})`.execute(
            tx,
          )
        ).rows,
    );
    const byOrg = new Map<string, typeof pending>();
    for (const e of pending) byOrg.set(e.organization_id, [...(byOrg.get(e.organization_id) ?? []), e]);
    let entered = 0;
    let resumed = 0;
    for (const [orgId, events] of byOrg)
      await withTenant(this.db, orgId, async (tx) => {
        const ctx = systemContext(orgId, newId());
        const triggerTypes = [...new Set(events.flatMap((e) => TRIGGERS_BY_EVENT[e.event_type] ?? []))];
        const journeys = triggerTypes.length
          ? (
              await tx
                .selectFrom("journeys")
                .innerJoin("journey_versions", "journey_versions.id", "journeys.published_version_id")
                .select([
                  "journeys.id",
                  "journey_versions.id as version_id",
                  "journey_versions.number",
                  "journey_versions.definition",
                  "journey_versions.published_at",
                ])
                .where("journeys.status", "=", "active")
                .where("journeys.trigger_type", "in", triggerTypes)
                .execute()
            ).map((j) => ({ ...j, definition: Definition.parse(j.definition) }))
          : [];
        for (const e of events) {
          const contactId = typeof e.payload.contact_id === "string" ? e.payload.contact_id : null;
          if (!contactId) continue;
          if (WAIT_EVENT_TYPES.has(e.event_type)) resumed += await this.resolveWaits(tx, orgId, e, contactId);
          for (const j of journeys)
            if (
              j.definition.trigger &&
              e.occurred_at >= j.published_at &&
              triggerMatches(j.definition.trigger, e.event_type, e.payload)
            )
              entered += (await this.enter(tx, ctx, j, contactId, e.id)) ? 1 : 0;
        }
        await tx
          .insertInto("outbox_consumptions")
          .values(events.map((e) => ({ organization_id: orgId, event_id: e.id, consumer: CONSUMER })))
          .onConflict((oc) => oc.doNothing())
          .execute();
      });
    return { events: pending.length, entered, resumed };
  }

  /** Starts a run if the journey's entry rule lets the contact in (JRN-05). */
  async enter(
    tx: Tx,
    ctx: TenantContext,
    j: { id: string; version_id: string; number: number; definition: Definition },
    contactId: string,
    eventId: string | null,
  ): Promise<string | null> {
    const contact = await tx
      .selectFrom("contacts")
      .select("id")
      .where("id", "=", contactId)
      .executeTakeFirst();
    if (!contact) return null;
    const { mode, period_days } = j.definition.entry;
    if (mode !== "every_time") {
      let q = tx
        .selectFrom("journey_runs")
        .select("id")
        .where("journey_id", "=", j.id)
        .where("contact_id", "=", contactId);
      if (mode === "once_per_period")
        q = q.where(
          "entered_at",
          ">",
          new Date(this.clock.now().getTime() - (period_days ?? 1) * 86_400_000),
        );
      if (await q.limit(1).executeTakeFirst()) return null;
    }
    const id = newId();
    // At most one run in progress per contact and journey, and one per triggering event.
    const res = await tx
      .insertInto("journey_runs")
      .values({
        id,
        organization_id: ctx.orgId,
        journey_id: j.id,
        version_id: j.version_id,
        contact_id: contactId,
        current_node: j.definition.start,
        trigger_event_id: eventId,
        entered_at: this.clock.now(),
      })
      .onConflict((oc) => oc.doNothing())
      .returning("id")
      .executeTakeFirst();
    if (!res) return null;
    await enqueueEvent(tx, ctx, {
      type: "journey.entered",
      subjectType: "journey_run",
      subjectId: id,
      data: { journey_id: j.id, version: j.number, run_id: id, contact_id: contactId },
    });
    await scheduleStep(tx, ctx.orgId, id);
    return id;
  }

  /** Runs waiting for this event (wait for event) continue on their "happened" path. */
  private async resolveWaits(
    tx: Tx,
    orgId: string,
    e: { event_type: string; payload: Record<string, unknown>; occurred_at: Date },
    contactId: string,
  ): Promise<number> {
    const waits = await tx
      .selectFrom("journey_waits")
      .innerJoin("journey_runs", "journey_runs.id", "journey_waits.run_id")
      .innerJoin("journey_versions", "journey_versions.id", "journey_runs.version_id")
      .select([
        "journey_runs.id",
        "journey_runs.journey_id",
        "journey_runs.step_seq",
        "journey_waits.node_id",
        "journey_waits.created_at",
        "journey_versions.definition",
      ])
      .where("journey_waits.event_type", "=", e.event_type)
      .where("journey_waits.contact_id", "=", contactId)
      .where("journey_runs.status", "=", "waiting")
      .forUpdate()
      .execute();
    let resumed = 0;
    for (const w of waits) {
      if (e.occurred_at < w.created_at) continue;
      const node = Definition.parse(w.definition).nodes.find((n) => n.id === w.node_id);
      if (node?.type !== "wait_for_event") continue;
      const ev = node.event;
      let match = false;
      if (ev.type === "email_clicked" || ev.type === "email_opened") {
        match = e.payload.source_type === "journey" && e.payload.source_id === w.journey_id;
        if (match && ev.node_id)
          match = Boolean(
            await tx
              .selectFrom("journey_run_steps")
              .select("seq")
              .where("run_id", "=", w.id)
              .where("node_id", "=", ev.node_id)
              .where("message_id", "=", String(e.payload.message_id))
              .executeTakeFirst(),
          );
      } else if (ev.type === "form_submitted") match = e.payload.form_id === ev.form_id;
      else if (ev.type === "tag_added") match = e.payload.tag_id === ev.tag_id;
      else if (ev.type === "custom_event") match = e.payload.event === ev.event;
      if (!match) continue;
      const run = { id: w.id, step_seq: w.step_seq };
      await tx.deleteFrom("journey_waits").where("run_id", "=", w.id).execute();
      await logStep(tx, orgId, run, {
        node_id: node.id,
        node_type: node.type,
        outcome: "done",
        reason: "The event happened",
        next_node: node.next,
      });
      await tx
        .updateTable("journey_runs")
        .set({ status: "active", current_node: node.next, wake_at: null, step_seq: run.step_seq })
        .where("id", "=", w.id)
        .execute();
      await scheduleStep(tx, orgId, w.id);
      resumed++;
    }
    return resumed;
  }

  // ------------------------------------------------------------------ steps

  async step(
    orgId: string,
    runId: string,
    opts: { lastAttempt?: boolean; attempt?: number } = {},
  ): Promise<string> {
    try {
      return await withTenant(this.db, orgId, (tx) => this.advance(tx, orgId, runId));
    } catch (err) {
      if (!opts.lastAttempt) throw err;
      // Out of retries: the run stops as failed, with the error in its trace.
      return withTenant(this.db, orgId, async (tx) => {
        const run = await this.load(tx, runId);
        if (!run || (run.status !== "active" && run.status !== "waiting")) return "skipped";
        const reason = `The step failed after ${STEP_ATTEMPTS} attempts: ${(err as Error).message}`;
        await logStep(tx, orgId, run, {
          node_id: run.current_node ?? "start",
          node_type: run.definition.nodes.find((n) => n.id === run.current_node)?.type ?? "unknown",
          outcome: "failed",
          reason,
          attempt: opts.attempt ?? STEP_ATTEMPTS,
        });
        await endRun(
          tx,
          systemContext(orgId, newId()),
          run,
          run.number,
          "failed",
          this.clock.now(),
          reason,
          run.current_node ?? undefined,
        );
        return `failed (${(err as Error).message})`;
      });
    }
  }

  private async load(tx: Tx, runId: string): Promise<RunRow | null> {
    const r = await tx
      .selectFrom("journey_runs")
      .innerJoin("journeys", "journeys.id", "journey_runs.journey_id")
      .innerJoin("journey_versions", "journey_versions.id", "journey_runs.version_id")
      .select([
        "journey_runs.id",
        "journey_runs.journey_id",
        "journey_runs.contact_id",
        "journey_runs.status",
        "journey_runs.current_node",
        "journey_runs.step_seq",
        "journey_runs.wake_at",
        "journeys.brand_id",
        "journeys.name as journey_name",
        "journeys.status as journey_status",
        "journey_versions.number",
        "journey_versions.definition",
      ])
      .where("journey_runs.id", "=", runId)
      .forUpdate("journey_runs")
      .executeTakeFirst();
    return r ? { ...r, definition: Definition.parse(r.definition) } : null;
  }

  private async advance(tx: Tx, orgId: string, runId: string): Promise<string> {
    const run = await this.load(tx, runId);
    if (!run) return "skipped (not found)";
    if (run.status !== "active" && run.status !== "waiting") return `skipped (${run.status})`;
    // A paused journey holds its runs where they are; resuming schedules them again.
    if (run.journey_status !== "active") return `held (journey ${run.journey_status})`;
    const ctx = systemContext(orgId, newId());
    const now = this.clock.now();
    const d = run.definition;
    const byId = new Map(d.nodes.map((n) => [n.id, n]));
    let current = run.current_node;

    if (run.status === "waiting") {
      if (run.wake_at && run.wake_at > now) {
        await scheduleStep(tx, orgId, runId, run.wake_at);
        return "skipped (not due)";
      }
      const node = current ? byId.get(current) : undefined;
      const wait = await tx
        .deleteFrom("journey_waits")
        .where("run_id", "=", runId)
        .returningAll()
        .executeTakeFirst();
      if (node?.type === "wait_for_event" && wait) {
        current = node.timeout_next;
        await logStep(tx, orgId, run, {
          node_id: node.id,
          node_type: node.type,
          outcome: "done",
          reason: "Timed out: the event did not happen",
          next_node: current,
        });
      } else if (node && "next" in node) {
        current = node.next;
        await logStep(tx, orgId, run, {
          node_id: node.id,
          node_type: node.type,
          outcome: "done",
          reason: "Waited",
          next_node: current,
        });
      }
    }

    const facts = new FactsLoader(tx, orgId, run, this.ports);
    for (let i = 0; i < MAX_STEPS_PER_JOB; i++) {
      // The goal and exit condition come first, also at the end: a contact who met the goal on
      // the last step counts as goal reached.
      const at = current ?? "end";
      if (d.goal && evaluate(d.goal, await facts.get(d.goal))) {
        await logStep(tx, orgId, run, {
          node_id: at,
          node_type: "goal",
          outcome: "goal",
          reason: "Met the goal",
        });
        await endRun(tx, ctx, run, run.number, "goal_reached", now, "Met the goal");
        return "goal reached";
      }
      if (d.exit_when && evaluate(d.exit_when, await facts.get(d.exit_when))) {
        await logStep(tx, orgId, run, {
          node_id: at,
          node_type: "exit_when",
          outcome: "exited",
          reason: "Met the exit condition",
        });
        await endRun(tx, ctx, run, run.number, "exited", now, "Met the exit condition");
        return "exited";
      }
      if (current === null) {
        await endRun(tx, ctx, run, run.number, "completed", now, "Reached the end of the journey");
        return "completed";
      }
      const node = byId.get(current);
      if (!node) {
        const reason = `The step ${current} does not exist in version ${run.number}`;
        await logStep(tx, orgId, run, { node_id: current, node_type: "unknown", outcome: "failed", reason });
        await endRun(tx, ctx, run, run.number, "failed", now, reason, current);
        return "failed";
      }
      const r = await this.execute(tx, ctx, run, node, facts, now);
      switch (r.kind) {
        case "next":
          await logStep(tx, orgId, run, {
            node_id: node.id,
            node_type: node.type,
            outcome: r.outcome,
            reason: r.reason,
            next_node: r.next,
            message_id: r.message_id ?? null,
          });
          if (r.changed) facts.invalidate();
          current = r.next;
          break;
        case "wait":
          await logStep(tx, orgId, run, {
            node_id: node.id,
            node_type: node.type,
            outcome: "waiting",
            reason: r.reason,
          });
          await tx
            .updateTable("journey_runs")
            .set({ status: "waiting", current_node: node.id, wake_at: r.until, step_seq: run.step_seq })
            .where("id", "=", runId)
            .execute();
          if (r.event)
            await tx
              .insertInto("journey_waits")
              .values({
                run_id: runId,
                organization_id: orgId,
                contact_id: run.contact_id,
                node_id: node.id,
                event_type: r.event.type,
                timeout_at: r.until,
                created_at: now,
              })
              .execute();
          await scheduleStep(tx, orgId, runId, r.until);
          return `waiting until ${r.until.toISOString()}`;
        case "retry":
          await this.save(tx, run, node.id);
          await scheduleStep(tx, orgId, runId, r.at);
          return `waiting (${r.reason})`;
        case "exit":
          await logStep(tx, orgId, run, {
            node_id: node.id,
            node_type: node.type,
            outcome: "exited",
            reason: "Reached an exit step",
          });
          await endRun(tx, ctx, run, run.number, "exited", now, "Reached an exit step");
          return "exited";
        case "fail":
          await logStep(tx, orgId, run, {
            node_id: node.id,
            node_type: node.type,
            outcome: "failed",
            reason: r.reason,
          });
          await endRun(tx, ctx, run, run.number, "failed", now, r.reason, node.id);
          return "failed";
      }
    }
    // Long chains of immediate steps continue in a new job.
    await this.save(tx, run, current);
    await scheduleStep(tx, orgId, runId);
    return "continuing";
  }

  private async save(tx: Tx, run: RunRow, current: string | null) {
    await tx
      .updateTable("journey_runs")
      .set({ status: "active", current_node: current, wake_at: null, step_seq: run.step_seq })
      .where("id", "=", run.id)
      .execute();
  }

  private async execute(
    tx: Tx,
    ctx: TenantContext,
    run: RunRow,
    node: Node,
    facts: FactsLoader,
    now: Date,
  ): Promise<Result> {
    const audience = async (
      fn: () => Promise<number | void>,
      done: string,
      none: string,
    ): Promise<Result> => {
      if (!("next" in node)) throw new Error("unreachable");
      try {
        const n = await fn();
        return {
          kind: "next",
          next: node.next,
          outcome: "done",
          reason: n === 0 ? none : done,
          changed: true,
        };
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        return { kind: "next", next: node.next, outcome: "skipped", reason: err.message };
      }
    };
    switch (node.type) {
      case "send_email":
        return this.send(tx, ctx, run, node, now);
      case "add_tag":
        return audience(
          () => this.ports.addTags(tx, ctx, run.contact_id, [node.tag_id]),
          "Tag added",
          "Already had the tag",
        );
      case "remove_tag":
        return audience(
          () => this.ports.removeTags(tx, ctx, run.contact_id, [node.tag_id]),
          "Tag removed",
          "Did not have the tag",
        );
      case "add_to_list":
        return audience(
          () => this.ports.addToLists(tx, ctx, run.contact_id, [node.list_id]),
          "Added to the list",
          "Already in the list",
        );
      case "remove_from_list":
        return audience(
          () => this.ports.removeFromLists(tx, ctx, run.contact_id, [node.list_id]),
          "Removed from the list",
          "Was not in the list",
        );
      case "set_lifecycle_stage":
        return audience(
          () => this.ports.updateContact(tx, ctx, run.contact_id, { lifecycle_stage: node.stage }),
          `Lifecycle stage set to ${node.stage}`,
          "",
        );
      case "update_field":
        return audience(
          () => this.ports.updateContact(tx, ctx, run.contact_id, { [node.field]: node.value }),
          `${node.field} updated`,
          "",
        );
      case "notify":
        return this.notify(tx, run, node);
      case "wait":
        return {
          kind: "wait",
          until: new Date(now.getTime() + durationMs(node.duration)),
          reason: "Waiting",
        };
      case "wait_until": {
        const zones = await tx
          .selectFrom("organizations")
          .leftJoin("contacts", (j) => j.on("contacts.id", "=", run.contact_id))
          .select(["organizations.time_zone as org", "contacts.time_zone as contact"])
          .where("organizations.id", "=", ctx.orgId)
          .executeTakeFirstOrThrow();
        const zone = (node.time_zone === "contact" && zones.contact) || zones.org || "UTC";
        const until = nextTimeOfDay(now, node.time, node.days, zone);
        if (until.getTime() <= now.getTime())
          return { kind: "next", next: node.next, outcome: "done", reason: "It was already time" };
        return { kind: "wait", until, reason: `Waiting until ${node.time} (${zone})` };
      }
      case "wait_for_event":
        return {
          kind: "wait",
          until: new Date(now.getTime() + durationMs(node.timeout)),
          reason:
            node.event.type === "custom_event"
              ? `Waiting for the event ${node.event.event}`
              : `Waiting for ${node.event.type.replace("_", " ")}`,
          event: { type: WAIT_EVENTS[node.event.type] },
        };
      case "condition": {
        const yes = evaluate(node.condition, await facts.get(node.condition));
        return { kind: "next", next: yes ? node.yes : node.no, outcome: "done", reason: yes ? "Yes" : "No" };
      }
      case "split": {
        for (const b of node.branches)
          if (evaluate(b.condition, await facts.get(b.condition)))
            return { kind: "next", next: b.next, outcome: "done", reason: `Branch: ${b.label}` };
        return { kind: "next", next: node.else_next, outcome: "done", reason: "No branch matched" };
      }
      case "exit":
        return { kind: "exit" };
    }
  }

  /** Emails the team members the step names about the contact (system email, not marketing). */
  private async notify(tx: Tx, run: RunRow, node: Extract<Node, { type: "notify" }>): Promise<Result> {
    const to = await this.ports.recipients(tx, run.brand_id, node.member_ids);
    if (!to.length)
      return {
        kind: "next",
        next: node.next,
        outcome: "skipped",
        reason: "Nobody to notify: the people named no longer have access",
      };
    const c = await tx
      .selectFrom("contacts")
      .select(["primary_email", "first_name", "last_name", "company_name", "job_title"])
      .where("id", "=", run.contact_id)
      .executeTakeFirstOrThrow();
    const email = notificationEmail(
      node,
      {
        "contact.email": c.primary_email,
        "contact.first_name": c.first_name,
        "contact.last_name": c.last_name,
        "contact.company_name": c.company_name,
        "contact.job_title": c.job_title,
        "journey.name": run.journey_name,
      },
      `${this.ports.webUrl.replace(/\/$/, "")}/audience/contacts/${run.contact_id}`,
    );
    for (const r of to)
      await enqueueSystemEmail(tx, { to: r.email, ...email, template: "journey_notification" });
    return {
      kind: "next",
      next: node.next,
      outcome: "done",
      reason: `Notified ${to.length} ${to.length === 1 ? "person" : "people"}`,
    };
  }

  /** One email through the same checks as a campaign: sending paused, limits, cap, consent. */
  private async send(
    tx: Tx,
    ctx: TenantContext,
    run: RunRow,
    node: Extract<Node, { type: "send_email" }>,
    now: Date,
  ): Promise<Result> {
    const skip = (reason: string): Result => ({ kind: "next", next: node.next, outcome: "skipped", reason });
    const paused = await this.ports.sendingPaused(tx, ctx.orgId);
    if (paused)
      return {
        kind: "retry",
        at: new Date(now.getTime() + SENDING_PAUSED_WAIT_MS),
        reason: `sending paused: ${paused}`,
      };
    const allowance = await this.ports.allowance(tx, ctx.orgId);
    if (allowance.remaining === 0)
      return {
        kind: "retry",
        at: new Date(
          now.getTime() + (allowance.limitedBy === "daily" ? DAILY_LIMIT_WAIT_MS : RATE_LIMIT_WAIT_MS),
        ),
        reason: `${allowance.limitedBy} limit reached`,
      };
    const contact = await tx
      .selectFrom("contacts")
      .select([
        "id",
        "primary_email",
        "first_name",
        "last_name",
        "primary_phone",
        "company_name",
        "job_title",
        "city",
        "region",
        "country",
        "attributes",
      ])
      .where("id", "=", run.contact_id)
      .executeTakeFirst();
    if (!contact) return skip("The contact no longer exists");
    if ((await this.ports.cappedContacts(tx, ctx.orgId, [contact.id])).has(contact.id))
      return skip("frequency_cap");
    const ineligible = (await this.ports.eligibility(tx, ctx.orgId, [contact])).get(contact.id);
    if (ineligible) return skip(ineligible);
    let sender;
    try {
      sender = await this.ports.usableSender(tx, ctx, node.sender_identity_id, run.brand_id);
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      return { kind: "fail", reason: `The sender address cannot send: ${err.message}` };
    }
    if (!node.content) return { kind: "fail", reason: "This version has no email content for the step" };
    const prepared = await this.ports.prepare(tx, run.brand_id, node.content);
    if (!prepared.render)
      return {
        kind: "fail",
        reason: "The email can no longer be rendered: fix the template and publish again",
      };
    const links = this.ports.links(ctx.orgId, contact.id, run.brand_id, run.journey_id);
    let rendered;
    try {
      rendered = await prepared.render(
        personalizationContext({
          contact: {
            first_name: contact.first_name,
            last_name: contact.last_name,
            email: contact.primary_email,
            phone: contact.primary_phone,
            company_name: contact.company_name,
            job_title: contact.job_title,
            city: contact.city,
            region: contact.region,
            country: contact.country,
            attributes: contact.attributes ?? {},
          },
          organization_name: prepared.names.organization,
          brand_name: prepared.names.brand,
          unsubscribe_url: links.unsubscribe_url,
          preferences_url: links.preferences_url,
        }),
      );
    } catch {
      return skip("render_failed");
    }
    const hosts = this.ports.ownUrls.map((u) => {
      try {
        return new URL(u).host;
      } catch {
        return "";
      }
    });
    const message = await this.ports.queue(tx, ctx.orgId, {
      brand_id: run.brand_id,
      category: "marketing",
      source_type: "journey",
      source_id: run.journey_id,
      contact_id: contact.id,
      to: contact.primary_email!,
      sender,
      subject: rendered.subject || run.journey_name,
      html: rendered.html,
      text: rendered.text,
      headers: {
        "List-Unsubscribe": `<${links.one_click_url}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
      idempotency_key: `journey:${run.id}:${node.id}`,
      created_by: null,
      ...(node.track_clicks || node.track_opens
        ? {
            tracking: {
              clicks: node.track_clicks,
              opens: node.track_opens,
              skip_hosts: hosts.filter(Boolean),
            },
          }
        : {}),
    });
    return { kind: "next", next: node.next, outcome: "done", reason: "Email queued", message_id: message.id };
  }
}

/** Loads what conditions need about the contact, once per step until an action changes it. */
export class FactsLoader {
  private cache: ContactFacts | null = null;
  private loaded = { emails: false, marketable: false, segments: false };

  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly run: { id: string; contact_id: string },
    private readonly ports: JourneyPorts,
  ) {}

  /** Everything, for a test run that then changes its own copy. */
  async all(): Promise<ContactFacts> {
    return this.get({
      type: "all",
      conditions: [
        { type: "in_segment", segment_id: "" },
        { type: "marketable_email" },
        { type: "clicked_email", node_id: null },
      ],
    });
  }

  invalidate() {
    this.cache = null;
    this.loaded = { emails: false, marketable: false, segments: false };
  }

  async get(c: Condition): Promise<ContactFacts> {
    const tx = this.tx;
    if (!this.cache) {
      const contact = await tx
        .selectFrom("contacts")
        .select(["id", "primary_email", "lifecycle_stage", ...UPDATABLE_FIELDS])
        .where("id", "=", this.run.contact_id)
        .executeTakeFirst();
      const tags = await tx
        .selectFrom("contact_tags")
        .select("tag_id")
        .where("contact_id", "=", this.run.contact_id)
        .execute();
      const lists = await tx
        .selectFrom("list_memberships")
        .select("list_id")
        .where("contact_id", "=", this.run.contact_id)
        .execute();
      const fields: Record<string, string | null> = { email: contact?.primary_email ?? null };
      for (const f of UPDATABLE_FIELDS) fields[f] = (contact?.[f] as string | null | undefined) ?? null;
      this.cache = {
        lifecycle_stage: contact?.lifecycle_stage ?? "",
        fields,
        tags: new Set(tags.map((t) => t.tag_id)),
        lists: new Set(lists.map((l) => l.list_id)),
        segments: new Set(),
        emails: new Map(),
        marketable: false,
      };
      this.contact = contact ? { id: contact.id, primary_email: contact.primary_email } : null;
    }
    const f = this.cache;
    if (needs(c, "segments") && !this.loaded.segments) {
      const rows = await tx
        .selectFrom("segment_memberships")
        .select("segment_id")
        .where("contact_id", "=", this.run.contact_id)
        .execute();
      f.segments = new Set(rows.map((r) => r.segment_id));
      this.loaded.segments = true;
    }
    if (needs(c, "emails") && !this.loaded.emails) {
      const rows = await tx
        .selectFrom("journey_run_steps")
        .innerJoin("messages", "messages.id", "journey_run_steps.message_id")
        .select(["journey_run_steps.node_id", "messages.first_opened_at", "messages.first_clicked_at"])
        .where("journey_run_steps.run_id", "=", this.run.id)
        .execute();
      f.emails = new Map(
        rows.map((r) => [
          r.node_id,
          { opened: r.first_opened_at !== null, clicked: r.first_clicked_at !== null },
        ]),
      );
      this.loaded.emails = true;
    }
    if (needs(c, "marketable") && !this.loaded.marketable) {
      f.marketable = this.contact
        ? !(await this.ports.eligibility(tx, this.orgId, [this.contact])).get(this.contact.id)
        : false;
      this.loaded.marketable = true;
    }
    return f;
  }

  private contact: { id: string; primary_email: string | null } | null = null;
}
