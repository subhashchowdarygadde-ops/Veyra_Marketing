import { sql } from "kysely";
import { audit } from "../../../shared/audit.js";
import { scopeToBrands } from "../../../shared/brand-scope.js";
import { assertBrandAccess, requirePermission, type TenantContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db, type Tx } from "../../../shared/db.js";
import { conflict, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { decodeCursor, encodeCursor } from "../../../shared/pagination.js";
import type { ContactService } from "./contact-service.js";

export interface ListInput {
  name: string;
  description?: string | null;
  /** null = shared by every brand. */
  brand_id: string | null;
}

const COLUMNS = ["id", "brand_id", "name", "description", "archived_at", "created_at", "updated_at"] as const;
const MAX_LISTS = 500;

/**
 * Static lists (audience module). A list is shared by every brand or belongs to one brand; lists of
 * brands the caller cannot access do not exist for them (ADR-0012).
 */
export class ListService {
  constructor(
    private readonly db: Db,
    private readonly contacts: ContactService,
  ) {}

  async list(ctx: TenantContext, opts: { brand_id?: string; include_archived?: boolean } = {}) {
    requirePermission(ctx, "segments.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let q = scopeToBrands(
        tx
          .selectFrom("lists")
          .select(COLUMNS.map((c) => `lists.${c}` as const))
          .select((eb) =>
            eb
              .selectFrom("list_memberships")
              .select(eb.fn.countAll<string>().as("n"))
              .whereRef("list_memberships.list_id", "=", "lists.id")
              .as("member_count"),
          ),
        "lists",
        ctx.brands,
      );
      if (opts.brand_id)
        q = q.where((eb) =>
          eb.or([eb("lists.brand_id", "=", opts.brand_id!), eb("lists.brand_id", "is", null)]),
        );
      if (!opts.include_archived) q = q.where("lists.archived_at", "is", null);
      const rows = await q.orderBy(sql`lower(lists.name)`).execute();
      return rows.map((r) => ({ ...r, member_count: Number(r.member_count ?? 0) }));
    });
  }

  async get(ctx: TenantContext, id: string) {
    requirePermission(ctx, "segments.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const list = await this.find(tx, ctx, id);
      const { n } = await tx
        .selectFrom("list_memberships")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .where("list_id", "=", id)
        .executeTakeFirstOrThrow();
      return { ...list, member_count: Number(n) };
    });
  }

  async create(ctx: TenantContext, input: ListInput) {
    requirePermission(ctx, "lists.write");
    // A shared list is visible to every brand, so only people with all brands may create one.
    if (input.brand_id === null && !ctx.brands.all)
      throw validation("Choose one of your brands for this list", [
        { field: "brand_id", code: "required", message: "You can only create lists in your brands" },
      ]);
    assertBrandAccess(ctx, input.brand_id, "Brand");
    const id = newId();
    await this.unique(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        if (input.brand_id) await this.assertActiveBrand(tx, input.brand_id);
        const { n } = await tx
          .selectFrom("lists")
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .where("archived_at", "is", null)
          .executeTakeFirstOrThrow();
        if (Number(n) >= MAX_LISTS)
          throw validation(`An organization can have up to ${MAX_LISTS} active lists`);
        await tx
          .insertInto("lists")
          .values({
            id,
            organization_id: ctx.orgId,
            brand_id: input.brand_id,
            name: input.name.trim(),
            description: input.description ?? null,
            created_by: ctx.actor.id,
          })
          .execute();
        await audit(tx, ctx, {
          action: "list.created",
          subjectType: "list",
          subjectId: id,
          brandId: input.brand_id,
          changes: { name: input.name },
        });
      }),
    );
    return this.get(ctx, id);
  }

  async update(ctx: TenantContext, id: string, input: { name?: string; description?: string | null }) {
    requirePermission(ctx, "lists.write");
    await this.unique(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const list = await this.find(tx, ctx, id);
        await tx
          .updateTable("lists")
          .set({
            // Always touches updated_at, so an empty change is a valid no-op.
            updated_at: new Date(),
            ...(input.name !== undefined && { name: input.name.trim() }),
            ...(input.description !== undefined && { description: input.description }),
          })
          .where("id", "=", id)
          .execute();
        await audit(tx, ctx, {
          action: "list.updated",
          subjectType: "list",
          subjectId: id,
          brandId: list.brand_id,
          changes: input,
        });
      }),
    );
    return this.get(ctx, id);
  }

  /** Archived lists keep their members but cannot receive new ones. */
  async setArchived(ctx: TenantContext, id: string, archived: boolean) {
    requirePermission(ctx, "lists.write");
    await this.unique(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const list = await this.find(tx, ctx, id);
        if (!archived && list.brand_id) await this.assertActiveBrand(tx, list.brand_id);
        await tx
          .updateTable("lists")
          .set({ archived_at: archived ? new Date() : null })
          .where("id", "=", id)
          .execute();
        await audit(tx, ctx, {
          action: archived ? "list.archived" : "list.restored",
          subjectType: "list",
          subjectId: id,
          brandId: list.brand_id,
        });
      }),
    );
    return this.get(ctx, id);
  }

  async members(ctx: TenantContext, id: string, q: { limit: number; cursor?: string }) {
    requirePermission(ctx, "contacts.read");
    const cursor = decodeCursor(q.cursor);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await this.find(tx, ctx, id);
      let query = tx
        .selectFrom("list_memberships as m")
        .innerJoin("contacts as c", "c.id", "m.contact_id")
        .select([
          "c.id",
          "c.first_name",
          "c.last_name",
          "c.primary_email as email",
          "c.primary_phone as phone",
          "c.company_name",
          "m.added_at",
          "m.source",
        ])
        .where("m.list_id", "=", id);
      if (cursor)
        query = query.where((eb) =>
          eb.or([
            eb("m.added_at", "<", new Date(cursor.t)),
            eb.and([eb("m.added_at", "=", new Date(cursor.t)), eb("m.contact_id", "<", cursor.id)]),
          ]),
        );
      const rows = await query
        .orderBy("m.added_at", "desc")
        .orderBy("m.contact_id", "desc")
        .limit(q.limit + 1)
        .execute();
      const items = rows.slice(0, q.limit);
      const last = items[items.length - 1];
      return {
        items,
        next_cursor:
          rows.length > q.limit && last
            ? encodeCursor({ t: last.added_at.toISOString(), id: last.id })
            : null,
      };
    });
  }

  async changeMembers(ctx: TenantContext, id: string, change: { add?: string[]; remove?: string[] }) {
    requirePermission(ctx, "lists.write");
    await this.get(ctx, id); // 404 for lists of other brands or organizations, even with nothing to change
    const add = [...new Set(change.add ?? [])];
    const remove = [...new Set(change.remove ?? [])];
    const added = add.length
      ? (await this.contacts.bulk(ctx, { contact_ids: add, add_list_ids: [id] })).list_memberships_added
      : 0;
    const removed = remove.length
      ? (await this.contacts.bulk(ctx, { contact_ids: remove, remove_list_ids: [id] }))
          .list_memberships_removed
      : 0;
    return { added, removed };
  }

  private async find(tx: Tx, ctx: TenantContext, id: string) {
    const list = await tx.selectFrom("lists").select(COLUMNS).where("id", "=", id).executeTakeFirst();
    if (!list) throw notFound("List");
    assertBrandAccess(ctx, list.brand_id, "List");
    return list;
  }

  private async assertActiveBrand(tx: Tx, brandId: string) {
    const brand = await tx
      .selectFrom("brands")
      .select(["archived_at"])
      .where("id", "=", brandId)
      .executeTakeFirst();
    if (!brand) throw notFound("Brand");
    if (brand.archived_at)
      throw validation("The brand is archived", [
        { field: "brand_id", code: "archived", message: "Restore the brand first" },
      ]);
  }

  private async unique<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict("An active list with this name already exists", [
          { field: "name", code: "taken", message: "Choose another name" },
        ]);
      throw err;
    }
  }
}
