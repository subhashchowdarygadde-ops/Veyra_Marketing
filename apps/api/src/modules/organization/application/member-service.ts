import { audit } from "../../../shared/audit.js";
import { requireAllBrands, requirePermission, type TenantContext } from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import type { BrandAccess } from "../../../shared/db-schema.js";
import { AppError, forbidden, notFound, validation } from "../../../shared/errors.js";
import { systemRole } from "../domain/default-roles.js";
import type { BrandService } from "./brand-service.js";

export interface BrandAccessInput {
  brand_access: BrandAccess;
  brand_ids?: string[];
}

/** Owners and Admins always see every brand; other roles may be limited to selected brands. */
export async function validateBrandAccess(tx: Tx, roleId: string, access: BrandAccessInput) {
  const role = await tx
    .selectFrom("roles")
    .select(["system_key"])
    .where("id", "=", roleId)
    .executeTakeFirst();
  if (!role)
    throw validation("Unknown role", [
      { field: "role_id", code: "unknown_role", message: "Choose a role of this organization" },
    ]);
  if (access.brand_access === "selected") {
    if (role.system_key && systemRole(role.system_key)?.allBrandsOnly)
      throw validation("Owners and Admins always have access to all brands", [
        { field: "brand_access", code: "all_brands_required", message: "Choose all brands for this role" },
      ]);
    if (!access.brand_ids?.length)
      throw validation("Choose at least one brand", [
        { field: "brand_ids", code: "required", message: "Choose at least one brand" },
      ]);
  }
  return role;
}

export class MemberService {
  constructor(
    private readonly db: Db,
    private readonly brands: BrandService,
  ) {}

