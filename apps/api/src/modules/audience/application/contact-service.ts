import { sql, type ExpressionBuilder, type Selectable } from "kysely";
import { audit, auditMany } from "../../../shared/audit.js";
import {
  assertBrandAccess,
  canAccessBrand,
  requirePermission,
  type TenantContext,
} from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db, type Tx } from "../../../shared/db.js";
import type {
  ContactSource,
  ContactsTable,
  Database,
  LifecycleStage,
  MembershipSource,
} from "../../../shared/db-schema.js";
import { conflict, notFound, validation, type ErrorDetail } from "../../../shared/errors.js";
import { isCountry, isLocale, isTimeZone } from "../../../shared/geo.js";
import { normaliseEmail, requireIdentifier, type IdentifierType } from "../../../shared/identifiers.js";
import { newId } from "../../../shared/ids.js";
import { enqueueEvent, enqueueEvents } from "../../../shared/outbox.js";
import { decodeCursor, encodeCursor } from "../../../shared/pagination.js";
import { applyAttributes, validateAttributes, type FieldDef } from "../domain/custom-fields.js";
import type { ConsentPort } from "./ports.js";

export const LIFECYCLE_STAGES: readonly LifecycleStage[] = [
  "subscriber",
  "lead",
  "marketing_qualified",
  "sales_qualified",
  "opportunity",
  "customer",
  "evangelist",
  "other",
];

export interface ContactInput {
  email?: string | null;
  phone?: string | null;
  external_id?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  company_name?: string | null;
  job_title?: string | null;
  country?: string | null;
  region?: string | null;
  city?: string | null;
  locale?: string | null;
  time_zone?: string | null;
  audience_type?: "b2b" | "b2c" | null;
  lifecycle_stage?: LifecycleStage;
  attributes?: Record<string, unknown>;
}

export interface ContactFilters {
  q?: string;
  tag_id?: string;
  list_id?: string;
  /** Members of a segment as of its last refresh. */
  segment_id?: string;
  lifecycle_stage?: LifecycleStage;
  source?: ContactSource;
  created_from?: Date;
  created_to?: Date;
}

const COLUMNS = [
  "id",
  "primary_email",
  "primary_phone",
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
  "source_ref",
  "acquired_at",
  "attributes",
  "last_activity_at",
  "version",
  "created_at",
  "updated_at",
] as const;

type ContactRow = Pick<Selectable<ContactsTable>, (typeof COLUMNS)[number]>;
/** A contact's id and addresses, as consent recording needs them. */
export interface ContactAddressesRow {
  id: string;
  primary_email: string | null;
  primary_phone: string | null;
}

/** Text columns copied as given (after trimming); empty strings clear the value. */
const TEXT_FIELDS = ["first_name", "last_name", "company_name", "job_title", "region", "city"] as const;
const IDENTIFIER_FIELDS: {
  field: "email" | "phone" | "external_id";
  type: IdentifierType;
  column: keyof ContactsTable;
}[] = [
  { field: "email", type: "email", column: "primary_email" },
  { field: "phone", type: "phone", column: "primary_phone" },
  { field: "external_id", type: "external_id", column: "external_id" },
];

/** Counting stops here; beyond it the list shows "10,000+" (exact totals are a segment feature). */
const COUNT_CAP = 10_000;
const MAX_BULK = 1000;

