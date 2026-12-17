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
import { isUniqueViolation, withTenant, withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, conflict, notFound, validation, type ErrorDetail } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueJob } from "../../../shared/jobs.js";
import { enqueueEvents } from "../../../shared/outbox.js";
import { decodeCursor, encodeCursor } from "../../../shared/pagination.js";
import {
  STANDARD_FIELDS,
  kindOfCustomField,
  validateRules,
  type FieldInfo,
  type Group,
} from "../domain/rules.js";
import { compile } from "./compiler.js";

/** Background job that refreshes one segment's membership (apps/worker). */
export const SEGMENT_REFRESH_TASK = "segments:refresh";
/** Hourly: queues a refresh for segments that depend on time or have not been refreshed lately. */
export const SEGMENTS_SCHEDULE_TASK = "segments:schedule";

const MAX_SEGMENTS = 500;
const ESTIMATE_TIMEOUT = "10s";
const REFRESH_TIMEOUT = "300s";
const SAMPLE = 10;

export interface SegmentInput {
  name: string;
  description?: string | null;
  brand_id: string | null;
  rules: Group;
}

const COLUMNS = [
  "id",
  "brand_id",
  "name",
  "description",
  "rules",
  "version",
  "time_based",
  "member_count",
  "refresh_status",
  "last_refreshed_at",
  "refresh_error",
  "archived_at",
  "created_at",
  "updated_at",
] as const;

const SAMPLE_COLUMNS = [
  "id",
  "first_name",
  "last_name",
  "primary_email",
  "primary_phone",
  "external_id",
] as const;

function isTimeout(err: unknown) {
  return (err as { code?: string })?.code === "57014";
}

/**
 * Segments (segmentation module): saved rules over the organization's contacts, with a live estimate
 * and a materialised membership that the worker refreshes (on save, on request and hourly for rules
 * that depend on time). A segment is shared or belongs to one brand, like a list.
 */
