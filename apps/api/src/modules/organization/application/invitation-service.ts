import { sql } from "kysely";
import { audit } from "../../../shared/audit.js";
import { requireAllBrands, requirePermission, type TenantContext } from "../../../shared/context.js";
import { withTenant, withoutTenant, isUniqueViolation, type Db } from "../../../shared/db.js";
import { AppError, conflict, notFound } from "../../../shared/errors.js";
import { hashToken, newId, newToken } from "../../../shared/ids.js";
import { enqueueSystemEmail } from "../../../shared/jobs.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import { HOUR, type Clock } from "../../../shared/clock.js";
import { systemRole } from "../domain/default-roles.js";
import type { BrandService } from "./brand-service.js";
import { validateBrandAccess, type BrandAccessInput } from "./member-service.js";
import type { PlanLimits } from "./ports.js";

export interface InvitationConfig {
  ttlHours: number;
  webPublicUrl: string;
}

export class InvitationService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly brands: BrandService,
    private readonly limits: PlanLimits,
    private readonly config: InvitationConfig,
  ) {}

  async list(ctx: TenantContext) {
    requirePermission(ctx, "org.members.manage");
    return withTenant(this.db, ctx.orgId, (tx) =>
      tx
        .selectFrom("invitations as i")
        .innerJoin("roles as r", "r.id", "i.role_id")
        .select([
          "i.id",
          "i.email",
          "i.role_id",
          "r.name as role_name",
          "i.brand_access",
          "i.expires_at",
          "i.created_at",
        ])
        .where("i.accepted_at", "is", null)
        .where("i.revoked_at", "is", null)
        .orderBy("i.created_at", "desc")
        .execute(),
    );
  }

  async create(ctx: TenantContext, input: { email: string; role_id: string } & BrandAccessInput) {
    requirePermission(ctx, "org.members.manage");
    requireAllBrands(ctx);
    if (input.brand_ids) await this.brands.assertBrandsExist(ctx, input.brand_ids);
    const email = input.email.trim().toLowerCase();
    const token = newToken();
    const id = newId();
    try {
      await withTenant(this.db, ctx.orgId, async (tx) => {
        const role = await validateBrandAccess(tx, input.role_id, input);
        if (role.system_key === "owner") {
          const actorRole = await tx
            .selectFrom("organization_members as m")
            .innerJoin("roles as r", "r.id", "m.role_id")
            .select("r.system_key")
            .where("m.id", "=", ctx.memberId ?? "00000000-0000-0000-0000-000000000000")
            .executeTakeFirst();
          if (actorRole?.system_key !== "owner")
            throw new AppError("forbidden", "Only an owner can invite another owner");
        }
        const already = await tx
          .selectFrom("organization_members as m")
          .innerJoin("users as u", "u.id", "m.user_id")
          .select("m.id")
          .where("u.email", "=", email)
          .executeTakeFirst();
        if (already)
          throw conflict("This person is already a member", [
            { field: "email", code: "member", message: "Already a member" },
          ]);
        const members = await tx
          .selectFrom("organization_members")
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .where("status", "=", "active")
          .executeTakeFirstOrThrow();
        const pending = await tx
          .selectFrom("invitations")
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .where("accepted_at", "is", null)
          .where("revoked_at", "is", null)
          .executeTakeFirstOrThrow();
        await this.limits.assertWithinLimit(tx, ctx.orgId, "members", Number(members.n) + Number(pending.n));
        await tx
          .insertInto("invitations")
          .values({
            id,
            organization_id: ctx.orgId,
            email,
            role_id: input.role_id,
            brand_access: input.brand_access,
            token_hash: hashToken(token),
            invited_by: ctx.userId,
            expires_at: new Date(this.clock.now().getTime() + this.config.ttlHours * HOUR),
          })
          .execute();
        if (input.brand_access === "selected")
          await tx
            .insertInto("invitation_brands")
            .values(
              input.brand_ids!.map((brand_id) => ({
                organization_id: ctx.orgId,
                invitation_id: id,
                brand_id,
              })),
            )
            .execute();
        const org = await tx.selectFrom("organizations").select("display_name").executeTakeFirstOrThrow();
        await enqueueSystemEmail(tx, {
          to: email,
          template: "invitation",
          subject: `You're invited to ${org.display_name} on VEYRA Marketing`,
          text: `You have been invited to join ${org.display_name} on VEYRA Marketing as ${systemRole(role.system_key ?? "")?.name ?? "a member"}.\n\nAccept the invitation:\n${this.config.webPublicUrl}/invitations/accept?token=${token}\n\nThe link works for ${this.config.ttlHours} hours.`,
        });
        await audit(tx, ctx, {
          action: "invitation.created",
          subjectType: "invitation",
          subjectId: id,
          changes: {
            email,
            role_id: input.role_id,
            brand_access: input.brand_access,
            brand_ids: input.brand_ids ?? [],
          },
        });
      });
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict("This email already has an open invitation", [
          { field: "email", code: "invited", message: "Already invited" },
        ]);
      throw err;
    }
    return { id, email };
  }

  async revoke(ctx: TenantContext, id: string) {
    requirePermission(ctx, "org.members.manage");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const res = await tx
        .updateTable("invitations")
        .set({ revoked_at: this.clock.now() })
        .where("id", "=", id)
        .where("accepted_at", "is", null)
        .where("revoked_at", "is", null)
        .executeTakeFirst();
      if (res.numUpdatedRows === 0n) throw notFound("Invitation");
      await audit(tx, ctx, { action: "invitation.revoked", subjectType: "invitation", subjectId: id });
    });
  }

  /** Shown before accepting: which organization the link is for. */
  async preview(token: string) {
    const inv = await this.find(token);
    return { organization_name: inv.organization_name, email: inv.email, expires_at: inv.expires_at };
  }

  private async find(token: string) {
    const row = await withoutTenant(this.db, async (tx) => {
      const { rows } = await sql<{
        id: string;
        organization_id: string;
        organization_name: string;
        email: string;
        expires_at: Date;
        accepted_at: Date | null;
        revoked_at: Date | null;
      }>`SELECT * FROM app_find_invitation(${hashToken(token)})`.execute(tx);
      return rows[0];
    });
    if (!row || row.accepted_at || row.revoked_at || row.expires_at <= this.clock.now())
      throw new AppError("validation_failed", "This invitation is invalid or has expired", [
        { field: "token", code: "invalid", message: "Ask for a new invitation" },
      ]);
    return row;
  }

  /** The signed-in user accepts; their verified email must match the invitation. */
  async accept(
    user: { userId: string; email: string; emailVerified: boolean },
    token: string,
    request: { requestId: string; ip: string | null; userAgent: string | null },
  ) {
    const inv = await this.find(token);
    if (inv.email.toLowerCase() !== user.email.toLowerCase())
      throw new AppError(
        "forbidden",
        `This invitation is for ${inv.email}. Sign in with that email to accept it.`,
      );
    if (!user.emailVerified)
      throw new AppError("forbidden", "Confirm your email address before accepting the invitation");
    const memberId = newId();
    await withTenant(this.db, inv.organization_id, async (tx) => {
      const invitation = await tx
        .selectFrom("invitations")
        .select(["role_id", "brand_access", "accepted_at", "revoked_at"])
        .where("id", "=", inv.id)
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (invitation.accepted_at || invitation.revoked_at)
        throw new AppError("conflict", "This invitation was already used");
      await tx
        .insertInto("organization_members")
        .values({
          id: memberId,
          organization_id: inv.organization_id,
          user_id: user.userId,
          role_id: invitation.role_id,
          brand_access: invitation.brand_access,
        })
        .execute();
      if (invitation.brand_access === "selected") {
        const brands = await tx
          .selectFrom("invitation_brands")
          .select("brand_id")
          .where("invitation_id", "=", inv.id)
          .execute();
        if (brands.length)
          await tx
            .insertInto("member_brands")
            .values(
              brands.map((b) => ({
                organization_id: inv.organization_id,
                member_id: memberId,
                brand_id: b.brand_id,
              })),
            )
            .execute();
      }
      await tx
        .updateTable("invitations")
        .set({ accepted_at: this.clock.now() })
        .where("id", "=", inv.id)
        .execute();
      const ctx: TenantContext = {
        orgId: inv.organization_id,
        actor: { type: "user", id: user.userId },
        userId: user.userId,
        memberId,
        permissions: new Set(),
        brands: { all: true },
        ...request,
      };
      await audit(tx, ctx, {
        action: "member.joined",
        subjectType: "member",
        subjectId: memberId,
        changes: { invitation_id: inv.id },
      });
      await enqueueEvent(tx, ctx, {
        type: "organization.member_added",
        subjectType: "member",
        subjectId: memberId,
        data: { member_id: memberId, user_id: user.userId, role_id: invitation.role_id },
      });
    });
    return { organization_id: inv.organization_id, member_id: memberId };
  }
}
