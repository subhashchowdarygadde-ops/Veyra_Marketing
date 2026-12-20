import { EmailDocument } from "@veyra-marketing/content-model";
import { sql } from "kysely";
import { audit } from "../../../shared/audit.js";
import { scopeToBrands } from "../../../shared/brand-scope.js";
import type { Clock } from "../../../shared/clock.js";
import {
  assertBrandAccess,
  requirePermission,
  systemContext,
  type TenantContext,
} from "../../../shared/context.js";
import type { JourneyRunStatus, JourneyStatus } from "../../../shared/db-schema.js";
import { isUniqueViolation, withTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, conflict, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import { Definition, emptyDefinition, references, validate, type Issue } from "../domain/definition.js";
import { cancelRun, logStep, scheduleStep } from "./runs.js";
import { PLAYBOOKS, playbook } from "../domain/playbooks.js";
import { simulate } from "./test-run.js";
import type { JourneyPorts } from "./ports.js";

const MAX_JOURNEYS = 1_000;

const LIST_COLUMNS = [
  "journeys.id",
  "journeys.brand_id",
  "journeys.name",
  "journeys.description",
  "journeys.status",
  "journeys.trigger_type",
  "journeys.published_version_id",
  "journeys.version",
  "journeys.created_at",
  "journeys.updated_at",
  "journeys.archived_at",
] as const;

export interface JourneyInput {
  name?: string;
  description?: string | null;
  draft?: unknown;
  version?: number;
}

/**
 * Journeys (journeys module, JRN-01 to JRN-07): drafts, validation, publishing immutable versions,
 * pause, resume and archive, and the runs with their step-by-step trace. Runs are executed by
 * JourneyEngine in the worker. Content, consent, messaging and audience are reached through
 * JourneyPorts.
 */
export class JourneyService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly ports: JourneyPorts,
  ) {}

  async list(ctx: TenantContext, q: { status?: JourneyStatus; brand_id?: string } = {}) {
    requirePermission(ctx, "journeys.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let query = scopeToBrands(
        tx
          .selectFrom("journeys")
          .leftJoin("journey_versions", "journey_versions.id", "journeys.published_version_id")
          .select([...LIST_COLUMNS, "journey_versions.number as published_version"]),
        "journeys",
        ctx.brands,
        { shared: false },
      );
      if (q.status) query = query.where("journeys.status", "=", q.status);
      else query = query.where("journeys.status", "!=", "archived");
      if (q.brand_id) query = query.where("journeys.brand_id", "=", q.brand_id);
      const rows = await query
        .orderBy("journeys.updated_at", "desc")
        .orderBy("journeys.id", "desc")
        .limit(500)
        .execute();
      const counts = await this.liveCounts(
        tx,
        rows.map((r) => r.id),
      );
      return rows.map((r) => ({ ...r, active_runs: counts.get(r.id) ?? 0 }));
    });
  }

  async get(ctx: TenantContext, id: string) {
    requirePermission(ctx, "journeys.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const j = await this.find(tx, ctx, id);
      const draft = Definition.parse(j.draft);
      const published = j.published_version_id
        ? await tx
            .selectFrom("journey_versions")
            .select(["id", "number", "published_at"])
            .where("id", "=", j.published_version_id)
            .executeTakeFirst()
        : undefined;
      const counts = await this.liveCounts(tx, [id]);
      const { organization_id: _org, draft: _draft, ...rest } = j;
      return {
        ...rest,
        draft,
        issues: validate(draft),
        published_version: published ?? null,
        active_runs: counts.get(id) ?? 0,
      };
    });
  }

  /** The playbooks a journey can start from, with what each needs to be chosen. */
  playbooks(ctx: TenantContext) {
    requirePermission(ctx, "journeys.read");
    return PLAYBOOKS.map(({ key, name, description, needs, emails }) => ({
      key,
      name,
      description,
      needs,
      emails: emails.map((e) => e.name),
    }));
  }

  async create(
    ctx: TenantContext,
    input: {
      name: string;
      brand_id: string;
      description?: string | null;
      playbook?: {
        key: string;
        sender_identity_id: string;
        form_id?: string;
        segment_id?: string;
        tag_id?: string;
      };
    },
  ) {
    requirePermission(ctx, "journeys.write");
    assertBrandAccess(ctx, input.brand_id, "Brand");
    const id = newId();
    let draft = emptyDefinition();
    if (input.playbook) {
      const pb = playbook(input.playbook.key);
      if (!pb)
        throw validation("Unknown playbook", [
          { field: "playbook.key", code: "unknown", message: "Choose one of the playbooks" },
        ]);
      const field = { form: "form_id", segment: "segment_id", tag: "tag_id" } as const;
      const missing = pb.needs.filter((n) => !input.playbook![field[n]]);
      if (missing.length)
        throw validation(
          "Choose what the playbook needs",
          missing.map((n) => ({ field: `playbook.${field[n]}`, code: "required", message: `Choose a ${n}` })),
        );
      // The emails become templates of the brand first; the journey then refers to them.
      requirePermission(ctx, "content.write");
      const emails: Record<string, string> = {};
      for (const e of pb.emails)
        emails[e.key] = await this.ports.createTemplate(ctx, {
          brand_id: input.brand_id,
          name: `${name(input.name)}: ${e.name}`.slice(0, 120),
          subject: e.subject,
          preheader: e.preheader,
          copy: { heading: e.heading, html: e.html },
        });
      draft = pb.build({
        emails,
        sender: input.playbook.sender_identity_id,
        form: input.playbook.form_id,
        segment: input.playbook.segment_id,
        tag: input.playbook.tag_id,
        member: ctx.memberId,
      });
    }
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const brand = await tx
        .selectFrom("brands")
        .select(["archived_at"])
        .where("id", "=", input.brand_id)
        .executeTakeFirst();
      if (!brand) throw notFound("Brand");
      if (brand.archived_at) throw validation("This brand is archived");
      const { n } = await tx
        .selectFrom("journeys")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .where("status", "!=", "archived")
        .executeTakeFirstOrThrow();
      if (Number(n) >= MAX_JOURNEYS)
        throw new AppError(
          "limit_exceeded",
          `An organization can have ${MAX_JOURNEYS} journeys that are not archived`,
        );
      await tx
        .insertInto("journeys")
        .values({
          id,
          organization_id: ctx.orgId,
          brand_id: input.brand_id,
          name: name(input.name),
          description: input.description?.trim() || null,
          draft: JSON.stringify(Definition.parse(draft)),
          created_by: ctx.userId,
        })
        .execute();
      await audit(tx, ctx, {
        action: "journey.created",
        subjectType: "journey",
        subjectId: id,
        brandId: input.brand_id,
        changes: { name: input.name, playbook: input.playbook?.key ?? null },
      });
    });
    return this.get(ctx, id);
  }

  /**
   * Saves the draft. A published journey keeps running on its published version until the draft is
   * published again (JRN-06). `version` guards against overwriting someone else's change.
   */
  async update(ctx: TenantContext, id: string, input: JourneyInput) {
    requirePermission(ctx, "journeys.write");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const j = await this.find(tx, ctx, id, true);
      if (j.status === "archived") throw transition("An archived journey cannot be changed");
      if (input.version !== undefined && input.version !== j.version)
        throw conflict("Someone else changed this journey. Reload it and try again.", [
          { field: "version", code: "stale", message: `Current version is ${j.version}` },
        ]);
      const set: Record<string, unknown> = {};
      if (input.name !== undefined) set.name = name(input.name);
      if (input.description !== undefined) set.description = input.description?.trim() || null;
      if (input.draft !== undefined) {
        const parsed = Definition.safeParse(input.draft);
        if (!parsed.success)
          throw validation(
            "The journey definition is not valid",
            parsed.error.issues.slice(0, 20).map((i) => ({
              field: `draft.${i.path.join(".")}`,
              code: "invalid",
              message: i.message,
            })),
          );
        // Email content is copied in when publishing; drafts always use the current template.
        for (const n of parsed.data.nodes) if (n.type === "send_email") delete n.content;
        set.draft = JSON.stringify(parsed.data);
      }
      if (!Object.keys(set).length) return;
      await tx
        .updateTable("journeys")
        .set({ ...set, version: j.version + 1 })
        .where("id", "=", id)
        .execute();
      await audit(tx, ctx, {
        action: "journey.updated",
        subjectType: "journey",
        subjectId: id,
        brandId: j.brand_id,
        changes: { fields: Object.keys(set) },
      });
    });
    return this.get(ctx, id);
  }

  /** Structural issues, and references to things that are missing, archived or of another brand. */
  async validate(ctx: TenantContext, id: string): Promise<{ issues: Issue[] }> {
    requirePermission(ctx, "journeys.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const j = await this.find(tx, ctx, id);
      const d = Definition.parse(j.draft);
      return { issues: await this.issues(tx, ctx, j.brand_id, d) };
    });
  }

  /**
   * Publishes the draft as a new immutable version with each email's content copied in (JRN-06).
   * Contacts already in the journey stay on the version they entered; new contacts start on this one.
   */
  async publish(ctx: TenantContext, id: string) {
    requirePermission(ctx, "journeys.publish");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const j = await this.find(tx, ctx, id, true);
      if (j.status === "archived") throw transition("An archived journey cannot be published");
      const d = Definition.parse(j.draft);
      const issues = await this.issues(tx, ctx, j.brand_id, d);
      if (issues.length)
        throw validation(
          "Fix the journey's issues before publishing",
          issues.map((i) => ({
            field: i.node_id ? `nodes.${i.node_id}` : i.path,
            code: "invalid",
            message: i.message,
          })),
        );
      for (const n of d.nodes)
        if (n.type === "send_email") {
          const t = await tx
            .selectFrom("email_templates")
            .select(["subject", "preheader", "document"])
            .where("id", "=", n.template_id)
            .executeTakeFirstOrThrow();
          n.content = {
            subject: t.subject,
            preheader: t.preheader,
            document: EmailDocument.parse(t.document),
          };
        }
      const last = await tx
        .selectFrom("journey_versions")
        .select((eb) => eb.fn.max("number").as("n"))
        .where("journey_id", "=", id)
        .executeTakeFirst();
      const number = Number(last?.n ?? 0) + 1;
      const versionId = newId();
      await tx
        .insertInto("journey_versions")
        .values({
          id: versionId,
          organization_id: ctx.orgId,
          journey_id: id,
          number,
          definition: JSON.stringify(d),
          published_by: ctx.userId,
        })
        .execute();
      await tx
        .updateTable("journeys")
        .set({
          published_version_id: versionId,
          trigger_type: d.trigger!.type,
          status: j.status === "paused" ? "paused" : "active",
          version: j.version + 1,
        })
        .where("id", "=", id)
        .execute();
      await audit(tx, ctx, {
        action: "journey.published",
        subjectType: "journey",
        subjectId: id,
        brandId: j.brand_id,
        changes: { version: number, trigger: d.trigger!.type, steps: d.nodes.length },
      });
      await enqueueEvent(tx, ctx, {
        type: "journey.published",
        subjectType: "journey",
        subjectId: id,
        data: { journey_id: id, version: number },
      });
    });
    return this.get(ctx, id);
  }

  /** Stops new entries and holds every run where it is; resuming continues them (ADR-0008). */
  async pause(ctx: TenantContext, id: string) {
    requirePermission(ctx, "journeys.publish");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const j = await this.find(tx, ctx, id, true);
      if (j.status !== "active") throw transition("Only an active journey can be paused");
      await this.setStatus(tx, ctx, j, "paused", "journey.paused");
    });
    return this.get(ctx, id);
  }

  async resume(ctx: TenantContext, id: string) {
    requirePermission(ctx, "journeys.publish");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const j = await this.find(tx, ctx, id, true);
      if (j.status !== "paused") throw transition("Only a paused journey can be resumed");
      await this.setStatus(tx, ctx, j, "active", "journey.resumed");
      // Held runs continue: those that were due go now, the others at their time.
      const live = await tx
        .selectFrom("journey_runs")
        .select(["id", "status", "wake_at"])
        .where("journey_id", "=", id)
        .where("status", "in", ["active", "waiting"])
        .execute();
      const now = this.clock.now();
      for (const r of live)
        await scheduleStep(
          tx,
          ctx.orgId,
          r.id,
          r.status === "waiting" && r.wake_at && r.wake_at > now ? r.wake_at : undefined,
        );
    });
    return this.get(ctx, id);
  }

  /** Archives a draft or paused journey; contacts still in it leave as cancelled. */
  async archive(ctx: TenantContext, id: string) {
    requirePermission(ctx, "journeys.publish");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const j = await this.find(tx, ctx, id, true);
      if (j.status === "archived") return;
      if (j.status === "active") throw transition("Pause the journey before archiving it");
      const live = await tx
        .selectFrom("journey_runs")
        .select("id")
        .where("journey_id", "=", id)
        .where("status", "in", ["active", "waiting"])
        .execute();
      const sys = systemContext(ctx.orgId, ctx.requestId);
      for (const r of live) await cancelRun(tx, sys, r.id, this.clock.now(), "The journey was archived");
      await tx
        .updateTable("journeys")
        .set({ status: "archived", archived_at: this.clock.now(), version: j.version + 1 })
        .where("id", "=", id)
        .execute();
      await audit(tx, ctx, {
        action: "journey.archived",
        subjectType: "journey",
        subjectId: id,
        brandId: j.brand_id,
        changes: { cancelled_runs: live.length },
      });
    });
    return this.get(ctx, id);
  }

  async versions(ctx: TenantContext, id: string) {
    requirePermission(ctx, "journeys.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await this.find(tx, ctx, id);
      const rows = await tx
        .selectFrom("journey_versions")
        .leftJoin("users", "users.id", "journey_versions.published_by")
        .select([
          "journey_versions.id",
          "journey_versions.number",
          "journey_versions.definition",
          "journey_versions.published_at",
          "users.name as published_by_name",
        ])
        .where("journey_id", "=", id)
        .orderBy("number", "desc")
        .limit(100)
        .execute();
      const counts = await tx
        .selectFrom("journey_runs")
        .select(["version_id", (eb) => eb.fn.countAll<string>().as("n")])
        .where("journey_id", "=", id)
        .where("status", "in", ["active", "waiting"])
        .groupBy("version_id")
        .execute();
      const live = new Map(counts.map((c) => [c.version_id, Number(c.n)]));
      return rows.map((r) => ({
        ...r,
        definition: Definition.parse(r.definition),
        active_runs: live.get(r.id) ?? 0,
      }));
    });
  }

  async runs(
    ctx: TenantContext,
    id: string,
    q: { status?: JourneyRunStatus; contact_id?: string; limit?: number },
  ) {
    requirePermission(ctx, "journeys.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await this.find(tx, ctx, id);
      let query = tx
        .selectFrom("journey_runs")
        .innerJoin("journey_versions", "journey_versions.id", "journey_runs.version_id")
        .leftJoin("contacts", "contacts.id", "journey_runs.contact_id")
        .select([
          "journey_runs.id",
          "journey_runs.contact_id",
          "contacts.primary_email as contact_email",
          "journey_versions.number as version",
          "journey_runs.status",
          "journey_runs.current_node",
          "journey_runs.wake_at",
          "journey_runs.end_reason",
          "journey_runs.entered_at",
          "journey_runs.ended_at",
        ])
        .where("journey_runs.journey_id", "=", id);
      if (q.status) query = query.where("journey_runs.status", "=", q.status);
      if (q.contact_id) query = query.where("journey_runs.contact_id", "=", q.contact_id);
      return query
        .orderBy("journey_runs.entered_at", "desc")
        .orderBy("journey_runs.id", "desc")
        .limit(Math.min(q.limit ?? 100, 500))
        .execute();
    });
  }

  /** One contact's way through the journey: every step with its outcome and reason (JRN-07). */
  async trace(ctx: TenantContext, runId: string) {
    requirePermission(ctx, "journeys.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const run = await this.findRun(tx, ctx, runId);
      const steps = await tx
        .selectFrom("journey_run_steps")
        .select([
          "seq",
          "node_id",
          "node_type",
          "outcome",
          "reason",
          "next_node",
          "message_id",
          "attempt",
          "occurred_at",
        ])
        .where("run_id", "=", runId)
        .orderBy("seq")
        .execute();
      const wait = await tx
        .selectFrom("journey_waits")
        .select(["node_id", "event_type", "timeout_at"])
        .where("run_id", "=", runId)
        .executeTakeFirst();
      return { ...run, steps, wait: wait ?? null };
    });
  }

  async cancel(ctx: TenantContext, runId: string) {
    requirePermission(ctx, "journeys.publish");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const run = await this.findRun(tx, ctx, runId);
      if (run.status !== "active" && run.status !== "waiting")
        throw transition("This contact is no longer in the journey");
      await cancelRun(tx, ctx, runId, this.clock.now(), "Cancelled by a person");
      await audit(tx, ctx, {
        action: "journey_run.cancelled",
        subjectType: "journey_run",
        subjectId: runId,
        brandId: run.brand_id,
        changes: { journey_id: run.journey_id, contact_id: run.contact_id },
      });
    });
    return this.trace(ctx, runId);
  }

  // ------------------------------------------------------------------ monitoring (JRN-08)

  /**
   * Counts for the journey and for each step: how many contacts are at it now, went through it,
   * skipped it (with an email: not allowed to receive it) or failed on it. `version` narrows to the
   * contacts on one version.
   */
  /**
   * The journey report (ANL, J4): for the contacts who entered in the last `days` days, entries and
   * goals by day, how their runs ended, how many reached each step of the published version and
   * with what outcome, and each email step's delivery and engagement (the campaign report's
   * counting rules: sent = accepted by the provider; delivered includes complaints; opens and clicks
   * count each message once).
   */
  async report(ctx: TenantContext, id: string, q: { days: number }) {
    requirePermission(ctx, "journeys.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const j = await this.find(tx, ctx, id);
      const now = this.clock.now();
      const from = new Date(now.getTime() - q.days * 86_400_000);
      const zone =
        (
          await tx
            .selectFrom("organizations")
            .select("time_zone")
            .where("id", "=", ctx.orgId)
            .executeTakeFirst()
        )?.time_zone || "UTC";
      const cohort = sql`r.journey_id = ${id} AND r.entered_at >= ${from}`;
      const byDay = (
        await sql<{ day: string; entered: string; goal_reached: string }>`
          SELECT to_char((r.entered_at AT TIME ZONE ${zone})::date, 'YYYY-MM-DD') AS day,
            count(*) AS entered, count(*) FILTER (WHERE r.status = 'goal_reached') AS goal_reached
          FROM journey_runs r WHERE ${cohort} GROUP BY 1 ORDER BY 1`.execute(tx)
      ).rows.map((r) => ({ day: r.day, entered: Number(r.entered), goal_reached: Number(r.goal_reached) }));
      const statuses = (
        await sql<{ status: string; n: string }>`
          SELECT r.status, count(*) AS n FROM journey_runs r WHERE ${cohort} GROUP BY 1`.execute(tx)
      ).rows;
      const outcome: Record<string, number> = {
        entered: 0,
        in_progress: 0,
        completed: 0,
        goal_reached: 0,
        exited: 0,
        failed: 0,
        cancelled: 0,
      };
      for (const r of statuses) {
        const n = Number(r.n);
        outcome.entered! += n;
        const key = r.status === "active" || r.status === "waiting" ? "in_progress" : r.status;
        outcome[key] = (outcome[key] ?? 0) + n;
      }
      const steps = (
        await sql<{ node_id: string; reached: string; done: string; skipped: string; failed: string }>`
          SELECT s.node_id, count(DISTINCT s.run_id) AS reached,
            count(DISTINCT s.run_id) FILTER (WHERE s.outcome = 'done') AS done,
            count(DISTINCT s.run_id) FILTER (WHERE s.outcome = 'skipped') AS skipped,
            count(DISTINCT s.run_id) FILTER (WHERE s.outcome = 'failed') AS failed
          FROM journey_run_steps s JOIN journey_runs r ON r.id = s.run_id
          WHERE ${cohort} AND s.outcome <> 'retried' GROUP BY 1`.execute(tx)
      ).rows;
      const emails = (
        await sql<{
          node_id: string;
          sent: string;
          delivered: string;
          bounced: string;
          complained: string;
          opened: string;
          clicked: string;
        }>`
          SELECT s.node_id,
            count(*) FILTER (WHERE m.status NOT IN ('queued', 'rejected', 'failed')) AS sent,
            count(*) FILTER (WHERE m.status IN ('delivered', 'complained')) AS delivered,
            count(*) FILTER (WHERE m.status IN ('bounced_hard', 'bounced_soft')) AS bounced,
            count(*) FILTER (WHERE m.status = 'complained') AS complained,
            count(*) FILTER (WHERE m.first_opened_at IS NOT NULL) AS opened,
            count(*) FILTER (WHERE m.first_clicked_at IS NOT NULL) AS clicked
          FROM journey_run_steps s
          JOIN journey_runs r ON r.id = s.run_id
          JOIN messages m ON m.id = s.message_id
          WHERE ${cohort} GROUP BY 1`.execute(tx)
      ).rows;
      const published = j.published_version_id
        ? Definition.parse(
            (
              await tx
                .selectFrom("journey_versions")
                .select("definition")
                .where("id", "=", j.published_version_id)
                .executeTakeFirstOrThrow()
            ).definition,
          )
        : null;
      const stepOf = new Map(steps.map((s) => [s.node_id, s]));
      const emailOf = new Map(emails.map((e) => [e.node_id, e]));
      const ratio = (a: number, b: number) => (b > 0 ? a / b : null);
      return {
        period: { days: q.days, from: from.toISOString(), to: now.toISOString(), time_zone: zone },
        outcome,
        conversion_rate: ratio(outcome.goal_reached!, outcome.entered!),
        by_day: byDay,
        // Steps of the published version in definition order; steps only older versions had are
        // left out.
        steps: (published?.nodes ?? []).map((n) => {
          const s = stepOf.get(n.id);
          return {
            node_id: n.id,
            type: n.type,
            label: n.label ?? null,
            reached: Number(s?.reached ?? 0),
            done: Number(s?.done ?? 0),
            skipped: Number(s?.skipped ?? 0),
            failed: Number(s?.failed ?? 0),
          };
        }),
        emails: (published?.nodes ?? [])
          .filter((n) => n.type === "send_email")
          .map((n) => {
            const e = emailOf.get(n.id);
            const c = {
              sent: Number(e?.sent ?? 0),
              delivered: Number(e?.delivered ?? 0),
              bounced: Number(e?.bounced ?? 0),
              complained: Number(e?.complained ?? 0),
              opened: Number(e?.opened ?? 0),
              clicked: Number(e?.clicked ?? 0),
            };
            const content = (n as { content?: { subject?: string } }).content;
            return {
              node_id: n.id,
              label: n.label ?? null,
              subject: content?.subject ?? null,
              track_opens: n.type === "send_email" && n.track_opens,
              ...c,
              delivery_rate: ratio(c.delivered, c.sent),
              open_rate: n.type === "send_email" && n.track_opens ? ratio(c.opened, c.delivered) : null,
              click_rate: ratio(c.clicked, c.delivered),
            };
          }),
      };
    });
  }

  async stats(ctx: TenantContext, id: string, q: { version?: number } = {}) {
    requirePermission(ctx, "journeys.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await this.find(tx, ctx, id);
      let versionId: string | null = null;
      if (q.version !== undefined) {
        const v = await tx
          .selectFrom("journey_versions")
          .select("id")
          .where("journey_id", "=", id)
          .where("number", "=", q.version)
          .executeTakeFirst();
        if (!v) throw notFound("Version");
        versionId = v.id;
      }
      let runs = tx
        .selectFrom("journey_runs")
        .select(["status", sql<string>`count(*)`.as("n")])
        .where("journey_id", "=", id)
        .groupBy("status");
      if (versionId) runs = runs.where("version_id", "=", versionId);
      let here = tx
        .selectFrom("journey_runs")
        .select(["current_node", sql<string>`count(*)`.as("n")])
        .where("journey_id", "=", id)
        .where("status", "in", ["active", "waiting"])
        .groupBy("current_node");
      if (versionId) here = here.where("version_id", "=", versionId);
      let steps = tx
        .selectFrom("journey_run_steps")
        .innerJoin("journey_runs", "journey_runs.id", "journey_run_steps.run_id")
        .select(["journey_run_steps.node_id", "journey_run_steps.outcome", sql<string>`count(*)`.as("n")])
        .where("journey_runs.journey_id", "=", id)
        .groupBy(["journey_run_steps.node_id", "journey_run_steps.outcome"]);
      if (versionId) steps = steps.where("journey_runs.version_id", "=", versionId);
      const totals = {
        entered: 0,
        active: 0,
        waiting: 0,
        completed: 0,
        goal_reached: 0,
        exited: 0,
        failed: 0,
        cancelled: 0,
      };
      for (const r of await runs.execute()) {
        totals[r.status as keyof typeof totals] = Number(r.n);
        totals.entered += Number(r.n);
      }
      const nodes: Record<string, { now: number; passed: number; skipped: number; failed: number }> = {};
      const at = (n: string) => (nodes[n] ??= { now: 0, passed: 0, skipped: 0, failed: 0 });
      for (const r of await here.execute()) if (r.current_node) at(r.current_node).now = Number(r.n);
      for (const r of await steps.execute()) {
        if (r.outcome === "done") at(r.node_id).passed += Number(r.n);
        if (r.outcome === "skipped") at(r.node_id).skipped += Number(r.n);
        if (r.outcome === "failed") at(r.node_id).failed += Number(r.n);
      }
      const ended = totals.completed + totals.goal_reached + totals.exited + totals.failed + totals.cancelled;
      return { totals, failure_rate: ended ? totals.failed / ended : 0, nodes };
    });
  }

  /** A failed run continues from the step it stopped on (JRN-07), once the cause is fixed. */
  async retry(ctx: TenantContext, runId: string) {
    requirePermission(ctx, "journeys.publish");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const run = await this.findRun(tx, ctx, runId);
      if (run.status !== "failed") throw transition("Only a failed contact can be retried");
      const j = await this.find(tx, ctx, run.journey_id);
      if (j.status === "archived") throw transition("The journey is archived");
      const seq = await tx
        .selectFrom("journey_runs")
        .select("step_seq")
        .where("id", "=", runId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      try {
        await tx
          .updateTable("journey_runs")
          .set({ status: "active", ended_at: null, end_reason: null, wake_at: null })
          .where("id", "=", runId)
          .execute();
      } catch (err) {
        if (isUniqueViolation(err))
          throw conflict("This contact is in the journey again already; their new run continues");
        throw err;
      }
      await logStep(
        tx,
        ctx.orgId,
        { id: runId, step_seq: seq.step_seq },
        {
          node_id: run.current_node ?? "start",
          node_type: "retry",
          outcome: "retried",
          reason: "Retried by a person",
        },
      );
      await tx
        .updateTable("journey_runs")
        .set({ step_seq: seq.step_seq + 1 })
        .where("id", "=", runId)
        .execute();
      await scheduleStep(tx, ctx.orgId, runId);
      await audit(tx, ctx, {
        action: "journey_run.retried",
        subjectType: "journey_run",
        subjectId: runId,
        brandId: run.brand_id,
        changes: { journey_id: run.journey_id, node_id: run.current_node },
      });
    });
    return this.trace(ctx, runId);
  }

  /**
   * Moves contacts still on older versions to the published one (JRN-06), each only if the step they
   * are at exists in the new version with the same type; the others stay on their version.
   */
  async migrate(ctx: TenantContext, id: string) {
    requirePermission(ctx, "journeys.publish");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const j = await this.find(tx, ctx, id, true);
      if (!j.published_version_id) throw transition("Publish the journey first");
      const target = await tx
        .selectFrom("journey_versions")
        .select(["id", "number", "definition"])
        .where("id", "=", j.published_version_id)
        .executeTakeFirstOrThrow();
      const types = new Map(Definition.parse(target.definition).nodes.map((n) => [n.id, n.type]));
      const live = await tx
        .selectFrom("journey_runs")
        .innerJoin("journey_versions", "journey_versions.id", "journey_runs.version_id")
        .select(["journey_runs.id", "journey_runs.current_node", "journey_versions.definition"])
        .where("journey_runs.journey_id", "=", id)
        .where("journey_runs.status", "in", ["active", "waiting"])
        .where("journey_runs.version_id", "!=", target.id)
        .forUpdate("journey_runs")
        .execute();
      const move: string[] = [];
      for (const r of live) {
        const type = Definition.parse(r.definition).nodes.find((n) => n.id === r.current_node)?.type;
        if (r.current_node && type && types.get(r.current_node) === type) move.push(r.id);
      }
      for (let i = 0; i < move.length; i += 1000)
        await tx
          .updateTable("journey_runs")
          .set({ version_id: target.id })
          .where("id", "in", move.slice(i, i + 1000))
          .execute();
      const result = { moved: move.length, kept: live.length - move.length, version: target.number };
      await audit(tx, ctx, {
        action: "journey.runs_migrated",
        subjectType: "journey",
        subjectId: id,
        brandId: j.brand_id,
        changes: result,
      });
      return result;
    });
  }

  /**
   * Runs the draft for one contact without changing anything (JRN-09); with send_emails, each email
   * goes, rendered for that contact, to the tester's own address only.
   */
  async testRun(
    ctx: TenantContext,
    id: string,
    input: { contact_id: string; events?: "happen" | "time_out"; send_emails?: boolean },
  ) {
    requirePermission(ctx, "journeys.write");
    const result = await withTenant(this.db, ctx.orgId, async (tx) => {
      const j = await this.find(tx, ctx, id);
      const d = Definition.parse(j.draft);
      const structural = validate(d);
      if (structural.length)
        throw validation(
          "Fix the journey's issues before testing it",
          structural.map((i) => ({
            field: i.node_id ? `nodes.${i.node_id}` : i.path,
            code: "invalid",
            message: i.message,
          })),
        );
      const contact = await tx
        .selectFrom("contacts")
        .select("id")
        .where("id", "=", input.contact_id)
        .executeTakeFirst();
      if (!contact) throw notFound("Contact");
      const to = ctx.userId
        ? await tx.selectFrom("users").select("email").where("id", "=", ctx.userId).executeTakeFirst()
        : undefined;
      const sim = await simulate(tx, ctx, this.ports, j, d, input.contact_id, input.events ?? "time_out");
      return { j, sim, to: to?.email ?? null };
    });
    const { j, sim, to } = result;
    let sent: string[] = [];
    if (input.send_emails && sim.emails.length) {
      if (!to) throw validation("Test emails go to your own address: use a person's sign-in, not an API key");
      for (const e of sim.emails) {
        const r = await this.ports.sendTest(ctx, {
          brand_id: j.brand_id,
          source_id: j.id,
          sender_identity_id: e.sender_identity_id,
          to: [to],
          content: { subject: e.subject, html: e.html, text: e.text },
        });
        sent = [...sent, ...r.messages.map((m) => m.id)];
      }
    }
    await withTenant(this.db, ctx.orgId, (tx) =>
      audit(tx, ctx, {
        action: "journey.tested",
        subjectType: "journey",
        subjectId: id,
        brandId: j.brand_id,
        changes: { contact_id: input.contact_id, outcome: sim.outcome, emails_sent: sent.length },
      }),
    );
    return {
      outcome: sim.outcome,
      steps: sim.steps,
      emails: sim.emails.map((e) => ({ node_id: e.node_id, subject: e.subject })),
      sent_to: sent.length ? to : null,
      message_ids: sent,
    };
  }

  // ------------------------------------------------------------------ internals

  private async issues(tx: Tx, ctx: TenantContext, brandId: string, d: Definition): Promise<Issue[]> {
    const issues = validate(d);
    const refs = references(d);
    const missing = (what: string, ids: Set<string>, found: { id: string }[]) => {
      const ok = new Set(found.map((f) => f.id));
      for (const id of ids)
        if (!ok.has(id))
          issues.push({
            node_id: nodeUsing(d, id),
            path: "nodes",
            message: `${what} ${id} is missing, archived or belongs to another brand`,
          });
    };
    const ids = (s: Set<string>) => [...s];
    if (refs.tags.size)
      missing(
        "Tag",
        refs.tags,
        await tx.selectFrom("tags").select("id").where("id", "in", ids(refs.tags)).execute(),
      );
    if (refs.lists.size)
      missing(
        "List",
        refs.lists,
        await tx
          .selectFrom("lists")
          .select("id")
          .where("id", "in", ids(refs.lists))
          .where("archived_at", "is", null)
          .where((eb) => eb.or([eb("brand_id", "=", brandId), eb("brand_id", "is", null)]))
          .execute(),
      );
    if (refs.segments.size)
      missing(
        "Segment",
        refs.segments,
        await tx
          .selectFrom("segments")
          .select("id")
          .where("id", "in", ids(refs.segments))
          .where("archived_at", "is", null)
          .where((eb) => eb.or([eb("brand_id", "=", brandId), eb("brand_id", "is", null)]))
          .execute(),
      );
    if (refs.forms.size)
      missing(
        "Form",
        refs.forms,
        await tx
          .selectFrom("forms")
          .select("id")
          .where("id", "in", ids(refs.forms))
          .where("status", "!=", "archived")
          .where("brand_id", "=", brandId)
          .execute(),
      );
    if (refs.campaigns.size)
      missing(
        "Campaign",
        refs.campaigns,
        await tx
          .selectFrom("campaigns")
          .select("id")
          .where("id", "in", ids(refs.campaigns))
          .where("brand_id", "=", brandId)
          .execute(),
      );
    if (refs.date_fields.size) {
      const found = await tx
        .selectFrom("custom_field_definitions")
        .select("key")
        .where("key", "in", ids(refs.date_fields))
        .where("data_type", "in", ["date", "datetime"])
        .where("archived_at", "is", null)
        .execute();
      const ok = new Set(found.map((f) => f.key));
      for (const key of refs.date_fields)
        if (!ok.has(key))
          issues.push({
            node_id: null,
            path: "trigger",
            message: `The field ${key} is missing, archived or not a date`,
          });
    }
    if (refs.members.size) {
      const ok = new Set(
        (await this.ports.recipients(tx, brandId, ids(refs.members))).map((r) => r.member_id),
      );
      for (const id of refs.members)
        if (!ok.has(id))
          issues.push({
            node_id: nodeUsing(d, id),
            path: "nodes",
            message:
              "A person to notify is no longer an active member with access to this brand and its contacts",
          });
    }
    for (const n of d.nodes) {
      if (n.type !== "send_email") continue;
      const t = await tx
        .selectFrom("email_templates")
        .select(["subject", "preheader", "document", "brand_id", "archived_at"])
        .where("id", "=", n.template_id)
        .executeTakeFirst();
      if (!t || t.archived_at || t.brand_id !== brandId) {
        issues.push({
          node_id: n.id,
          path: "nodes",
          message: "The template is missing, archived or belongs to another brand",
        });
      } else {
        const prepared = await this.ports.prepare(tx, brandId, {
          subject: t.subject,
          preheader: t.preheader,
          document: EmailDocument.parse(t.document),
        });
        for (const i of prepared.issues.slice(0, 3))
          issues.push({ node_id: n.id, path: "nodes", message: `The template has a problem: ${i.message}` });
        if (!t.subject.trim())
          issues.push({ node_id: n.id, path: "nodes", message: "The template has no subject" });
      }
      try {
        await this.ports.usableSender(tx, ctx, n.sender_identity_id, brandId);
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        issues.push({
          node_id: n.id,
          path: "nodes",
          message: `The sender address cannot send: ${err.message}`,
        });
      }
    }
    return issues;
  }

  private async setStatus(
    tx: Tx,
    ctx: TenantContext,
    j: { id: string; brand_id: string; version: number },
    status: JourneyStatus,
    action: string,
  ) {
    await tx
      .updateTable("journeys")
      .set({ status, version: j.version + 1 })
      .where("id", "=", j.id)
      .execute();
    await audit(tx, ctx, { action, subjectType: "journey", subjectId: j.id, brandId: j.brand_id });
  }

  private async liveCounts(tx: Tx, ids: string[]) {
    if (!ids.length) return new Map<string, number>();
    const rows = await tx
      .selectFrom("journey_runs")
      .select(["journey_id", sql<string>`count(*)`.as("n")])
      .where("journey_id", "in", ids)
      .where("status", "in", ["active", "waiting"])
      .groupBy("journey_id")
      .execute();
    return new Map(rows.map((r) => [r.journey_id, Number(r.n)]));
  }

  private async find(tx: Tx, ctx: TenantContext, id: string, forUpdate = false) {
    let q = tx.selectFrom("journeys").selectAll().where("id", "=", id);
    if (forUpdate) q = q.forUpdate();
    const j = await q.executeTakeFirst();
    if (!j) throw notFound("Journey");
    assertBrandAccess(ctx, j.brand_id, "Journey");
    return j;
  }

  private async findRun(tx: Tx, ctx: TenantContext, runId: string) {
    const r = await tx
      .selectFrom("journey_runs")
      .innerJoin("journeys", "journeys.id", "journey_runs.journey_id")
      .innerJoin("journey_versions", "journey_versions.id", "journey_runs.version_id")
      .leftJoin("contacts", "contacts.id", "journey_runs.contact_id")
      .select([
        "journey_runs.id",
        "journey_runs.journey_id",
        "journeys.name as journey_name",
        "journeys.brand_id",
        "journey_versions.number as version",
        "journey_runs.contact_id",
        "contacts.primary_email as contact_email",
        "journey_runs.status",
        "journey_runs.current_node",
        "journey_runs.wake_at",
        "journey_runs.end_reason",
        "journey_runs.entered_at",
        "journey_runs.ended_at",
      ])
      .where("journey_runs.id", "=", runId)
      .executeTakeFirst();
    if (!r) throw notFound("Journey run");
    assertBrandAccess(ctx, r.brand_id, "Journey run");
    return r;
  }
}

function name(value: string) {
  const n = value.trim();
  if (!n || n.length > 120)
    throw validation("Check the name", [
      { field: "name", code: "invalid", message: "Use 1 to 120 characters" },
    ]);
  return n;
}

const transition = (message: string) => new AppError("invalid_state_transition", message);

/** The first step that names an entity, so the builder can show the issue on it. */
function nodeUsing(d: Definition, id: string): string | null {
  for (const n of d.nodes) if (JSON.stringify(n).includes(id)) return n.id;
  return null;
}
