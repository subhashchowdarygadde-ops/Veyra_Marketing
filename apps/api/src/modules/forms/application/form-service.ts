import { randomBytes } from "node:crypto";
import { sql } from "kysely";
import { csvLine } from "../../audience/index.js";
import { audit } from "../../../shared/audit.js";
import { scopeToBrands } from "../../../shared/brand-scope.js";
import type { Clock } from "../../../shared/clock.js";
import { assertBrandAccess, requirePermission, type TenantContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, conflict, notFound, validation, type ErrorDetail } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { decodeCursor, encodeCursor } from "../../../shared/pagination.js";
import {
  DEFAULT_DEFINITION,
  DEFAULT_SETTINGS,
  validateForm,
  type FormDefinition,
  type FormSettings,
} from "../domain/definition.js";

const MAX_FORMS = 200;
const EXPORT_ROWS = 50_000;

const COLUMNS = [
  "id",
  "brand_id",
  "name",
  "status",
  "public_key",
  "definition",
  "settings",
  "version",
  "published_version",
  "has_changes",
  "submission_count",
  "view_count",
  "created_at",
  "updated_at",
] as const;

/**
 * Forms (forms module): building, publishing and the submissions of a form. A form belongs to one
 * brand and may only use that brand's topics and lists that are shared or of the same brand.
 * Publishing freezes the definition and settings as a version that public pages use.
 */
