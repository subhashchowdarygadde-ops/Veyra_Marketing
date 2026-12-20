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
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, conflict, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import {
  Definition,
  TRIGGER_EVENTS,
  emptyDefinition,
  references,
  validate,
  type Issue,
} from "../domain/definition.js";
import { cancelRun, scheduleStep } from "./runs.js";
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

  async create(ctx: TenantContext, input: { name: string; brand_id: string; description?: string | null }) {
    requirePermission(ctx, "journeys.write");
    assertBrandAccess(ctx, input.brand_id, "Brand");
    const id = newId();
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
          draft: JSON.stringify(emptyDefinition()),
          created_by: ctx.userId,
        })
        .execute();
      await audit(tx, ctx, {
        action: "journey.created",
        subjectType: "journey",
        subjectId: id,
        brandId: input.brand_id,
        changes: { name: input.name },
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

/** Trigger types per domain event, for the router. */
export const TRIGGERS_BY_EVENT = Object.entries(TRIGGER_EVENTS).reduce<Record<string, string[]>>(
  (acc, [trigger, event]) => ({ ...acc, [event]: [...(acc[event] ?? []), trigger] }),
  {},
);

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
