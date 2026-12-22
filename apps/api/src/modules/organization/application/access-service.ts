import { sql } from "kysely";
import type { BrandScope, TenantContext } from "../../../shared/context.js";
import { withTenant, withoutTenant, type Db } from "../../../shared/db.js";
import { AppError } from "../../../shared/errors.js";
import { systemRole } from "../domain/default-roles.js";

export interface Membership {
  organization_id: string;
  slug: string;
  display_name: string;
  member_id: string;
  role_id: string;
  status: string;
  /** active, or closed (waiting for deletion; only the closure notice is shown). */
  organization_status: string;
}

/**
 * Builds the tenant context of a signed-in member: permissions from their role and the brands they
 * may access (ADR-0012). Called for every authenticated request that works inside an organization.
 */
export class AccessService {
  constructor(private readonly db: Db) {}

  async memberships(userId: string): Promise<Membership[]> {
    return withoutTenant(this.db, async (tx) => {
      const { rows } = await sql<Membership>`SELECT * FROM app_user_memberships(${userId})`.execute(tx);
      return rows;
    });
  }

  async contextForMember(
    userId: string,
    orgId: string,
    request: { requestId: string; ip: string | null; userAgent: string | null },
  ): Promise<TenantContext> {
    return withTenant(this.db, orgId, async (tx) => {
      const member = await tx
        .selectFrom("organization_members")
        .select(["id", "role_id", "brand_access", "status"])
        .where("user_id", "=", userId)
        .executeTakeFirst();
      if (!member || member.status !== "active")
        throw new AppError("forbidden", "You are not an active member of this organization");
      const role = await tx
        .selectFrom("roles")
        .select("system_key")
        .where("id", "=", member.role_id)
        .executeTakeFirst();
      // System roles take their permissions from the code (see RoleService.list); custom roles from rows.
      const system = role?.system_key ? systemRole(role.system_key) : undefined;
      const perms = system
        ? system.permissions.map((permission) => ({ permission }))
        : await tx
            .selectFrom("role_permissions")
            .select("permission")
            .where("role_id", "=", member.role_id)
            .execute();
      // A closed organization (waiting for deletion) keeps its members signed in to see the closure
      // notice, but grants no permission: nothing can be read, changed, sent or exported.
      const org = await tx.selectFrom("organizations").select("status").executeTakeFirstOrThrow();
      const closed = org.status === "closed";
      let brands: BrandScope = { all: true };
      if (member.brand_access === "selected") {
        const rows = await tx
          .selectFrom("member_brands")
          .select("brand_id")
          .where("member_id", "=", member.id)
          .execute();
        brands = { all: false, brandIds: rows.map((r) => r.brand_id) };
      }
      return {
        orgId,
        actor: { type: "user", id: userId },
        userId,
        memberId: member.id,
        permissions: new Set(closed ? [] : perms.map((p) => p.permission)),
        brands,
        ...request,
      };
    });
  }
}
