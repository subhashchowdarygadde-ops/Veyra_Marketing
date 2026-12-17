import { systemRole } from "../domain/default-roles.js";
import { audit } from "../../../shared/audit.js";
import { requirePermission, type TenantContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db } from "../../../shared/db.js";
import { AppError, conflict, forbidden, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { isKnownPermission, PERMISSIONS } from "../domain/permission-catalogue.js";

export class RoleService {
  constructor(private readonly db: Db) {}

  catalogue() {
    return PERMISSIONS;
  }

  async list(ctx: TenantContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const roles = await tx
        .selectFrom("roles")
        .select(["id", "name", "description", "system_key"])
        .orderBy("system_key", (ob) => ob.nullsLast())
        .orderBy("name")
        .execute();
      const perms = await tx.selectFrom("role_permissions").select(["role_id", "permission"]).execute();
      const counts = await tx
        .selectFrom("organization_members")
        .select(["role_id", (eb) => eb.fn.countAll<string>().as("n")])
        .groupBy("role_id")
        .execute();
      return roles.map((r) => ({
        ...r,
        is_system: r.system_key !== null,
        // System roles follow the code (default-roles.ts), so permissions added in later releases reach
        // existing organizations without a data migration.
        permissions: (r.system_key && systemRole(r.system_key)
          ? [...systemRole(r.system_key)!.permissions]
          : perms.filter((p) => p.role_id === r.id).map((p) => p.permission)
        ).sort(),
        member_count: Number(counts.find((c) => c.role_id === r.id)?.n ?? 0),
      }));
    });
  }

  /** A custom role can only hold permissions the creator has (no privilege escalation). */
  private checkPermissions(ctx: TenantContext, permissions: string[]) {
    const unknown = permissions.filter((p) => !isKnownPermission(p));
    if (unknown.length)
      throw validation(
        "Unknown permissions",
        unknown.map((p) => ({ field: "permissions", code: "unknown", message: p })),
      );
    const beyond = permissions.filter((p) => !ctx.permissions.has(p));
    if (beyond.length) throw forbidden(`You cannot grant permissions you do not have: ${beyond.join(", ")}`);
    if (permissions.length === 0)
      throw validation("Choose at least one permission", [
        { field: "permissions", code: "required", message: "Required" },
      ]);
  }

  async create(
    ctx: TenantContext,
    input: { name: string; description?: string | null; permissions: string[] },
  ) {
    requirePermission(ctx, "org.roles.manage");
    const permissions = [...new Set(input.permissions)];
    this.checkPermissions(ctx, permissions);
    const id = newId();
    try {
      await withTenant(this.db, ctx.orgId, async (tx) => {
        await tx
          .insertInto("roles")
          .values({
            id,
            organization_id: ctx.orgId,
            name: input.name.trim(),
            description: input.description ?? null,
          })
          .execute();
        await tx
          .insertInto("role_permissions")
          .values(permissions.map((permission) => ({ organization_id: ctx.orgId, role_id: id, permission })))
          .execute();
        await audit(tx, ctx, {
          action: "role.created",
          subjectType: "role",
          subjectId: id,
          changes: { name: input.name, permissions },
        });
      });
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict("A role with this name already exists", [
          { field: "name", code: "taken", message: "Choose another name" },
        ]);
      throw err;
    }
    return (await this.list(ctx)).find((r) => r.id === id)!;
  }

  async update(
    ctx: TenantContext,
    id: string,
    input: { name?: string; description?: string | null; permissions?: string[] },
  ) {
    requirePermission(ctx, "org.roles.manage");
    const permissions = input.permissions ? [...new Set(input.permissions)] : undefined;
    if (permissions) this.checkPermissions(ctx, permissions);
    try {
      await withTenant(this.db, ctx.orgId, async (tx) => {
        const role = await tx
          .selectFrom("roles")
          .select(["system_key"])
          .where("id", "=", id)
          .forUpdate()
          .executeTakeFirst();
        if (!role) throw notFound("Role");
        if (role.system_key)
          throw new AppError(
            "invalid_state_transition",
            "Default roles cannot be changed. Create a custom role instead.",
          );
        const values = {
          ...(input.name !== undefined ? { name: input.name.trim() } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
        };
        if (Object.keys(values).length)
          await tx.updateTable("roles").set(values).where("id", "=", id).execute();
        if (permissions) {
          await tx.deleteFrom("role_permissions").where("role_id", "=", id).execute();
          await tx
            .insertInto("role_permissions")
            .values(
              permissions.map((permission) => ({ organization_id: ctx.orgId, role_id: id, permission })),
            )
            .execute();
        }
        await audit(tx, ctx, { action: "role.updated", subjectType: "role", subjectId: id, changes: input });
      });
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict("A role with this name already exists", [
          { field: "name", code: "taken", message: "Choose another name" },
        ]);
      throw err;
    }
    return (await this.list(ctx)).find((r) => r.id === id)!;
  }

  async remove(ctx: TenantContext, id: string) {
    requirePermission(ctx, "org.roles.manage");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const role = await tx
        .selectFrom("roles")
        .select(["system_key"])
        .where("id", "=", id)
        .forUpdate()
        .executeTakeFirst();
      if (!role) throw notFound("Role");
      if (role.system_key) throw new AppError("invalid_state_transition", "Default roles cannot be deleted");
      const used = await tx
        .selectFrom("organization_members")
        .select("id")
        .where("role_id", "=", id)
        .executeTakeFirst();
      const invited = await tx
        .selectFrom("invitations")
        .select("id")
        .where("role_id", "=", id)
        .where("accepted_at", "is", null)
        .where("revoked_at", "is", null)
        .executeTakeFirst();
      if (used || invited)
        throw new AppError("conflict", "Move members and open invitations to another role first");
      await tx.deleteFrom("invitations").where("role_id", "=", id).execute();
      await tx.deleteFrom("roles").where("id", "=", id).execute();
      await audit(tx, ctx, { action: "role.deleted", subjectType: "role", subjectId: id });
    });
  }
}
