import { sql } from "kysely";
import { audit } from "../../../shared/audit.js";
import { requirePermission, type TenantContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db } from "../../../shared/db.js";
import { conflict, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";

const MAX_TAGS = 1000;

/** Tags: organization-wide labels on contacts (no brand: the audience is shared by all brands). */
export class TagService {
  constructor(private readonly db: Db) {}

  async list(ctx: TenantContext) {
    requirePermission(ctx, "contacts.read");
    return withTenant(this.db, ctx.orgId, (tx) =>
      tx
        .selectFrom("tags")
        .select(["tags.id", "tags.name", "tags.color", "tags.created_at"])
        .select((eb) =>
          eb
            .selectFrom("contact_tags")
            .select(eb.fn.countAll<string>().as("n"))
            .whereRef("contact_tags.tag_id", "=", "tags.id")
            .as("contact_count"),
        )
        .orderBy(sql`lower(tags.name)`)
        .execute()
        .then((rows) => rows.map((r) => ({ ...r, contact_count: Number(r.contact_count ?? 0) }))),
    );
  }

  async create(ctx: TenantContext, input: { name: string; color?: string | null }) {
    requirePermission(ctx, "tags.write");
    const id = newId();
    await this.unique(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const { n } = await tx
          .selectFrom("tags")
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .executeTakeFirstOrThrow();
        if (Number(n) >= MAX_TAGS) throw validation(`An organization can have up to ${MAX_TAGS} tags`);
        await tx
          .insertInto("tags")
          .values({ id, organization_id: ctx.orgId, name: input.name.trim(), color: input.color ?? null })
          .execute();
        await audit(tx, ctx, {
          action: "tag.created",
          subjectType: "tag",
          subjectId: id,
          changes: { name: input.name },
        });
      }),
    );
    return this.get(ctx, id);
  }

  async get(ctx: TenantContext, id: string) {
    requirePermission(ctx, "contacts.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const tag = await tx
        .selectFrom("tags")
        .select(["id", "name", "color", "created_at"])
        .where("id", "=", id)
        .executeTakeFirst();
      if (!tag) throw notFound("Tag");
      return tag;
    });
  }

  async update(ctx: TenantContext, id: string, input: { name?: string; color?: string | null }) {
    requirePermission(ctx, "tags.write");
    await this.unique(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        if (input.name === undefined && input.color === undefined) {
          await tx
            .selectFrom("tags")
            .select("id")
            .where("id", "=", id)
            .executeTakeFirstOrThrow(() => notFound("Tag"));
          return;
        }
        const res = await tx
          .updateTable("tags")
          .set({
            ...(input.name !== undefined && { name: input.name.trim() }),
            ...(input.color !== undefined && { color: input.color }),
          })
          .where("id", "=", id)
          .executeTakeFirst();
        if (!Number(res.numUpdatedRows)) throw notFound("Tag");
        await audit(tx, ctx, { action: "tag.updated", subjectType: "tag", subjectId: id, changes: input });
      }),
    );
    return this.get(ctx, id);
  }

  /** Deleting a tag removes it from every contact. */
  async remove(ctx: TenantContext, id: string) {
    requirePermission(ctx, "tags.write");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const tag = await tx.deleteFrom("tags").where("id", "=", id).returning(["name"]).executeTakeFirst();
      if (!tag) throw notFound("Tag");
      await audit(tx, ctx, {
        action: "tag.deleted",
        subjectType: "tag",
        subjectId: id,
        changes: { name: tag.name },
      });
    });
  }

  private async unique<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict("A tag with this name already exists", [
          { field: "name", code: "taken", message: "Choose another name" },
        ]);
      throw err;
    }
  }
}
