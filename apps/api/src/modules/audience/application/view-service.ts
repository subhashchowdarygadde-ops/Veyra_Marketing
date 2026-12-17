import { requirePermission, type TenantContext } from "../../../shared/context.js";
import { withTenant, type Db } from "../../../shared/db.js";
import { AppError, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";

const COLUMNS = ["id", "owner_member_id", "name", "filters", "shared", "created_at", "updated_at"] as const;
const MAX_VIEWS_PER_MEMBER = 50;

/**
 * Saved contact views: a name for a set of contact list filters. Private to the member who saved it
 * unless shared with the organization; only the owner changes or deletes it.
 */
export class ViewService {
  constructor(private readonly db: Db) {}

  private member(ctx: TenantContext): string {
    if (!ctx.memberId) throw new AppError("forbidden", "Saved views belong to people, not API keys");
    return ctx.memberId;
  }

  async list(ctx: TenantContext) {
    requirePermission(ctx, "contacts.read");
    const me = ctx.memberId;
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const rows = await tx
        .selectFrom("contact_views")
        .select(COLUMNS)
        .where((eb) =>
          me ? eb.or([eb("owner_member_id", "=", me), eb("shared", "=", true)]) : eb("shared", "=", true),
        )
        .orderBy("name")
        .execute();
      return rows.map((v) => ({ ...v, mine: v.owner_member_id === me }));
    });
  }

  async create(
    ctx: TenantContext,
    input: { name: string; filters: Record<string, unknown>; shared?: boolean },
  ) {
    requirePermission(ctx, "contacts.read");
    const owner = this.member(ctx);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { n } = await tx
        .selectFrom("contact_views")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .where("owner_member_id", "=", owner)
        .executeTakeFirstOrThrow();
      if (Number(n) >= MAX_VIEWS_PER_MEMBER)
        throw validation(`You can save up to ${MAX_VIEWS_PER_MEMBER} views`);
      const id = newId();
      await tx
        .insertInto("contact_views")
        .values({
          id,
          organization_id: ctx.orgId,
          owner_member_id: owner,
          name: input.name.trim(),
          filters: JSON.stringify(input.filters),
          shared: input.shared ?? false,
        })
        .execute();
      return {
        ...(await tx
          .selectFrom("contact_views")
          .select(COLUMNS)
          .where("id", "=", id)
          .executeTakeFirstOrThrow()),
        mine: true,
      };
    });
  }

  async update(
    ctx: TenantContext,
    id: string,
    input: { name?: string; filters?: Record<string, unknown>; shared?: boolean },
  ) {
    const owner = this.member(ctx);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const view = await tx
        .updateTable("contact_views")
        .set({
          // Always touches updated_at, so an empty change is a valid no-op.
          updated_at: new Date(),
          ...(input.name !== undefined && { name: input.name.trim() }),
          ...(input.filters !== undefined && { filters: JSON.stringify(input.filters) }),
          ...(input.shared !== undefined && { shared: input.shared }),
        })
        .where("id", "=", id)
        .where("owner_member_id", "=", owner)
        .returning(COLUMNS)
        .executeTakeFirst();
      if (!view) throw notFound("Saved view");
      return { ...view, mine: true };
    });
  }

  async remove(ctx: TenantContext, id: string) {
    const owner = this.member(ctx);
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const res = await tx
        .deleteFrom("contact_views")
        .where("id", "=", id)
        .where("owner_member_id", "=", owner)
        .executeTakeFirst();
      if (!Number(res.numDeletedRows)) throw notFound("Saved view");
    });
  }
}