export class FormService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  async list(ctx: TenantContext, opts: { include_archived?: boolean } = {}) {
    requirePermission(ctx, "forms.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let q = scopeToBrands(
        tx
          .selectFrom("forms")
          .select([
            "id",
            "brand_id",
            "name",
            "status",
            "public_key",
            "published_version",
            "has_changes",
            "submission_count",
            "view_count",
            "updated_at",
          ]),
        "forms",
        ctx.brands,
      );
      if (!opts.include_archived) q = q.where("status", "<>", "archived");
      return q.orderBy(sql`lower(name)`).execute();
    });
  }

  async get(ctx: TenantContext, id: string) {
    requirePermission(ctx, "forms.read");
    return withTenant(this.db, ctx.orgId, (tx) => this.find(tx, ctx, id));
  }

  async create(
    ctx: TenantContext,
    input: { name: string; brand_id: string; definition?: FormDefinition; settings?: Partial<FormSettings> },
  ) {
    requirePermission(ctx, "forms.write");
    assertBrandAccess(ctx, input.brand_id, "Brand");
    const id = newId();
    const definition = input.definition ?? DEFAULT_DEFINITION;
    const settings = { ...DEFAULT_SETTINGS, ...input.settings };
    await this.unique(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const brand = await tx
          .selectFrom("brands")
          .select("archived_at")
          .where("id", "=", input.brand_id)
          .executeTakeFirst();
        if (!brand) throw notFound("Brand");
        if (brand.archived_at) throw new AppError("invalid_state_transition", "The brand is archived");
        const { n } = await tx
          .selectFrom("forms")
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .where("status", "<>", "archived")
          .executeTakeFirstOrThrow();
        if (Number(n) >= MAX_FORMS)
          throw new AppError("limit_exceeded", `An organization can have ${MAX_FORMS} active forms`);
        await this.check(tx, ctx, input.brand_id, definition, settings, false);
        await tx
          .insertInto("forms")
          .values({
            id,
            organization_id: ctx.orgId,
            brand_id: input.brand_id,
            name: input.name.trim(),
            public_key: randomBytes(16).toString("base64url"),
            definition: JSON.stringify(definition),
            settings: JSON.stringify(settings),
            created_by: ctx.userId,
          })
          .execute();
        await audit(tx, ctx, {
          action: "form.created",
          subjectType: "form",
          subjectId: id,
          brandId: input.brand_id,
          changes: { name: input.name },
        });
      }),
    );
    return this.get(ctx, id);
  }

  /** Saves the working copy. Public pages keep using the published version until it is published again. */
  async update(
    ctx: TenantContext,
    id: string,
    input: { name?: string; definition?: FormDefinition; settings?: Partial<FormSettings>; version?: number },
  ) {
    requirePermission(ctx, "forms.write");
    await this.unique(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const f = await this.find(tx, ctx, id, true);
        if (f.status === "archived") throw new AppError("invalid_state_transition", "Restore the form first");
        if (input.version !== undefined && input.version !== f.version)
          throw conflict("Someone else changed this form. Reload it and try again.", [
            { field: "version", code: "stale", message: `Current version is ${f.version}` },
          ]);
        const definition = input.definition ?? (f.definition as unknown as FormDefinition);
        // Settings not given keep their current value.
        const settings = {
          ...DEFAULT_SETTINGS,
          ...(f.settings as unknown as FormSettings),
          ...input.settings,
        };
        await this.check(tx, ctx, f.brand_id, definition, settings, false);
        const contentChanged = input.definition !== undefined || input.settings !== undefined;
        await tx
          .updateTable("forms")
          .set({
            ...(input.name !== undefined && { name: input.name.trim() }),
            definition: JSON.stringify(definition),
            settings: JSON.stringify(settings),
            version: f.version + 1,
            ...(contentChanged && { has_changes: true }),
          })
          .where("id", "=", id)
          .execute();
        await audit(tx, ctx, {
          action: "form.updated",
          subjectType: "form",
          subjectId: id,
          brandId: f.brand_id,
          changes: { fields: Object.keys(input).filter((k) => k !== "version") },
        });
      }),
    );
    return this.get(ctx, id);
  }

  /** Makes the working copy live as a new published version. */
  async publish(ctx: TenantContext, id: string) {
    requirePermission(ctx, "forms.publish");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const f = await this.find(tx, ctx, id, true);
      if (f.status === "archived") throw new AppError("invalid_state_transition", "Restore the form first");
      const definition = f.definition as unknown as FormDefinition;
      const settings = f.settings as unknown as FormSettings;
      await this.check(tx, ctx, f.brand_id, definition, settings, true);
      const version = (f.published_version ?? 0) + 1;
      await tx
        .insertInto("form_versions")
        .values({
          organization_id: ctx.orgId,
          form_id: id,
          version,
          definition: JSON.stringify(definition),
          settings: JSON.stringify(settings),
          published_by: ctx.userId,
        })
        .execute();
      await tx
        .updateTable("forms")
        .set({ status: "published", published_version: version, has_changes: false })
        .where("id", "=", id)
        .execute();
      await audit(tx, ctx, {
        action: "form.published",
        subjectType: "form",
        subjectId: id,
        brandId: f.brand_id,
        changes: { version },
      });
    });
    return this.get(ctx, id);
  }

  /** draft: the public pages stop accepting submissions; archived: hidden from the list too. */
  async setStatus(ctx: TenantContext, id: string, to: "draft" | "archived" | "restore") {
    requirePermission(ctx, to === "draft" ? "forms.publish" : "forms.write");
    await this.unique(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const f = await this.find(tx, ctx, id, true);
        const status = to === "restore" ? "draft" : to;
        if (to === "restore" && f.status !== "archived") return;
        if (f.status === status) return;
        await tx.updateTable("forms").set({ status }).where("id", "=", id).execute();
        await audit(tx, ctx, {
          action: to === "draft" ? "form.unpublished" : to === "archived" ? "form.archived" : "form.restored",
          subjectType: "form",
          subjectId: id,
          brandId: f.brand_id,
        });
      }),
    );
    return this.get(ctx, id);
  }

  async submissions(
    ctx: TenantContext,
    id: string,
    q: { limit: number; cursor?: string; include_spam?: boolean },
  ) {
    requirePermission(ctx, "forms.read");
    requirePermission(ctx, "contacts.read");
    const cursor = decodeCursor(q.cursor);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await this.find(tx, ctx, id);
      let query = tx
        .selectFrom("form_submissions")
        .select([
          "id",
          "form_version",
          "contact_id",
          "status",
          "data",
          "utm",
          "page_url",
          "spam_reason",
          "created_at",
          "confirmed_at",
        ])
        .where("form_id", "=", id);
      if (!q.include_spam) query = query.where("status", "<>", "spam");
      if (cursor)
        query = query.where((eb) =>
          eb.or([
            eb("created_at", "<", new Date(cursor.t)),
            eb.and([eb("created_at", "=", new Date(cursor.t)), eb("id", "<", cursor.id)]),
          ]),
        );
      const rows = await query
        .orderBy("created_at", "desc")
        .orderBy("id", "desc")
        .limit(q.limit + 1)
        .execute();
      const items = rows.slice(0, q.limit);
      const last = items[items.length - 1];
      return {
        items,
        next_cursor:
          rows.length > q.limit && last
            ? encodeCursor({ t: last.created_at.toISOString(), id: last.id })
            : null,
      };
    });
  }

  /** Submissions as CSV (newest 50,000, spam left out), formula-safe. */
  async exportSubmissions(ctx: TenantContext, id: string): Promise<{ filename: string; body: string }> {
    requirePermission(ctx, "forms.read");
    requirePermission(ctx, "contacts.export");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const f = await this.find(tx, ctx, id);
      const rows = await tx
        .selectFrom("form_submissions")
        .select(["id", "contact_id", "status", "data", "utm", "created_at", "confirmed_at"])
        .where("form_id", "=", id)
        .where("status", "<>", "spam")
        .orderBy("created_at", "desc")
        .limit(EXPORT_ROWS)
        .execute();
      const fields = (f.definition as unknown as FormDefinition).fields.map((x) => x.id);
      const keys = new Set(fields);
      for (const r of rows)
        for (const k of Object.keys((r.data as Record<string, unknown>) ?? {})) keys.add(k);
      const cols = [...keys];
      const lines = [
        csvLine([
          "submitted_at",
          "status",
          "contact_id",
          ...cols,
          "utm_source",
          "utm_medium",
          "utm_campaign",
          "confirmed_at",
        ]),
      ];
      for (const r of rows) {
        const d = (r.data as Record<string, unknown>) ?? {};
        const u = r.utm as Record<string, string>;
        lines.push(
          csvLine([
            r.created_at.toISOString(),
            r.status,
            r.contact_id ?? "",
            ...cols.map((c) =>
              Array.isArray(d[c]) ? (d[c] as string[]).join("; ") : d[c] === undefined ? "" : String(d[c]),
            ),
            u.utm_source ?? "",
            u.utm_medium ?? "",
            u.utm_campaign ?? "",
            r.confirmed_at?.toISOString() ?? "",
          ]),
        );
      }
      await audit(tx, ctx, {
        action: "form.submissions_exported",
        subjectType: "form",
        subjectId: id,
        brandId: f.brand_id,
        changes: { rows: rows.length },
      });
      return {
        filename: `${f.name.replace(/[^A-Za-z0-9 _-]/g, "").trim() || "form"}-submissions.csv`,
        body: lines.join(""),
      };
    });
  }

  // ------------------------------------------------------------------ internals

  /**
   * Structure, then the objects the form names. `strict` (publishing) also refuses archived lists
   * and topics; saving a draft allows them so work is not lost.
   */
  private async check(
    tx: Tx,
    ctx: TenantContext,
    brandId: string,
    definition: FormDefinition,
    settings: FormSettings,
    strict: boolean,
  ) {
    const custom = await tx
      .selectFrom("custom_field_definitions")
      .select(["key", "data_type"])
      .where("archived_at", "is", null)
      .execute();
    const { errors, topicIds } = validateForm(
      definition,
      settings,
      new Map(custom.map((c) => [c.key, c.data_type])),
    );
    const missing: ErrorDetail[] = [];
    if (settings.list_ids.length) {
      const lists = await tx
        .selectFrom("lists")
        .select(["id", "brand_id", "archived_at"])
        .where("id", "in", settings.list_ids)
        .execute();
      if (
        lists.length !== new Set(settings.list_ids).size ||
        lists.some((l) => (l.brand_id && l.brand_id !== brandId) || (strict && l.archived_at))
      )
        missing.push({
          field: "settings.list_ids",
          code: "not_found",
          message: "Use active lists of this brand or shared lists",
        });
    }
    if (settings.tag_ids.length) {
      const tags = await tx.selectFrom("tags").select("id").where("id", "in", settings.tag_ids).execute();
      if (tags.length !== new Set(settings.tag_ids).size)
        missing.push({ field: "settings.tag_ids", code: "not_found", message: "A tag no longer exists" });
    }
    if (topicIds.size) {
      const topics = await tx
        .selectFrom("subscription_topics")
        .select(["id", "brand_id", "channel", "archived_at"])
        .where("id", "in", [...topicIds])
        .execute();
      const ok = (tid: string, channel: string) => {
        const t = topics.find((x) => x.id === tid);
        return t && t.brand_id === brandId && t.channel === channel && !(strict && t.archived_at);
      };
      definition.fields.forEach((f, i) => {
        if (f.type === "consent" && f.consent?.topic_id && !ok(f.consent.topic_id, f.consent.channel))
          missing.push({
            field: `definition.fields.${i}.consent.topic_id`,
            code: "not_found",
            message: "Use an active topic of this brand and channel",
          });
      });
    }
    if (errors.length || missing.length) throw validation("Check the form", [...errors, ...missing]);
  }

  private async find(tx: Tx, ctx: TenantContext, id: string, lock = false) {
    let q = tx.selectFrom("forms").select(COLUMNS).where("id", "=", id);
    if (lock) q = q.forUpdate();
    const f = await q.executeTakeFirst();
    if (!f) throw notFound("Form");
    assertBrandAccess(ctx, f.brand_id, "Form");
    return f;
  }

  private async unique<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (isUniqueViolation(err, "forms_org_name_key"))
        throw conflict("A form with this name already exists in this brand", [
          { field: "name", code: "duplicate", message: "Choose another name" },
        ]);
      throw err;
    }
  }
}
