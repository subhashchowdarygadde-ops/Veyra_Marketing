import { Readable } from "node:stream";
import { sql } from "kysely";
import { audit } from "../../../shared/audit.js";
import type { Clock } from "../../../shared/clock.js";
import { requirePermission, systemContext, type TenantContext } from "../../../shared/context.js";
import { withTenant, withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import type { ExportsTable } from "../../../shared/db-schema.js";
import { AppError, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueJob } from "../../../shared/jobs.js";
import { decodeCursor, encodeCursor } from "../../../shared/pagination.js";
import { csvLine } from "../domain/csv.js";
import type { FieldDef } from "../domain/custom-fields.js";
import type { ContactFilters, ContactService } from "./contact-service.js";
import type { ActivityPort, ConsentPort, FilesPort } from "./ports.js";

/** Background job that builds an export file (apps/worker). */
export const EXPORT_TASK = "audience_export:run";
/** Export files are deleted this long after they are ready. */
export const EXPORT_TTL_DAYS = 7;
const PAGE = 1000;

/** Columns a contacts export can have, besides custom fields (attributes.<key>). */
export const EXPORT_FIELDS = [
  "id",
  "email",
  "phone",
  "external_id",
  "first_name",
  "last_name",
  "company_name",
  "job_title",
  "country",
  "region",
  "city",
  "locale",
  "time_zone",
  "audience_type",
  "lifecycle_stage",
  "source",
  "created_at",
  "updated_at",
  "tags",
  "lists",
  "email_marketing",
  "sms_marketing",
  "whatsapp_marketing",
] as const;

const COLUMN_OF: Record<string, string> = { email: "primary_email", phone: "primary_phone" };

const PUBLIC_COLUMNS = [
  "id",
  "kind",
  "status",
  "filters",
  "fields",
  "contact_id",
  "row_count",
  "error",
  "requested_by_type",
  "requested_by",
  "created_at",
  "completed_at",
  "expires_at",
] as const;

/** Brands whose lists the requester may see, stored with the export (null = all). */
type Scope = { brand_ids: string[] | null };

function marketing(state: { status: string; marketable: boolean; suppressed: boolean } | undefined) {
  if (!state) return "";
  return state.suppressed ? "suppressed" : state.marketable ? "subscribed" : state.status;
}

/**
 * Contact exports (CSV) and data subject access exports (JSON), built by the worker and kept as a
 * private file for 7 days. Only the person (or API key) that asked for an export can download it.
 */
export class ExportService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly contacts: ContactService,
    private readonly consent: ConsentPort,
    private readonly files: FilesPort,
    private readonly activity: ActivityPort,
  ) {}

  // ------------------------------------------------------------------ HTTP API

  async createContactsExport(ctx: TenantContext, input: { filters: ContactFilters; fields?: string[] }) {
    requirePermission(ctx, "contacts.export");
    return this.create(ctx, async (tx) => {
      if (input.filters.list_id) {
        const list = await tx
          .selectFrom("lists")
          .select("brand_id")
          .where("id", "=", input.filters.list_id)
          .executeTakeFirst();
        if (!list || (list.brand_id && !ctx.brands.all && !ctx.brands.brandIds.includes(list.brand_id)))
          throw notFound("List");
      }
      if (input.filters.segment_id)
        await this.contacts.assertSegmentVisible(tx, ctx, input.filters.segment_id);
      const defs = await this.fieldDefs(tx);
      const fields = input.fields?.length ? [...new Set(input.fields)] : this.defaultFields(defs);
      const active = new Set(defs.filter((d) => !d.archived_at).map((d) => `attributes.${d.key}`));
      const bad = fields.filter((f) => !(EXPORT_FIELDS as readonly string[]).includes(f) && !active.has(f));
      if (bad.length)
        throw validation(
          "Check the export columns",
          bad.map((f) => ({ field: "fields", code: "invalid", message: `Unknown column ${f}` })),
        );
      const scope: Scope = { brand_ids: ctx.brands.all ? null : [...ctx.brands.brandIds] };
      return {
        kind: "contacts" as const,
        filters: { ...input.filters, _scope: scope },
        fields,
        contact_id: null,
      };
    });
  }

  /** Everything VEYRA Marketing holds about one contact, as JSON (GDPR Art. 15, DPDP s.11). */
  async createDataSubjectExport(ctx: TenantContext, contactId: string) {
    requirePermission(ctx, "compliance.manage");
    return this.create(ctx, async (tx) => {
      const c = await tx.selectFrom("contacts").select("id").where("id", "=", contactId).executeTakeFirst();
      if (!c) throw notFound("Contact");
      return { kind: "data_subject_access" as const, filters: {}, fields: [], contact_id: contactId };
    });
  }

  async list(ctx: TenantContext, q: { limit: number; cursor?: string }) {
    requirePermission(ctx, "contacts.read");
    const cursor = decodeCursor(q.cursor);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let query = this.mine(tx, ctx).select(PUBLIC_COLUMNS);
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
        items: items.map((r) => this.present(r)),
        next_cursor:
          rows.length > q.limit && last
            ? encodeCursor({ t: last.created_at.toISOString(), id: last.id })
            : null,
      };
    });
  }

  async get(ctx: TenantContext, id: string) {
    requirePermission(ctx, "contacts.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const r = await this.mine(tx, ctx).select(PUBLIC_COLUMNS).where("id", "=", id).executeTakeFirst();
      if (!r) throw notFound("Export");
      return this.present(r);
    });
  }

  async download(ctx: TenantContext, id: string) {
    const e = await withTenant(this.db, ctx.orgId, (tx) =>
      this.mine(tx, ctx).select(["id", "kind", "status", "file_id"]).where("id", "=", id).executeTakeFirst(),
    );
    if (!e) throw notFound("Export");
    requirePermission(ctx, e.kind === "contacts" ? "contacts.export" : "compliance.manage");
    if (e.status !== "completed" || !e.file_id)
      throw new AppError(
        "invalid_state_transition",
        e.status === "expired" ? "This export has expired" : "The export is not ready yet",
      );
    await withTenant(this.db, ctx.orgId, (tx) =>
      audit(tx, ctx, { action: "export.downloaded", subjectType: "export", subjectId: id }),
    );
    return this.files.downloadInternal(ctx.orgId, e.file_id);
  }

  // ------------------------------------------------------------------ worker

  async run(orgId: string, id: string): Promise<void> {
    const ctx = systemContext(orgId, `export:${id}`);
    const e = await withTenant(this.db, orgId, async (tx) => {
      const row = await tx
        .selectFrom("exports")
        .selectAll()
        .where("id", "=", id)
        .forUpdate()
        .executeTakeFirst();
      if (!row || (row.status !== "queued" && row.status !== "running")) return null;
      await tx.updateTable("exports").set({ status: "running" }).where("id", "=", id).execute();
      return row;
    });
    if (!e) return;
    try {
      const built =
        e.kind === "contacts"
          ? { ...(await this.contactsCsv(orgId, e)), filename: `contacts-${id}.csv`, mime: "text/csv" }
          : {
              ...(await this.dataSubjectJson(orgId, e.contact_id)),
              filename: `data-access-${id}.json`,
              mime: "application/json",
            };
      const file = await this.files.storeInternal(orgId, {
        filename: built.filename,
        mimeType: built.mime,
        purpose: "export",
        createdBy: e.requested_by_type === "user" ? e.requested_by : null,
        body: built.body,
      });
      await withTenant(this.db, orgId, async (tx) => {
        const now = this.clock.now();
        await tx
          .updateTable("exports")
          .set({
            status: "completed",
            file_id: file.id,
            row_count: built.rows(),
            completed_at: now,
            expires_at: new Date(now.getTime() + EXPORT_TTL_DAYS * 86_400_000),
          })
          .where("id", "=", id)
          .execute();
        await audit(tx, ctx, {
          action: "export.completed",
          subjectType: "export",
          subjectId: id,
          changes: { kind: e.kind, rows: built.rows() },
        });
      });
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      await withTenant(this.db, orgId, (tx) =>
        tx
          .updateTable("exports")
          .set({ status: "failed", error: err.message.slice(0, 1000) })
          .where("id", "=", id)
          .execute(),
      );
    }
  }

  /** Deletes export files past their expiry, across organizations (hourly maintenance). */
  async expire(limit = 500): Promise<number> {
    const due = await withoutTenant(
      this.db,
      async (tx) =>
        (
          await sql<{
            id: string;
            organization_id: string;
          }>`SELECT * FROM app_expired_exports(${this.clock.now()}, ${limit})`.execute(tx)
        ).rows,
    );
    for (const d of due) {
      const fileId = await withTenant(this.db, d.organization_id, async (tx) => {
        const r = await tx
          .selectFrom("exports")
          .select("file_id")
          .where("id", "=", d.id)
          .forUpdate()
          .executeTakeFirst();
        await tx
          .updateTable("exports")
          .set({ status: "expired", file_id: null })
          .where("id", "=", d.id)
          .execute();
        return r?.file_id ?? null;
      });
      if (fileId) await this.files.removeInternal(d.organization_id, fileId);
    }
    return due.length;
  }

  // ------------------------------------------------------------------ internals

  private async create(
    ctx: TenantContext,
    build: (tx: Tx) => Promise<{
      kind: ExportsTable["kind"];
      filters: Record<string, unknown>;
      fields: string[];
      contact_id: string | null;
    }>,
  ) {
    const id = newId();
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const spec = await build(tx);
      await tx
        .insertInto("exports")
        .values({
          id,
          organization_id: ctx.orgId,
          kind: spec.kind,
          filters: JSON.stringify(spec.filters),
          fields: spec.fields,
          contact_id: spec.contact_id,
          requested_by_type: ctx.actor.type as "user" | "api_key" | "system",
          requested_by: ctx.actor.id,
        })
        .execute();
      await enqueueJob(
        tx,
        EXPORT_TASK,
        { organization_id: ctx.orgId, export_id: id },
        { jobKey: `export:${id}`, maxAttempts: 5 },
      );
      await audit(tx, ctx, {
        action: "export.requested",
        subjectType: "export",
        subjectId: id,
        changes: { kind: spec.kind, fields: spec.fields, contact_id: spec.contact_id },
      });
    });
    return this.get(ctx, id);
  }

  private async contactsCsv(orgId: string, e: { filters: Record<string, unknown>; fields: string[] }) {
    const { _scope, ...raw } = e.filters as ContactFilters & { _scope?: Scope };
    const filters: ContactFilters = {
      ...raw,
      created_from: raw.created_from ? new Date(raw.created_from) : undefined,
      created_to: raw.created_to ? new Date(raw.created_to) : undefined,
    };
    const brandIds = _scope?.brand_ids ?? null;
    const fields = e.fields;
    let rows = 0;
    const nextPage = (after: string | null) => this.contactsPage(orgId, filters, fields, brandIds, after);
    async function* lines() {
      yield csvLine(fields);
      // Keyset on the id alone (time-ordered UUIDv7): timestamps lose microseconds in JavaScript.
      let after: string | null = null;
      for (;;) {
        const page = await nextPage(after);
        if (!page.lines.length) return;
        after = page.last;
        rows += page.lines.length;
        yield page.lines.join("");
      }
    }
    return { body: Readable.from(lines()), rows: () => rows };
  }

  private contactsPage(
    orgId: string,
    filters: ContactFilters,
    fields: string[],
    brandIds: string[] | null,
    after: string | null,
  ): Promise<{ lines: string[]; last: string | null }> {
    return withTenant(this.db, orgId, async (tx) => {
      let q = this.contacts.filtered(tx, filters).selectAll("contacts");
      if (after) q = q.where("contacts.id", ">", after);
      const batch = await q.orderBy("contacts.id").limit(PAGE).execute();
      if (!batch.length) return { lines: [], last: null };
      const ids = batch.map((c) => c.id);
      const tags = fields.includes("tags")
        ? await tx
            .selectFrom("contact_tags")
            .innerJoin("tags", "tags.id", "contact_tags.tag_id")
            .select(["contact_tags.contact_id", "tags.name"])
            .where("contact_tags.contact_id", "in", ids)
            .orderBy("tags.name")
            .execute()
        : [];
      let lists: { contact_id: string; name: string }[] = [];
      if (fields.includes("lists")) {
        let lq = tx
          .selectFrom("list_memberships")
          .innerJoin("lists", "lists.id", "list_memberships.list_id")
          .select(["list_memberships.contact_id", "lists.name"])
          .where("list_memberships.contact_id", "in", ids);
        if (brandIds)
          lq = lq.where((eb) =>
            eb.or([
              eb("lists.brand_id", "is", null),
              ...(brandIds.length ? [eb("lists.brand_id", "in", brandIds)] : []),
            ]),
          );
        lists = await lq.orderBy("lists.name").execute();
      }
      const summaries = fields.some((f) => f.endsWith("_marketing"))
        ? await this.consent.summaries(tx, orgId, batch)
        : new Map();
      const lines = batch.map((c) => {
        const values = fields.map((f) => {
          if (f === "tags") return tags.filter((t) => t.contact_id === c.id).map((t) => t.name);
          if (f === "lists") return lists.filter((l) => l.contact_id === c.id).map((l) => l.name);
          if (f.endsWith("_marketing")) return marketing(summaries.get(c.id)?.[f.replace("_marketing", "")]);
          if (f.startsWith("attributes.")) return (c.attributes as Record<string, unknown>)[f.slice(11)];
          return (c as Record<string, unknown>)[COLUMN_OF[f] ?? f];
        });
        return csvLine(values);
      });
      return { lines, last: batch[batch.length - 1]!.id };
    });
  }

  private async dataSubjectJson(orgId: string, contactId: string | null) {
    if (!contactId) throw new AppError("not_found", "The contact was erased before the export was built");
    const data = await withTenant(this.db, orgId, async (tx) => {
      const contact = await tx
        .selectFrom("contacts")
        .selectAll()
        .where("id", "=", contactId)
        .executeTakeFirst();
      if (!contact) throw new AppError("not_found", "The contact was erased before the export was built");
      const { organization_id: _o, created_by: _c, ...profile } = contact;
      const identifiers = await tx
        .selectFrom("contact_identifiers")
        .select(["type", "value_normalised as value", "is_primary", "verified_at", "created_at"])
        .where("contact_id", "=", contactId)
        .execute();
      const tags = await tx
        .selectFrom("contact_tags")
        .innerJoin("tags", "tags.id", "contact_tags.tag_id")
        .select(["tags.name", "contact_tags.added_at", "contact_tags.source"])
        .where("contact_tags.contact_id", "=", contactId)
        .execute();
      const lists = await tx
        .selectFrom("list_memberships")
        .innerJoin("lists", "lists.id", "list_memberships.list_id")
        .select(["lists.name", "list_memberships.added_at", "list_memberships.source"])
        .where("list_memberships.contact_id", "=", contactId)
        .execute();
      return {
        generated_at: this.clock.now().toISOString(),
        about:
          "Personal data held by VEYRA Marketing about this contact, for the organization that controls it.",
        profile,
        identifiers,
        tags,
        lists,
        ...(await this.consent.dataSubjectRecords(tx, orgId, contactId)),
        ...(await this.activity.dataSubjectRecords(tx, contactId)),
      };
    });
    return { body: Readable.from([JSON.stringify(data, null, 2)]), rows: () => 1 };
  }

  /** Exports are visible to whoever asked for them. */
  private mine(tx: Tx, ctx: TenantContext) {
    return tx
      .selectFrom("exports")
      .where("requested_by_type", "=", ctx.actor.type as "user" | "api_key" | "system")
      .where((eb) => (ctx.actor.id ? eb("requested_by", "=", ctx.actor.id) : eb("requested_by", "is", null)));
  }

  private defaultFields(defs: FieldDef[]) {
    return [...EXPORT_FIELDS, ...defs.filter((d) => !d.archived_at).map((d) => `attributes.${d.key}`)];
  }

  private async fieldDefs(tx: Tx): Promise<FieldDef[]> {
    return (await tx
      .selectFrom("custom_field_definitions")
      .select(["key", "label", "data_type", "options", "archived_at"])
      .execute()) as FieldDef[];
  }

  private present<T extends { filters: unknown; status: string }>(r: T) {
    const { _scope, ...filters } = (r.filters ?? {}) as Record<string, unknown>;
    void _scope;
    return { ...r, filters, download_available: r.status === "completed" };
  }
}