  async list(ctx: TenantContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const rows = await tx
        .selectFrom("organization_members as m")
        .innerJoin("users as u", "u.id", "m.user_id")
        .innerJoin("roles as r", "r.id", "m.role_id")
        .select([
          "m.id",
          "m.user_id",
          "u.name",
          "u.email",
          "m.role_id",
          "r.name as role_name",
          "r.system_key as role_key",
          "m.brand_access",
          "m.status",
          "m.joined_at",
        ])
        .orderBy("u.name")
        .execute();
      const links = await tx.selectFrom("member_brands").select(["member_id", "brand_id"]).execute();
      return rows.map((m) => ({
        ...m,
        brand_ids:
          m.brand_access === "selected"
            ? links.filter((l) => l.member_id === m.id).map((l) => l.brand_id)
            : null,
      }));
    });
  }

  /**
   * The members among `memberIds` who may be told about a contact of the brand: active, with access
   * to the brand, and whose role grants `permission`. Used for journey notifications.
   */
  async recipientsInTx(
    tx: Tx,
    brandId: string,
    memberIds: string[],
    permission = "contacts.read",
  ): Promise<{ member_id: string; email: string; name: string }[]> {
    if (!memberIds.length) return [];
    const rows = await tx
      .selectFrom("organization_members as m")
      .innerJoin("users as u", "u.id", "m.user_id")
      .innerJoin("roles as r", "r.id", "m.role_id")
      .select(["m.id", "m.role_id", "m.brand_access", "u.email", "u.name", "r.system_key"])
      .where("m.id", "in", memberIds)
      .where("m.status", "=", "active")
      .execute();
    const out: { member_id: string; email: string; name: string }[] = [];
    for (const m of rows) {
      if (m.brand_access === "selected") {
        const link = await tx
          .selectFrom("member_brands")
          .select("brand_id")
          .where("member_id", "=", m.id)
          .where("brand_id", "=", brandId)
          .executeTakeFirst();
        if (!link) continue;
      }
      const system = m.system_key ? systemRole(m.system_key) : undefined;
      const allowed = system
        ? system.permissions.includes(permission)
        : Boolean(
            await tx
              .selectFrom("role_permissions")
              .select("permission")
              .where("role_id", "=", m.role_id)
              .where("permission", "=", permission)
              .executeTakeFirst(),
          );
      if (allowed) out.push({ member_id: m.id, email: m.email, name: m.name });
    }
    return out;
  }

  async update(
    ctx: TenantContext,
    memberId: string,
    input: { role_id?: string } & Partial<BrandAccessInput>,
  ) {
    requirePermission(ctx, "org.members.manage");
    requireAllBrands(ctx);
    if (memberId === ctx.memberId) throw forbidden("You cannot change your own role or brand access");
    if (input.brand_ids) await this.brands.assertBrandsExist(ctx, input.brand_ids);
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const member = await tx
        .selectFrom("organization_members as m")
        .innerJoin("roles as r", "r.id", "m.role_id")
        .select(["m.id", "m.role_id", "m.brand_access", "r.system_key"])
        .where("m.id", "=", memberId)
        .forUpdate()
        .executeTakeFirst();
      if (!member) throw notFound("Member");
      const roleId = input.role_id ?? member.role_id;
      const access: BrandAccessInput = {
        brand_access: input.brand_access ?? member.brand_access,
        brand_ids: input.brand_ids ?? [],
      };
      if (access.brand_access === "selected" && !input.brand_ids) {
        access.brand_ids = (
          await tx.selectFrom("member_brands").select("brand_id").where("member_id", "=", memberId).execute()
        ).map((r) => r.brand_id);
      }
      const newRole = await validateBrandAccess(tx, roleId, access);
      await this.assertOwnerRules(tx, ctx, member.system_key, newRole.system_key, member.id);
      await tx
        .updateTable("organization_members")
        .set({ role_id: roleId, brand_access: access.brand_access })
        .where("id", "=", memberId)
        .execute();
      await tx.deleteFrom("member_brands").where("member_id", "=", memberId).execute();
      if (access.brand_access === "selected")
        await tx
          .insertInto("member_brands")
          .values(
            access.brand_ids!.map((brand_id) => ({
              organization_id: ctx.orgId,
              member_id: memberId,
              brand_id,
            })),
          )
          .execute();
      await audit(tx, ctx, {
        action: "member.updated",
        subjectType: "member",
        subjectId: memberId,
        changes: { role_id: roleId, brand_access: access.brand_access, brand_ids: access.brand_ids },
      });
    });
    return (await this.list(ctx)).find((m) => m.id === memberId)!;
  }

  async setStatus(ctx: TenantContext, memberId: string, status: "active" | "disabled") {
    requirePermission(ctx, "org.members.manage");
    if (memberId === ctx.memberId) throw forbidden("You cannot disable yourself");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const member = await tx
        .selectFrom("organization_members as m")
        .innerJoin("roles as r", "r.id", "m.role_id")
        .select(["m.status", "r.system_key"])
        .where("m.id", "=", memberId)
        .forUpdate()
        .executeTakeFirst();
      if (!member) throw notFound("Member");
      if (member.system_key === "owner")
        await this.assertOwnerRules(tx, ctx, "owner", status === "disabled" ? null : "owner", memberId);
      await tx.updateTable("organization_members").set({ status }).where("id", "=", memberId).execute();
      await audit(tx, ctx, {
        action: status === "disabled" ? "member.disabled" : "member.enabled",
        subjectType: "member",
        subjectId: memberId,
      });
    });
  }

  /** Only owners grant or remove ownership, and an organization always keeps one active owner. */
  private async assertOwnerRules(
    tx: Tx,
    ctx: TenantContext,
    fromKey: string | null,
    toKey: string | null,
    memberId: string,
  ) {
    const touchesOwner = fromKey === "owner" || toKey === "owner";
    if (!touchesOwner || fromKey === toKey) return;
    const actor = await tx
      .selectFrom("organization_members as m")
      .innerJoin("roles as r", "r.id", "m.role_id")
      .select("r.system_key")
      .where("m.id", "=", ctx.memberId ?? "00000000-0000-0000-0000-000000000000")
      .executeTakeFirst();
    if (actor?.system_key !== "owner") throw forbidden("Only an owner can grant or remove ownership");
    if (fromKey === "owner") {
      const owners = await tx
        .selectFrom("organization_members as m")
        .innerJoin("roles as r", "r.id", "m.role_id")
        .select("m.id")
        .where("r.system_key", "=", "owner")
        .where("m.status", "=", "active")
        .where("m.id", "!=", memberId)
        .execute();
      if (owners.length === 0)
        throw new AppError("invalid_state_transition", "An organization must keep at least one active owner");
    }
  }
}