function escapeLike(v: string): string {
  return v.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * Contacts (audience module): the organization-wide audience shared by every brand. Every contact is
 * recognisable by at least one identifier (email, phone, external id), and an identifier belongs to
 * one contact only, so the API, imports and forms never create duplicates.
 */
export class ContactService {
  constructor(
    private readonly db: Db,
    private readonly consent: ConsentPort,
  ) {}

  // ------------------------------------------------------------------ reads

  async list(ctx: TenantContext, q: ContactFilters & { limit: number; cursor?: string }) {
    requirePermission(ctx, "contacts.read");
    const cursor = decodeCursor(q.cursor);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      if (q.list_id) await this.assertListVisible(tx, ctx, q.list_id);
      if (q.segment_id) await this.assertSegmentVisible(tx, ctx, q.segment_id);
      const base = this.filtered(tx, q);
      let page = base.select(COLUMNS.map((c) => `contacts.${c}` as const));
      if (cursor)
        page = page.where((eb) =>
          eb.or([
            eb("contacts.created_at", "<", new Date(cursor.t)),
            eb.and([eb("contacts.created_at", "=", new Date(cursor.t)), eb("contacts.id", "<", cursor.id)]),
          ]),
        );
      const rows = (await page
        .orderBy("contacts.created_at", "desc")
        .orderBy("contacts.id", "desc")
        .limit(q.limit + 1)
        .execute()) as ContactRow[];
      const items = rows.slice(0, q.limit);
      const last = items[items.length - 1];
      const { n } = await tx
        .selectFrom(
          base
            .select(sql`1`.as("x"))
            .limit(COUNT_CAP + 1)
            .as("capped"),
        )
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .executeTakeFirstOrThrow();
      const summaries = await this.consent.summaries(tx, ctx.orgId, items);
      return {
        items: items.map((c) => this.present(c, summaries.get(c.id))),
        next_cursor:
          rows.length > q.limit && last
            ? encodeCursor({ t: last.created_at.toISOString(), id: last.id })
            : null,
        total: Math.min(Number(n), COUNT_CAP),
        total_capped: Number(n) > COUNT_CAP,
      };
    });
  }

  async get(ctx: TenantContext, id: string) {
    requirePermission(ctx, "contacts.read");
    return withTenant(this.db, ctx.orgId, (tx) => this.detail(tx, ctx, id));
  }

  // ------------------------------------------------------------------ writes

  async create(ctx: TenantContext, input: ContactInput) {
    requirePermission(ctx, "contacts.write");
    const id = await this.guard(() =>
      withTenant(this.db, ctx.orgId, (tx) =>
        this.createInTx(tx, ctx, input, { source: ctx.actor.type === "api_key" ? "api" : "manual" }),
      ),
    );
    return this.get(ctx, id);
  }

  /**
   * Creates or updates the contact that an identifier points to (email first, then phone, then
   * external id). Fields that are not given are left as they are.
   */
  async upsert(ctx: TenantContext, input: ContactInput) {
    requirePermission(ctx, "contacts.write");
    const result = await this.guard(() =>
      withTenant(this.db, ctx.orgId, (tx) =>
        this.upsertInTx(tx, ctx, input, { source: ctx.actor.type === "api_key" ? "api" : "manual" }),
      ),
    );
    return { created: result.created, contact: await this.get(ctx, result.id) };
  }

  async update(ctx: TenantContext, id: string, input: ContactInput & { version?: number }) {
    requirePermission(ctx, "contacts.write");
    await this.guard(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const current = await this.row(tx, id);
        if (input.version !== undefined && input.version !== current.version)
          throw conflict("Someone else changed this contact. Reload it and try again.", [
            { field: "version", code: "stale", message: `Current version is ${current.version}` },
          ]);
        await this.updateInTx(tx, ctx, current, input);
      }),
    );
    return this.get(ctx, id);
  }

  /**
   * Erases a contact: the row, identifiers, tags, list memberships and current subscriptions are
   * deleted. The consent ledger and suppressions keep their hashed proof without the contact link.
   */
  async erase(
    ctx: TenantContext,
    id: string,
    reason: "user_request" | "data_subject_request" = "user_request",
  ) {
    requirePermission(ctx, "contacts.delete");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const deleted = await tx.deleteFrom("contacts").where("id", "=", id).returning("id").executeTakeFirst();
      if (!deleted) throw notFound("Contact");
      await audit(tx, ctx, {
        action: "contact.deleted",
        subjectType: "contact",
        subjectId: id,
        changes: { reason },
      });
      await enqueueEvent(tx, ctx, {
        type: "contact.deleted",
        subjectType: "contact",
        subjectId: id,
        data: { contact_id: id, reason },
      });
    });
  }

  /** Adds and removes tags (by id or, to create on the fly, by name). */
  async changeTags(
    ctx: TenantContext,
    id: string,
    change: { add?: string[]; add_names?: string[]; remove?: string[] },
  ) {
    requirePermission(ctx, "contacts.write");
    if (change.add_names?.length) requirePermission(ctx, "tags.write");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      await this.row(tx, id);
      const add = [...(change.add ?? []), ...(await this.tagIdsForNames(tx, ctx, change.add_names ?? []))];
      await this.addTagsInTx(tx, ctx, [id], add, "manual");
      await this.removeTagsInTx(tx, ctx, [id], change.remove ?? []);
    });
    return this.get(ctx, id);
  }

  async changeLists(ctx: TenantContext, id: string, change: { add?: string[]; remove?: string[] }) {
    requirePermission(ctx, "contacts.write");
    requirePermission(ctx, "lists.write");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      await this.row(tx, id);
      await this.addToListsInTx(tx, ctx, [id], change.add ?? [], "manual");
      await this.removeFromListsInTx(tx, ctx, [id], change.remove ?? []);
    });
    return this.get(ctx, id);
  }

  /** The same tag and list changes for up to 1,000 selected contacts. */
  async bulk(
    ctx: TenantContext,
    input: {
      contact_ids: string[];
      add_tag_ids?: string[];
      remove_tag_ids?: string[];
      add_list_ids?: string[];
      remove_list_ids?: string[];
    },
  ) {
    requirePermission(ctx, "contacts.write");
    if (input.add_list_ids?.length || input.remove_list_ids?.length) requirePermission(ctx, "lists.write");
    const ids = [...new Set(input.contact_ids)];
    if (ids.length > MAX_BULK) throw validation(`Select at most ${MAX_BULK} contacts`);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const found = ids.length
        ? (await tx.selectFrom("contacts").select("id").where("id", "in", ids).execute()).map((r) => r.id)
        : [];
      if (found.length !== ids.length) throw notFound("Contact");
      return {
        contacts: found.length,
        tags_added: await this.addTagsInTx(tx, ctx, found, input.add_tag_ids ?? [], "manual"),
        tags_removed: await this.removeTagsInTx(tx, ctx, found, input.remove_tag_ids ?? []),
        list_memberships_added: await this.addToListsInTx(tx, ctx, found, input.add_list_ids ?? [], "manual"),
        list_memberships_removed: await this.removeFromListsInTx(tx, ctx, found, input.remove_list_ids ?? []),
      };
    });
  }

  // ------------------------------------------------------------------ module API (imports, forms)

  async createInTx(
    tx: Tx,
    ctx: TenantContext,
    input: ContactInput,
    origin: { source: ContactSource; source_ref?: string | null },
  ): Promise<string> {
    const errors: ErrorDetail[] = [];
    const values = await this.normalise(tx, input, {}, errors);
    if (!IDENTIFIER_FIELDS.some((f) => values[f.column]))
      errors.push({
        field: "email",
        code: "required",
        message: "Give an email address, phone number or external id",
      });
    if (errors.length) throw validation("Check the highlighted fields", errors);
    const id = newId();
    await this.assertIdentifiersFree(tx, id, values);
    await tx
      .insertInto("contacts")
      .values({
        id,
        organization_id: ctx.orgId,
        ...values,
        attributes: JSON.stringify(values.attributes ?? {}),
        source: origin.source,
        source_ref: origin.source_ref ?? null,
        created_by: ctx.actor.id,
      } as never)
      .execute();
    await this.syncIdentifiers(tx, ctx, id, values);
    await audit(tx, ctx, {
      action: "contact.created",
      subjectType: "contact",
      subjectId: id,
      changes: { source: origin.source },
    });
    await enqueueEvent(tx, ctx, {
      type: "contact.created",
      subjectType: "contact",
      subjectId: id,
      data: {
        contact_id: id,
        source: origin.source,
        audience_type: (values.audience_type as "b2b" | "b2c" | null | undefined) ?? null,
        lifecycle_stage: (values.lifecycle_stage as string | undefined) ?? "subscriber",
        email_present: Boolean(values.primary_email),
        phone_present: Boolean(values.primary_phone),
        country: (values.country as string | null | undefined) ?? null,
      },
    });
    return id;
  }

  /**
   * Imports: creates many new contacts in a few statements. Inputs that are invalid, that share an
   * identifier with an existing contact or with an earlier input, are not created; their indexes come
   * back in `rest`, for the caller to handle one by one (with the usual errors and matching).
   */
  async createManyInTx(
    tx: Tx,
    ctx: TenantContext,
    inputs: ContactInput[],
    origin: { source: ContactSource; source_ref?: string | null },
  ): Promise<{ created: Map<number, ContactAddressesRow>; rest: number[] }> {
    const defs = await this.fieldDefs(tx);
    const rest: number[] = [];
    const candidates: { i: number; values: Partial<Record<keyof ContactsTable, unknown>> }[] = [];
    const seen = new Set<string>();
    for (const [i, input] of inputs.entries()) {
      const errors: ErrorDetail[] = [];
      const values = await this.normalise(tx, input, {}, errors, defs);
      const keys = IDENTIFIER_FIELDS.filter((f) => typeof values[f.column] === "string").map(
        (f) => `${f.type}:${values[f.column] as string}`,
      );
      if (errors.length || !keys.length || keys.some((k) => seen.has(k))) {
        rest.push(i);
        continue;
      }
      keys.forEach((k) => seen.add(k));
      candidates.push({ i, values });
    }
    // Identifiers that already belong to a contact: those inputs update rather than create.
    const taken = new Set<string>();
    for (const f of IDENTIFIER_FIELDS) {
      const vals = candidates
        .map((c) => c.values[f.column])
        .filter((v): v is string => typeof v === "string");
      for (let j = 0; j < vals.length; j += 1000) {
        const rows = await tx
          .selectFrom("contact_identifiers")
          .select("value_normalised")
          .where("type", "=", f.type)
          .where("value_normalised", "in", vals.slice(j, j + 1000))
          .execute();
        for (const r of rows) taken.add(`${f.type}:${r.value_normalised}`);
      }
    }
    const fresh = candidates.filter((c) => {
      const clash = IDENTIFIER_FIELDS.some(
        (f) =>
          typeof c.values[f.column] === "string" && taken.has(`${f.type}:${c.values[f.column] as string}`),
      );
      if (clash) rest.push(c.i);
      return !clash;
    });
    const created = new Map<number, ContactAddressesRow>();
    if (!fresh.length) return { created, rest };

    const rows = fresh.map((c) => ({ ...c, id: newId() }));
    for (let j = 0; j < rows.length; j += 1000) {
      const chunk = rows.slice(j, j + 1000);
      // Every row lists the same columns, so missing values are explicit nulls or column defaults.
      const columns = [...new Set(chunk.flatMap((r) => Object.keys(r.values)))].filter(
        (k) => k !== "attributes",
      );
      await tx
        .insertInto("contacts")
        .values(
          chunk.map((r) => ({
            id: r.id,
            organization_id: ctx.orgId,
            ...Object.fromEntries(columns.map((k) => [k, r.values[k as keyof ContactsTable] ?? null])),
            ...(r.values.lifecycle_stage === undefined &&
              columns.includes("lifecycle_stage") && {
                lifecycle_stage: "subscriber",
              }),
            attributes: JSON.stringify(r.values.attributes ?? {}),
            source: origin.source,
            source_ref: origin.source_ref ?? null,
            created_by: ctx.actor.id,
          })) as never,
        )
        .execute();
      const identifiers = chunk.flatMap((r) =>
        IDENTIFIER_FIELDS.filter((f) => typeof r.values[f.column] === "string").map((f) => ({
          id: newId(),
          organization_id: ctx.orgId,
          contact_id: r.id,
          type: f.type,
          value_normalised: r.values[f.column] as string,
          is_primary: true,
        })),
      );
      if (identifiers.length) await tx.insertInto("contact_identifiers").values(identifiers).execute();
    }
    await auditMany(
      tx,
      ctx,
      rows.map((r) => ({
        action: "contact.created",
        subjectType: "contact",
        subjectId: r.id,
        changes: { source: origin.source },
      })),
    );
    await enqueueEvents(
      tx,
      ctx,
      "contact.created",
      "contact",
      rows.map((r) => ({
        subjectId: r.id,
        data: {
          contact_id: r.id,
          source: origin.source,
          audience_type: (r.values.audience_type as "b2b" | "b2c" | null | undefined) ?? null,
          lifecycle_stage: (r.values.lifecycle_stage as string | undefined) ?? "subscriber",
          email_present: Boolean(r.values.primary_email),
          phone_present: Boolean(r.values.primary_phone),
          country: (r.values.country as string | null | undefined) ?? null,
        },
      })),
    );
    for (const r of rows)
      created.set(r.i, {
        id: r.id,
        primary_email: (r.values.primary_email as string | undefined) ?? null,
        primary_phone: (r.values.primary_phone as string | undefined) ?? null,
      });
    return { created, rest };
  }

  async upsertInTx(
    tx: Tx,
    ctx: TenantContext,
    input: ContactInput,
    origin: { source: ContactSource; source_ref?: string | null },
  ): Promise<{ id: string; created: boolean }> {
    const match = await this.match(tx, input);
    if (!match) return { id: await this.createInTx(tx, ctx, input, origin), created: true };
    const current = await this.row(tx, match);
    // Only given fields change; null in the input does clear a value on purpose.
    await this.updateInTx(tx, ctx, current, input);
    return { id: match, created: false };
  }

  /**
   * Public forms: anyone can type anyone's email address, so a submission that matches an existing
   * contact only fills in values the contact lacks. Nothing on file is overwritten, and an identifier
   * that already belongs to another contact is skipped rather than moved.
   */
  async fillMissingInTx(
    tx: Tx,
    ctx: TenantContext,
    input: ContactInput,
    origin: { source: ContactSource; source_ref?: string | null },
  ): Promise<{ id: string; created: boolean }> {
    const match = await this.match(tx, input);
    if (!match) return { id: await this.createInTx(tx, ctx, input, origin), created: true };
    const current = await this.row(tx, match);
    const row = current as unknown as Record<string, unknown>;
    const blank = (v: unknown) => v === null || v === undefined || v === "";
    const patch: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
      if (key === "attributes" || blank(value)) continue;
      const id = IDENTIFIER_FIELDS.find((f) => f.field === key);
      if (!blank(row[id ? id.column : key])) continue;
      if (id && (await this.match(tx, { [key]: value as string }))) continue;
      patch[key] = value;
    }
    const attrs = (current.attributes ?? {}) as Record<string, unknown>;
    const newAttrs = Object.fromEntries(
      Object.entries(input.attributes ?? {}).filter(([k, v]) => !blank(v) && blank(attrs[k])),
    );
    if (Object.keys(newAttrs).length) patch.attributes = newAttrs;
    if (Object.keys(patch).length) await this.updateInTx(tx, ctx, current, patch as ContactInput);
    return { id: match, created: false };
  }

  /** The contact proved they read this address (double opt-in): marks the primary email verified. */
  async markPrimaryEmailVerifiedInTx(tx: Tx, contactId: string, at: Date) {
    await tx
      .updateTable("contact_identifiers")
      .set({ verified_at: at })
      .where("contact_id", "=", contactId)
      .where("type", "=", "email")
      .where("is_primary", "=", true)
      .where("verified_at", "is", null)
      .execute();
  }

  /** Moves last_activity_at forward (tracked events). Not a profile change: the version stays. */
  async touchActivity(tx: Tx, at: Map<string, Date>) {
    for (const [id, when] of at)
      await tx
        .updateTable("contacts")
        .set({
          last_activity_at: sql`greatest(coalesce(last_activity_at, ${when}::timestamptz), ${when}::timestamptz)`,
        })
        .where("id", "=", id)
        .execute();
  }

  /** Whether a contact exists in the current organization. */
  async exists(tx: Tx, id: string): Promise<boolean> {
    return Boolean(await tx.selectFrom("contacts").select("id").where("id", "=", id).executeTakeFirst());
  }

  /** Contact id that one of the input's identifiers already belongs to. */
  async match(tx: Tx, input: Pick<ContactInput, "email" | "phone" | "external_id">): Promise<string | null> {
    for (const f of IDENTIFIER_FIELDS) {
      const raw = input[f.field];
      if (!raw) continue;
      const value = requireIdentifier(f.type, raw, f.field);
      const hit = await tx
        .selectFrom("contact_identifiers")
        .select("contact_id")
        .where("type", "=", f.type)
        .where("value_normalised", "=", value)
        .executeTakeFirst();
      if (hit) return hit.contact_id;
    }
    return null;
  }

  /** Changes fields of one contact in the caller's transaction (journey steps), by the same rules as update. */
  async updateInTxById(tx: Tx, ctx: TenantContext, id: string, input: ContactInput) {
    await this.updateInTx(tx, ctx, await this.row(tx, id), input);
  }

  async addTagsInTx(
    tx: Tx,
    ctx: TenantContext,
    contactIds: string[],
    tagIds: string[],
    source: MembershipSource,
  ) {
    const tags = [...new Set(tagIds)];
    if (!tags.length || !contactIds.length) return 0;
    const found = await tx.selectFrom("tags").select("id").where("id", "in", tags).execute();
    if (found.length !== tags.length) throw notFound("Tag");
    const res = await tx
      .insertInto("contact_tags")
      .values(
        contactIds.flatMap((contact_id) =>
          tags.map((tag_id) => ({ organization_id: ctx.orgId, contact_id, tag_id, source })),
        ),
      )
      .onConflict((oc) => oc.doNothing())
      .returning(["contact_id", "tag_id"])
      .execute();
    const added = res.length;
    await enqueueEvents(
      tx,
      ctx,
      "contact.tag_added",
      "contact",
      res.map((t) => ({ subjectId: t.contact_id, data: { contact_id: t.contact_id, tag_id: t.tag_id } })),
    );
    if (added)
      await audit(tx, ctx, {
        action: "contact.tags_added",
        subjectType: "contact",
        subjectId: contactIds.length === 1 ? contactIds[0]! : null,
        changes: { tag_ids: tags, contacts: contactIds.length },
      });
    return added;
  }

  async addToListsInTx(
    tx: Tx,
    ctx: TenantContext,
    contactIds: string[],
    listIds: string[],
    source: MembershipSource,
  ) {
    const lists = [...new Set(listIds)];
    if (!lists.length || !contactIds.length) return 0;
    for (const l of lists) await this.assertListWritable(tx, ctx, l);
    const inserted = await tx
      .insertInto("list_memberships")
      .values(
        contactIds.flatMap((contact_id) =>
          lists.map((list_id) => ({ organization_id: ctx.orgId, list_id, contact_id, source })),
        ),
      )
      .onConflict((oc) => oc.doNothing())
      .returning(["list_id", "contact_id"])
      .execute();
    await enqueueEvents(
      tx,
      ctx,
      "list.member_added",
      "list",
      inserted.map((m) => ({ subjectId: m.list_id, data: { list_id: m.list_id, contact_id: m.contact_id } })),
    );
    if (inserted.length)
      await audit(tx, ctx, {
        action: "list.members_added",
        subjectType: "list",
        subjectId: lists.length === 1 ? lists[0]! : null,
        changes: { list_ids: lists, contacts: inserted.length },
      });
    return inserted.length;
  }

  // ------------------------------------------------------------------ internals

  async removeTagsInTx(tx: Tx, ctx: TenantContext, contactIds: string[], tagIds: string[]) {
    if (!tagIds.length || !contactIds.length) return 0;
    const res = await tx
      .deleteFrom("contact_tags")
      .where("contact_id", "in", contactIds)
      .where("tag_id", "in", tagIds)
      .executeTakeFirst();
    const removed = Number(res.numDeletedRows);
    if (removed)
      await audit(tx, ctx, {
        action: "contact.tags_removed",
        subjectType: "contact",
        subjectId: contactIds.length === 1 ? contactIds[0]! : null,
        changes: { tag_ids: tagIds, contacts: contactIds.length },
      });
    return removed;
  }

  async removeFromListsInTx(tx: Tx, ctx: TenantContext, contactIds: string[], listIds: string[]) {
    const lists = [...new Set(listIds)];
    if (!lists.length || !contactIds.length) return 0;
    for (const l of lists) await this.assertListVisible(tx, ctx, l);
    const removed = await tx
      .deleteFrom("list_memberships")
      .where("contact_id", "in", contactIds)
      .where("list_id", "in", lists)
      .returning(["list_id", "contact_id"])
      .execute();
    for (const m of removed)
      await enqueueEvent(tx, ctx, {
        type: "list.member_removed",
        subjectType: "list",
        subjectId: m.list_id,
        data: { list_id: m.list_id, contact_id: m.contact_id },
      });
    if (removed.length)
      await audit(tx, ctx, {
        action: "list.members_removed",
        subjectType: "list",
        subjectId: lists.length === 1 ? lists[0]! : null,
        changes: { list_ids: lists, contacts: removed.length },
      });
    return removed.length;
  }

  async tagIdsForNames(tx: Tx, ctx: TenantContext, names: string[]): Promise<string[]> {
    const ids: string[] = [];
    for (const raw of new Set(names.map((n) => n.trim()).filter(Boolean))) {
      if (raw.length > 80) throw validation("Tag names have at most 80 characters");
      const existing = await tx
        .selectFrom("tags")
        .select("id")
        .where(sql<string>`lower(name)`, "=", raw.toLowerCase())
        .executeTakeFirst();
      if (existing) {
        ids.push(existing.id);
        continue;
      }
      const id = newId();
      await tx
        .insertInto("tags")
        .values({ id, organization_id: ctx.orgId, name: raw, color: null })
        .execute();
      await audit(tx, ctx, {
        action: "tag.created",
        subjectType: "tag",
        subjectId: id,
        changes: { name: raw },
      });
      ids.push(id);
    }
    return ids;
  }

  private async updateInTx(tx: Tx, ctx: TenantContext, current: ContactRow, input: ContactInput) {
    const errors: ErrorDetail[] = [];
    const values = await this.normalise(tx, input, current.attributes as Record<string, unknown>, errors);
    if (errors.length) throw validation("Check the highlighted fields", errors);
    const changed = Object.keys(values).filter((k) => {
      const before = (current as Record<string, unknown>)[k];
      const after = (values as Record<string, unknown>)[k];
      return JSON.stringify(before ?? null) !== JSON.stringify(after ?? null);
    });
    if (!changed.length) return;
    const next = { ...current, ...values };
    if (!IDENTIFIER_FIELDS.some((f) => next[f.column as keyof typeof next]))
      throw validation("A contact needs an email address, phone number or external id", [
        { field: "email", code: "required", message: "Keep at least one identifier" },
      ]);
    await this.assertIdentifiersFree(tx, current.id, values);
    await tx
      .updateTable("contacts")
      .set({
        ...values,
        ...(values.attributes !== undefined && { attributes: JSON.stringify(values.attributes) }),
        version: sql`version + 1`,
      } as never)
      .where("id", "=", current.id)
      .execute();
    await this.syncIdentifiers(tx, ctx, current.id, values);
    const fields = changed.map((k) =>
      k === "primary_email" ? "email" : k === "primary_phone" ? "phone" : k,
    );
    // Attribute changes are reported per custom field key.
    const attrIdx = fields.indexOf("attributes");
    if (attrIdx >= 0) {
      const before = (current.attributes ?? {}) as Record<string, unknown>;
      const after = (values.attributes ?? {}) as Record<string, unknown>;
      const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
        (k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]),
      );
      fields.splice(attrIdx, 1, ...keys.map((k) => `attributes.${k}`));
    }
    await audit(tx, ctx, {
      action: "contact.updated",
      subjectType: "contact",
      subjectId: current.id,
      changes: { fields },
    });
    await enqueueEvent(tx, ctx, {
      type: "contact.updated",
      subjectType: "contact",
      subjectId: current.id,
      data: { contact_id: current.id, changed_fields: fields },
    });
    if (values.lifecycle_stage && values.lifecycle_stage !== current.lifecycle_stage)
      await enqueueEvent(tx, ctx, {
        type: "contact.lifecycle_stage_changed",
        subjectType: "contact",
        subjectId: current.id,
        data: { contact_id: current.id, from: current.lifecycle_stage, to: values.lifecycle_stage as string },
      });
  }

  /** Validates and converts input to column values; only keys present in the input are returned. */
  private async normalise(
    tx: Tx,
    input: ContactInput,
    currentAttributes: Record<string, unknown>,
    errors: ErrorDetail[],
    preloadedDefs?: FieldDef[],
  ): Promise<Partial<Record<keyof ContactsTable, unknown>>> {
    const out: Partial<Record<keyof ContactsTable, unknown>> = {};
    const tryField = (field: string, fn: () => void) => {
      try {
        fn();
      } catch (err) {
        const details = (err as { details?: ErrorDetail[] }).details;
        if (details?.length) errors.push(...details);
        else errors.push({ field, code: "invalid", message: (err as Error).message });
      }
    };
    for (const f of IDENTIFIER_FIELDS) {
      const raw = input[f.field];
      if (raw === undefined) continue;
      if (raw === null || raw.trim() === "") out[f.column] = null;
      else tryField(f.field, () => (out[f.column] = requireIdentifier(f.type, raw, f.field)));
    }
    for (const k of TEXT_FIELDS) {
      const raw = input[k];
      if (raw === undefined) continue;
      out[k] = raw === null || raw.trim() === "" ? null : raw.trim();
    }
    if (input.country !== undefined) {
      const c = input.country?.trim().toUpperCase() || null;
      if (c && !isCountry(c))
        errors.push({
          field: "country",
          code: "invalid",
          message: "Use an ISO 3166-1 country code, for example IN",
        });
      out.country = c;
    }
    if (input.locale !== undefined) {
      const l = input.locale?.trim() || null;
      if (l && !isLocale(l))
        errors.push({ field: "locale", code: "invalid", message: "Use a language tag, for example en-IN" });
      out.locale = l ? (Intl.getCanonicalLocales(l)[0] ?? l) : l;
    }
    if (input.time_zone !== undefined) {
      const tz = input.time_zone?.trim() || null;
      if (tz && !isTimeZone(tz))
        errors.push({
          field: "time_zone",
          code: "invalid",
          message: "Use an IANA time zone, for example Asia/Kolkata",
        });
      out.time_zone = tz;
    }
    if (input.audience_type !== undefined) out.audience_type = input.audience_type;
    if (input.lifecycle_stage !== undefined) out.lifecycle_stage = input.lifecycle_stage;
    if (input.attributes !== undefined && Object.keys(input.attributes).length) {
      const defs = preloadedDefs ?? (await this.fieldDefs(tx));
      const { values, errors: attrErrors } = validateAttributes(defs, input.attributes);
      errors.push(...attrErrors);
      out.attributes = applyAttributes(currentAttributes, values);
    }
    return out;
  }

  private async fieldDefs(tx: Tx): Promise<FieldDef[]> {
    return (await tx
      .selectFrom("custom_field_definitions")
      .select(["key", "label", "data_type", "options", "archived_at"])
      .execute()) as FieldDef[];
  }

  /** Refuses identifiers that belong to another contact (the unique index is the final guard). */
  private async assertIdentifiersFree(
    tx: Tx,
    contactId: string,
    values: Partial<Record<keyof ContactsTable, unknown>>,
  ) {
    const taken: ErrorDetail[] = [];
    for (const f of IDENTIFIER_FIELDS) {
      const v = values[f.column];
      if (typeof v !== "string") continue;
      const owner = await tx
        .selectFrom("contact_identifiers")
        .select("contact_id")
        .where("type", "=", f.type)
        .where("value_normalised", "=", v)
        .executeTakeFirst();
      if (owner && owner.contact_id !== contactId)
        taken.push({
          field: f.field,
          code: "duplicate",
          message: `Already used by contact ${owner.contact_id}`,
        });
    }
    if (taken.length) throw conflict("Another contact already uses this identifier", taken);
  }

  private async syncIdentifiers(
    tx: Tx,
    ctx: TenantContext,
    contactId: string,
    values: Partial<Record<keyof ContactsTable, unknown>>,
  ) {
    for (const f of IDENTIFIER_FIELDS) {
      if (!(f.column in values)) continue;
      const v = values[f.column] as string | null;
      // The old primary goes; so does the new value if it was a secondary identifier (after a merge).
      await tx
        .deleteFrom("contact_identifiers")
        .where("contact_id", "=", contactId)
        .where("type", "=", f.type)
        .where((eb) =>
          v
            ? eb.or([eb("is_primary", "=", true), eb("value_normalised", "=", v)])
            : eb("is_primary", "=", true),
        )
        .execute();
      if (v)
        await tx
          .insertInto("contact_identifiers")
          .values({
            id: newId(),
            organization_id: ctx.orgId,
            contact_id: contactId,
            type: f.type,
            value_normalised: v,
            is_primary: true,
          })
          .execute();
    }
  }

  /** The contacts matching list filters (also used by exports). */
  filtered(tx: Tx, q: ContactFilters) {
    let query = tx.selectFrom("contacts");
    const email = q.q?.includes("@") ? normaliseEmail(q.q) : null;
    if (email) {
      // A whole address: an exact match on any of the contact's email addresses, through the
      // identifier index. A pattern search cannot use the trigram index under row-level security
      // (ILIKE is not leak-proof), so at a million contacts it scanned the table.
      query = query.where(({ exists, selectFrom }) =>
        exists(
          selectFrom("contact_identifiers as ci")
            .select(sql`1`.as("x"))
            .whereRef("ci.organization_id", "=", "contacts.organization_id")
            .whereRef("ci.contact_id", "=", "contacts.id")
            .where("ci.type", "=", "email")
            .where("ci.value_normalised", "=", email),
        ),
      );
    } else if (q.q?.trim()) {
      const term = `%${escapeLike(q.q.trim())}%`;
      query = query.where((eb: ExpressionBuilder<Database, "contacts">) =>
        q.q!.includes("@")
          ? eb(sql`contacts.primary_email::text`, "ilike", term)
          : eb.or([
              eb(sql`contacts.primary_email::text`, "ilike", term),
              eb(
                sql`coalesce(contacts.first_name, '') || ' ' || coalesce(contacts.last_name, '')`,
                "ilike",
                term,
              ),
              eb("contacts.company_name", "ilike", term),
              eb("contacts.primary_phone", "like", `%${escapeLike(q.q!.replace(/[\s().-]/g, ""))}%`),
              eb("contacts.external_id", "=", q.q!.trim()),
            ]),
      );
    }
    if (q.lifecycle_stage) query = query.where("contacts.lifecycle_stage", "=", q.lifecycle_stage);
    if (q.source) query = query.where("contacts.source", "=", q.source);
    if (q.created_from) query = query.where("contacts.created_at", ">=", q.created_from);
    if (q.created_to) query = query.where("contacts.created_at", "<", q.created_to);
    if (q.tag_id)
      query = query.where(({ exists, selectFrom }) =>
        exists(
          selectFrom("contact_tags")
            .select(sql`1`.as("x"))
            .whereRef("contact_tags.contact_id", "=", "contacts.id")
            .where("contact_tags.tag_id", "=", q.tag_id!),
        ),
      );
    if (q.list_id)
      query = query.where(({ exists, selectFrom }) =>
        exists(
          selectFrom("list_memberships")
            .select(sql`1`.as("x"))
            .whereRef("list_memberships.contact_id", "=", "contacts.id")
            .where("list_memberships.list_id", "=", q.list_id!),
        ),
      );
    if (q.segment_id)
      query = query.where(({ exists, selectFrom }) =>
        exists(
          selectFrom("segment_memberships")
            .select(sql`1`.as("x"))
            .whereRef("segment_memberships.contact_id", "=", "contacts.id")
            .where("segment_memberships.segment_id", "=", q.segment_id!),
        ),
      );
    return query;
  }

  private async row(tx: Tx, id: string): Promise<ContactRow> {
    const c = await tx.selectFrom("contacts").select(COLUMNS).where("id", "=", id).executeTakeFirst();
    if (!c) throw notFound("Contact");
    return c as ContactRow;
  }

  private async detail(tx: Tx, ctx: TenantContext, id: string) {
    const c = await this.row(tx, id);
    const tags = await tx
      .selectFrom("contact_tags")
      .innerJoin("tags", "tags.id", "contact_tags.tag_id")
      .select(["tags.id", "tags.name", "tags.color", "contact_tags.added_at", "contact_tags.source"])
      .where("contact_tags.contact_id", "=", id)
      .orderBy("tags.name")
      .execute();
    const lists = await tx
      .selectFrom("list_memberships")
      .innerJoin("lists", "lists.id", "list_memberships.list_id")
      .select([
        "lists.id",
        "lists.name",
        "lists.brand_id",
        "lists.archived_at",
        "list_memberships.added_at",
        "list_memberships.source",
      ])
      .where("list_memberships.contact_id", "=", id)
      .orderBy("lists.name")
      .execute();
    const summaries = await this.consent.summaries(tx, ctx.orgId, [c]);
    return {
      ...this.present(c, summaries.get(id)),
      tags,
      // Lists of brands the caller cannot access are left out, like the lists themselves.
      lists: lists.filter((l) => canAccessBrand(ctx, l.brand_id)),
    };
  }

  private present(c: ContactRow, marketing: unknown) {
    const { primary_email, primary_phone, ...rest } = c;
    const name = [c.first_name, c.last_name].filter(Boolean).join(" ") || null;
    return { ...rest, email: primary_email, phone: primary_phone, name, marketing: marketing ?? null };
  }

  /** A segment filter names a segment the caller may see (segments are owned by segmentation). */
  async assertSegmentVisible(tx: Tx, ctx: TenantContext, segmentId: string) {
    const segment = await tx
      .selectFrom("segments")
      .select("brand_id")
      .where("id", "=", segmentId)
      .executeTakeFirst();
    if (!segment) throw notFound("Segment");
    assertBrandAccess(ctx, segment.brand_id, "Segment");
  }

  private async assertListVisible(tx: Tx, ctx: TenantContext, listId: string) {
    const list = await tx
      .selectFrom("lists")
      .select(["brand_id", "archived_at"])
      .where("id", "=", listId)
      .executeTakeFirst();
    if (!list) throw notFound("List");
    assertBrandAccess(ctx, list.brand_id, "List");
    return list;
  }

  private async assertListWritable(tx: Tx, ctx: TenantContext, listId: string) {
    const list = await this.assertListVisible(tx, ctx, listId);
    if (list.archived_at)
      throw validation("This list is archived", [
        { field: "list_id", code: "archived", message: "Restore it first" },
      ]);
  }

  private async guard<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict("Another contact already uses this identifier", [
          { field: "email", code: "duplicate", message: "Try again: the address was just taken" },
        ]);
      throw err;
    }
  }
}