export class SegmentService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  // ------------------------------------------------------------------ HTTP API

  async list(ctx: TenantContext, opts: { include_archived?: boolean } = {}) {
    requirePermission(ctx, "segments.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let q = scopeToBrands(tx.selectFrom("segments").select(COLUMNS), "segments", ctx.brands);
      if (!opts.include_archived) q = q.where("archived_at", "is", null);
      return q.orderBy(sql`lower(name)`).execute();
    });
  }

  async get(ctx: TenantContext, id: string) {
    requirePermission(ctx, "segments.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const s = await this.find(tx, ctx, id);
      const refreshes = await tx
        .selectFrom("segment_refreshes")
        .select([
          "version",
          "trigger",
          "status",
          "entered",
          "exited",
          "member_count",
          "duration_ms",
          "error",
          "created_at",
        ])
        .where("segment_id", "=", id)
        .orderBy("created_at", "desc")
        .limit(10)
        .execute();
      return { ...s, refreshes };
    });
  }

  async create(ctx: TenantContext, input: SegmentInput) {
    requirePermission(ctx, "segments.write");
    this.checkBrand(ctx, input.brand_id);
    const id = newId();
    await this.unique(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const { n } = await tx
          .selectFrom("segments")
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .where("archived_at", "is", null)
          .executeTakeFirstOrThrow();
        if (Number(n) >= MAX_SEGMENTS)
          throw new AppError("limit_exceeded", `An organization can have ${MAX_SEGMENTS} active segments`);
        if (input.brand_id) await this.assertBrandActive(tx, input.brand_id);
        const timeBased = await this.checkRules(tx, ctx, input.rules, input.brand_id);
        await tx
          .insertInto("segments")
          .values({
            id,
            organization_id: ctx.orgId,
            brand_id: input.brand_id,
            name: input.name.trim(),
            description: input.description?.trim() || null,
            rules: JSON.stringify(input.rules),
            time_based: timeBased,
            created_by: ctx.userId,
          })
          .execute();
        await this.saveVersion(tx, ctx, id, 1, input.rules);
        await this.queueRefresh(tx, ctx.orgId, id, "saved");
        await audit(tx, ctx, {
          action: "segment.created",
          subjectType: "segment",
          subjectId: id,
          brandId: input.brand_id,
          changes: { name: input.name },
        });
      }),
    );
    return this.get(ctx, id);
  }

  /** Changing the rules makes a new version and queues a refresh. */
  async update(
    ctx: TenantContext,
    id: string,
    input: { name?: string; description?: string | null; rules?: Group; version?: number },
  ) {
    requirePermission(ctx, "segments.write");
    await this.unique(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const s = await this.find(tx, ctx, id, true);
        if (s.archived_at) throw new AppError("invalid_state_transition", "Restore the segment first");
        if (input.version !== undefined && input.version !== s.version)
          throw conflict("Someone else changed this segment. Reload it and try again.", [
            { field: "version", code: "stale", message: `Current version is ${s.version}` },
          ]);
        const rulesChanged =
          input.rules !== undefined && JSON.stringify(input.rules) !== JSON.stringify(s.rules);
        const timeBased = rulesChanged
          ? await this.checkRules(tx, ctx, input.rules!, s.brand_id)
          : s.time_based;
        const version = rulesChanged ? s.version + 1 : s.version;
        await tx
          .updateTable("segments")
          .set({
            ...(input.name !== undefined && { name: input.name.trim() }),
            ...(input.description !== undefined && { description: input.description?.trim() || null }),
            ...(rulesChanged && {
              rules: JSON.stringify(input.rules),
              version,
              time_based: timeBased,
              refresh_status: "pending" as const,
            }),
            updated_at: this.clock.now(),
          })
          .where("id", "=", id)
          .execute();
        if (rulesChanged) {
          await this.saveVersion(tx, ctx, id, version, input.rules!);
          await this.queueRefresh(tx, ctx.orgId, id, "saved");
        }
        await audit(tx, ctx, {
          action: "segment.updated",
          subjectType: "segment",
          subjectId: id,
          brandId: s.brand_id,
          changes: {
            fields: Object.keys(input).filter((k) => k !== "version" && (k !== "rules" || rulesChanged)),
            version,
          },
        });
      }),
    );
    return this.get(ctx, id);
  }

  async setArchived(ctx: TenantContext, id: string, archived: boolean) {
    requirePermission(ctx, "segments.write");
    await this.unique(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const s = await this.find(tx, ctx, id, true);
        if (Boolean(s.archived_at) === archived) return;
        await tx
          .updateTable("segments")
          .set({ archived_at: archived ? this.clock.now() : null })
          .where("id", "=", id)
          .execute();
        if (!archived) await this.queueRefresh(tx, ctx.orgId, id, "manual");
        await audit(tx, ctx, {
          action: archived ? "segment.archived" : "segment.restored",
          subjectType: "segment",
          subjectId: id,
          brandId: s.brand_id,
        });
      }),
    );
    return this.get(ctx, id);
  }

  /** Queues a refresh now (the membership is recomputed by the worker). */
  async requestRefresh(ctx: TenantContext, id: string) {
    requirePermission(ctx, "segments.write");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const s = await this.find(tx, ctx, id);
      if (s.archived_at) throw new AppError("invalid_state_transition", "Restore the segment first");
      await this.queueRefresh(tx, ctx.orgId, id, "manual");
    });
    return this.get(ctx, id);
  }

  /** How many contacts match rules right now, with a few of them. Nothing is saved. */
  async estimate(ctx: TenantContext, input: { rules: Group; brand_id?: string | null }) {
    requirePermission(ctx, "segments.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await this.checkRules(tx, ctx, input.rules, input.brand_id ?? null);
      const where = await this.compileFor(tx, ctx.orgId, input.rules);
      await sql`SET LOCAL statement_timeout = ${sql.lit(ESTIMATE_TIMEOUT)}`.execute(tx);
      try {
        const { n } = await tx
          .selectFrom("contacts")
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .where(where)
          .executeTakeFirstOrThrow();
        const sample = await tx
          .selectFrom("contacts")
          .select(SAMPLE_COLUMNS)
          .where(where)
          .orderBy("created_at", "desc")
          .limit(SAMPLE)
          .execute();
        return { count: Number(n), sample: sample.map(present) };
      } catch (err) {
        if (isTimeout(err))
          throw validation(
            "These rules take too long to count. Simplify them, for example with fewer text searches.",
          );
        throw err;
      }
    });
  }

  /** Current members (as of the last refresh), newest entries first. */
  async members(ctx: TenantContext, id: string, q: { limit: number; cursor?: string }) {
    requirePermission(ctx, "segments.read");
    requirePermission(ctx, "contacts.read");
    const cursor = decodeCursor(q.cursor);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await this.find(tx, ctx, id);
      let query = tx
        .selectFrom("segment_memberships as m")
        .innerJoin("contacts", "contacts.id", "m.contact_id")
        .select(SAMPLE_COLUMNS.map((c) => `contacts.${c}` as const))
        .select(["m.entered_at"])
        .where("m.segment_id", "=", id);
      if (cursor)
        query = query.where((eb) =>
          eb.or([
            eb("m.entered_at", "<", new Date(cursor.t)),
            eb.and([eb("m.entered_at", "=", new Date(cursor.t)), eb("m.contact_id", "<", cursor.id)]),
          ]),
        );
      const rows = await query
        .orderBy("m.entered_at", "desc")
        .orderBy("m.contact_id", "desc")
        .limit(q.limit + 1)
        .execute();
      const items = rows.slice(0, q.limit);
      const last = items[items.length - 1];
      return {
        items: items.map((r) => ({ ...present(r), entered_at: r.entered_at })),
        next_cursor:
          rows.length > q.limit && last
            ? encodeCursor({ t: last.entered_at.toISOString(), id: last.id })
            : null,
      };
    });
  }

  // ------------------------------------------------------------------ worker

  /**
   * Recomputes membership in one transaction: contacts that now match enter, those that no longer
   * match exit, each with a segment.entered / segment.exited event.
   */
  async refresh(orgId: string, id: string, trigger: "saved" | "manual" | "scheduled"): Promise<void> {
    const ctx = systemContext(orgId, `segment-refresh:${id}`);
    const started = Date.now();
    let version = 0;
    try {
      await withTenant(this.db, orgId, async (tx) => {
        const s = await tx
          .selectFrom("segments")
          .selectAll()
          .where("id", "=", id)
          .forUpdate()
          .executeTakeFirst();
        if (!s || s.archived_at) return;
        version = s.version;
        const where = await this.compileFor(tx, orgId, s.rules as unknown as Group);
        await sql`SET LOCAL statement_timeout = ${sql.lit(REFRESH_TIMEOUT)}`.execute(tx);
        const now = this.clock.now();
        // ON CONFLICT rather than NOT EXISTS over segment_memberships: an anti-join against the
        // table being inserted into was planned as a nested loop whenever the table looked empty
        // (a new organization's first segment), and rescanned the growing table for every row.
        const entered = await sql<{ contact_id: string }>`
          INSERT INTO segment_memberships (organization_id, segment_id, contact_id, entered_at)
          SELECT ${orgId}::uuid, ${id}::uuid, contacts.id, ${now}::timestamptz FROM contacts
          WHERE ${where}
          ON CONFLICT (organization_id, segment_id, contact_id) DO NOTHING
          RETURNING contact_id`.execute(tx);
        const exited = await sql<{ contact_id: string }>`
          DELETE FROM segment_memberships m WHERE m.segment_id = ${id}::uuid AND NOT EXISTS (
            SELECT 1 FROM contacts WHERE contacts.id = m.contact_id AND ${where})
          RETURNING contact_id`.execute(tx);
        const { n } = await tx
          .selectFrom("segment_memberships")
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .where("segment_id", "=", id)
          .executeTakeFirstOrThrow();
        const event = (r: { contact_id: string }) => ({
          subjectId: id,
          data: { segment_id: id, contact_id: r.contact_id },
        });
        await enqueueEvents(tx, ctx, "segment.entered", "segment", entered.rows.map(event));
        await enqueueEvents(tx, ctx, "segment.exited", "segment", exited.rows.map(event));
        await tx
          .updateTable("segments")
          .set({
            member_count: Number(n),
            refresh_status: "ready",
            refresh_error: null,
            last_refreshed_at: now,
          })
          .where("id", "=", id)
          .execute();
        await tx
          .insertInto("segment_refreshes")
          .values({
            id: newId(),
            organization_id: orgId,
            segment_id: id,
            version,
            trigger,
            status: "completed",
            entered: entered.rows.length,
            exited: exited.rows.length,
            member_count: Number(n),
            duration_ms: Date.now() - started,
          })
          .execute();
      });
    } catch (err) {
      // A refresh that cannot finish (for example a timeout) leaves the last membership in place.
      const message = isTimeout(err)
        ? "The refresh took too long. Simplify the rules."
        : err instanceof AppError
          ? err.message
          : null;
      if (message === null) throw err;
      await withTenant(this.db, orgId, async (tx) => {
        await tx
          .updateTable("segments")
          .set({ refresh_status: "failed", refresh_error: message })
          .where("id", "=", id)
          .execute();
        await tx
          .insertInto("segment_refreshes")
          .values({
            id: newId(),
            organization_id: orgId,
            segment_id: id,
            version,
            trigger,
            status: "failed",
            duration_ms: Date.now() - started,
            error: message,
          })
          .execute();
      });
    }
  }

  /** Queues refreshes for segments that are due, across organizations (hourly schedule). */
  async scheduleDue(limit = 1000): Promise<number> {
    const before = new Date(this.clock.now().getTime() - 60 * 60_000);
    return withoutTenant(this.db, async (tx) => {
      const due = (
        await sql<{
          id: string;
          organization_id: string;
        }>`SELECT * FROM app_segments_due(${before}, ${limit})`.execute(tx)
      ).rows;
      for (const d of due)
        await enqueueJob(
          tx,
          SEGMENT_REFRESH_TASK,
          { organization_id: d.organization_id, segment_id: d.id, trigger: "scheduled" },
          { jobKey: `segment:${d.id}`, maxAttempts: 3 },
        );
      return due.length;
    });
  }

  // ------------------------------------------------------------------ internals

  private async queueRefresh(tx: Tx, orgId: string, id: string, trigger: "saved" | "manual") {
    await tx.updateTable("segments").set({ refresh_status: "pending" }).where("id", "=", id).execute();
    // The job key collapses repeated requests into one pending refresh.
    await enqueueJob(
      tx,
      SEGMENT_REFRESH_TASK,
      { organization_id: orgId, segment_id: id, trigger },
      {
        jobKey: `segment:${id}`,
        maxAttempts: 3,
      },
    );
  }

  private async saveVersion(tx: Tx, ctx: TenantContext, id: string, version: number, rules: Group) {
    await tx
      .insertInto("segment_versions")
      .values({
        organization_id: ctx.orgId,
        segment_id: id,
        version,
        rules: JSON.stringify(rules),
        created_by: ctx.userId,
      })
      .execute();
  }

  /**
   * Fields rules may use. New rules may use active custom fields marked segmentable only; saved rules
   * keep compiling when a field is archived or no longer segmentable (strict = false).
   */
  private async fieldInfo(tx: Tx, strict = true): Promise<(field: string) => FieldInfo | null> {
    const defs = await tx
      .selectFrom("custom_field_definitions")
      .select(["key", "data_type", "options", "archived_at", "segmentable"])
      .execute();
    const custom = new Map(
      defs
        .filter((d) => !strict || (!d.archived_at && d.segmentable))
        .map((d) => [
          `attributes.${d.key}`,
          {
            kind: kindOfCustomField(d.data_type),
            options:
              d.data_type === "single_select" || d.data_type === "multi_select"
                ? (d.options as { value: string }[]).map((o) => o.value)
                : null,
          } satisfies FieldInfo,
        ]),
    );
    return (field) => STANDARD_FIELDS[field] ?? custom.get(field) ?? null;
  }

  private async compileFor(tx: Tx, orgId: string, rules: Group) {
    const org = await tx
      .selectFrom("organizations")
      .select("time_zone")
      .where("id", "=", orgId)
      .executeTakeFirstOrThrow();
    return compile(rules, {
      orgId,
      now: this.clock.now(),
      timeZone: org.time_zone,
      fieldInfo: await this.fieldInfo(tx, false),
    });
  }

  /**
   * Validates rules and the objects they name. A segment of a brand may use shared lists and topics
   * and those of its own brand only; anything the caller cannot see is reported as not found.
   */
  private async checkRules(
    tx: Tx,
    ctx: TenantContext,
    rules: Group,
    brandId: string | null,
  ): Promise<boolean> {
    const { errors, refs, timeBased } = validateRules(rules, await this.fieldInfo(tx));
    if (errors.length) throw validation("Check the segment rules", errors);
    const missing: ErrorDetail[] = [];
    if (refs.tagIds.size) {
      const found = await tx
        .selectFrom("tags")
        .select("id")
        .where("id", "in", [...refs.tagIds])
        .execute();
      if (found.length !== refs.tagIds.size)
        missing.push({ field: "rules", code: "not_found", message: "A tag in the rules no longer exists" });
    }
    const brandOk = (b: string | null) =>
      b === null ||
      ((brandId === null || b === brandId) && (ctx.brands.all || ctx.brands.brandIds.includes(b)));
    if (refs.listIds.size) {
      const found = await tx
        .selectFrom("lists")
        .select(["id", "brand_id"])
        .where("id", "in", [...refs.listIds])
        .execute();
      if (found.length !== refs.listIds.size || !found.every((l) => brandOk(l.brand_id)))
        missing.push({
          field: "rules",
          code: "not_found",
          message: "A list in the rules is not available to this segment",
        });
    }
    if (refs.topicIds.size) {
      const found = await tx
        .selectFrom("subscription_topics")
        .select(["id", "brand_id"])
        .where("id", "in", [...refs.topicIds])
        .execute();
      if (found.length !== refs.topicIds.size || !found.every((t) => brandOk(t.brand_id)))
        missing.push({
          field: "rules",
          code: "not_found",
          message: "A subscription topic in the rules is not available to this segment",
        });
    }
    if (missing.length) throw validation("Check the segment rules", missing);
    return timeBased;
  }

  private checkBrand(ctx: TenantContext, brandId: string | null) {
    // A shared segment is visible to every brand, so only people with all brands may create one.
    if (brandId === null && !ctx.brands.all)
      throw validation("Choose one of your brands for this segment", [
        { field: "brand_id", code: "required", message: "You can only create segments in your brands" },
      ]);
    assertBrandAccess(ctx, brandId, "Brand");
  }

  private async assertBrandActive(tx: Tx, brandId: string) {
    const b = await tx
      .selectFrom("brands")
      .select("archived_at")
      .where("id", "=", brandId)
      .executeTakeFirst();
    if (!b) throw notFound("Brand");
    if (b.archived_at) throw new AppError("invalid_state_transition", "The brand is archived");
  }

  private async find(tx: Tx, ctx: TenantContext, id: string, lock = false) {
    let q = tx.selectFrom("segments").select(COLUMNS).where("id", "=", id);
    if (lock) q = q.forUpdate();
    const s = await q.executeTakeFirst();
    if (!s) throw notFound("Segment");
    assertBrandAccess(ctx, s.brand_id, "Segment");
    return s;
  }

  private async unique<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (isUniqueViolation(err, "segments_org_name_key"))
        throw conflict("A segment with this name already exists", [
          { field: "name", code: "duplicate", message: "Choose another name" },
        ]);
      throw err;
    }
  }
}

function present(c: {
  id: string;
  first_name: string | null;
  last_name: string | null;
  primary_email: string | null;
  primary_phone: string | null;
  external_id: string | null;
}) {
  return {
    id: c.id,
    name: [c.first_name, c.last_name].filter(Boolean).join(" ") || null,
    email: c.primary_email,
    phone: c.primary_phone,
    external_id: c.external_id,
  };
}
