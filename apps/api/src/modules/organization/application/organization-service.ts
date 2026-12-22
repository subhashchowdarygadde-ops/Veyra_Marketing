import { randomBytes } from "node:crypto";
import { LEGAL_VERSIONS } from "../../../shared/legal.js";
import { hashIp } from "../../../shared/identifiers.js";
import { sql } from "kysely";
import { audit } from "../../../shared/audit.js";
import { requirePermission, type TenantContext } from "../../../shared/context.js";
import { withTenant, withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import type { PostalAddress } from "../../../shared/db-schema.js";
import { AppError, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import { SYSTEM_ROLES } from "../domain/default-roles.js";
import { isCountry, isCurrency, isLocale, isTimeZone } from "../../../shared/geo.js";
import { slugify } from "../domain/naming.js";
import type { PlanLimits } from "./ports.js";

export interface OrganizationInput {
  display_name: string;
  legal_name?: string;
  country: string;
  default_locale: string;
  time_zone: string;
  currency: string;
  postal_address?: PostalAddress | null;
}

export interface OnboardingOptions {
  /** The hosting cell's region; every organization records where its data lives (ADR-0011). */
  dataRegion: string;
  defaultPlan: string;
}

/** Validates the global-first settings: nothing defaults to a particular country (GLOBAL_READINESS.md). */
export function validateOrgSettings(input: Partial<OrganizationInput>) {
  const details = [];
  if (input.country !== undefined && !isCountry(input.country))
    details.push({ field: "country", code: "invalid", message: "Use an ISO 3166-1 alpha-2 country code" });
  if (input.currency !== undefined && !isCurrency(input.currency))
    details.push({ field: "currency", code: "invalid", message: "Use an ISO 4217 currency code" });
  if (input.time_zone !== undefined && !isTimeZone(input.time_zone))
    details.push({
      field: "time_zone",
      code: "invalid",
      message: "Use an IANA time zone such as Europe/Berlin",
    });
  if (input.default_locale !== undefined && !isLocale(input.default_locale))
    details.push({
      field: "default_locale",
      code: "invalid",
      message: "Use a BCP 47 language tag such as de-DE",
    });
  if (details.length) throw validation("Check the organization settings", details);
}

export class OrganizationService {
  constructor(
    private readonly db: Db,
    private readonly limits: PlanLimits,
    private readonly options: OnboardingOptions,
  ) {}

  /**
   * Onboarding: creates the organization, its plan entitlements, its default brand (PLT-11), the
   * system roles and the creator as Owner, all in one transaction.
   */
  async create(
    user: { userId: string; emailVerified: boolean },
    input: OrganizationInput,
    request: { requestId: string; ip: string | null; userAgent: string | null },
  ) {
    if (!user.emailVerified)
      throw new AppError("forbidden", "Confirm your email address before creating an organization");
    validateOrgSettings(input);
    const orgId = newId();
    const slug = await this.uniqueSlug(input.display_name);
    const brandId = newId();
    const ownerMemberId = newId();
    const ctx: TenantContext = {
      orgId,
      actor: { type: "user", id: user.userId },
      userId: user.userId,
      memberId: ownerMemberId,
      permissions: new Set(),
      brands: { all: true },
      ...request,
    };
    await withTenant(this.db, orgId, async (tx) => {
      await tx
        .insertInto("organizations")
        .values({
          id: orgId,
          slug,
          display_name: input.display_name.trim(),
          legal_name: (input.legal_name ?? input.display_name).trim(),
          country: input.country,
          default_locale: input.default_locale,
          time_zone: input.time_zone,
          currency: input.currency,
          postal_address: input.postal_address ? JSON.stringify(input.postal_address) : null,
          data_region: this.options.dataRegion,
          plan_code: this.options.defaultPlan,
        })
        .execute();
      await this.limits.initialize(tx, orgId, this.options.defaultPlan);
      await tx
        .insertInto("brands")
        .values({
          id: brandId,
          organization_id: orgId,
          name: input.display_name.trim().slice(0, 120),
          slug: slugify(input.display_name, 64),
          is_default: true,
          footer_address: input.postal_address ? JSON.stringify(input.postal_address) : null,
        })
        .execute();
      const roleIds = await this.createSystemRoles(tx, orgId);
      await tx
        .insertInto("organization_members")
        .values({
          id: ownerMemberId,
          organization_id: orgId,
          user_id: user.userId,
          role_id: roleIds.owner!,
          brand_access: "all",
        })
        .execute();
      await tx
        .insertInto("organization_agreements")
        .values({
          id: newId(),
          organization_id: orgId,
          document: "dpa",
          version: LEGAL_VERSIONS.dpa,
          accepted_by: user.userId,
          ip_hash: request.ip ? hashIp(orgId, request.ip) : null,
        })
        .execute();
      await audit(tx, ctx, {
        action: "organization.created",
        subjectType: "organization",
        subjectId: orgId,
        changes: {
          display_name: input.display_name,
          country: input.country,
          data_region: this.options.dataRegion,
        },
      });
      await audit(tx, ctx, {
        action: "brand.created",
        subjectType: "brand",
        subjectId: brandId,
        brandId,
        changes: { is_default: true },
      });
      await enqueueEvent(tx, ctx, {
        type: "organization.created",
        subjectType: "organization",
        subjectId: orgId,
        data: {
          organization_id: orgId,
          default_brand_id: brandId,
          country: input.country,
          data_region: this.options.dataRegion,
        },
      });
      await enqueueEvent(tx, ctx, {
        type: "brand.created",
        subjectType: "brand",
        subjectId: brandId,
        data: { brand_id: brandId, is_default: true },
      });
    });
    return { id: orgId, slug, default_brand_id: brandId };
  }

  private async createSystemRoles(tx: Tx, orgId: string): Promise<Record<string, string>> {
    const ids: Record<string, string> = {};
    for (const role of SYSTEM_ROLES) {
      const id = newId();
      ids[role.key] = id;
      await tx
        .insertInto("roles")
        .values({
          id,
          organization_id: orgId,
          name: role.name,
          description: role.description,
          system_key: role.key,
        })
        .execute();
      await tx
        .insertInto("role_permissions")
        .values(role.permissions.map((permission) => ({ organization_id: orgId, role_id: id, permission })))
        .execute();
    }
    return ids;
  }

  private async uniqueSlug(name: string): Promise<string> {
    const base = slugify(name);
    return withoutTenant(this.db, async (tx) => {
      for (let i = 0; i < 5; i++) {
        const candidate = i === 0 ? base : `${base.slice(0, 42)}-${randomBytes(2).toString("hex")}`;
        const { rows } = await sql<{ taken: boolean }>`SELECT app_slug_taken(${candidate}) AS taken`.execute(
          tx,
        );
        if (!rows[0]?.taken) return candidate;
      }
      throw new AppError("conflict", "Could not find a free organization address; try another name");
    });
  }

  async get(ctx: TenantContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const org = await tx
        .selectFrom("organizations")
        .select([
          "id",
          "slug",
          "display_name",
          "legal_name",
          "country",
          "default_locale",
          "time_zone",
          "currency",
          "postal_address",
          "data_region",
          "plan_code",
          "status",
          "created_at",
        ])
        .executeTakeFirstOrThrow();
      const dpa = await tx
        .selectFrom("organization_agreements")
        .select("id")
        .where("document", "=", "dpa")
        .where("version", "=", LEGAL_VERSIONS.dpa)
        .executeTakeFirst();
      /** True when nobody has accepted the current Data Processing Agreement for the organization. */
      return { ...org, dpa_pending: !dpa };
    });
  }

  /** Accepts the current Data Processing Agreement for the organization (owners and admins). */
  async acceptDpa(ctx: TenantContext) {
    requirePermission(ctx, "org.settings.manage");
    if (ctx.actor.type !== "user" || !ctx.userId)
      throw new AppError("forbidden", "A signed-in person must accept the agreement");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const inserted = await tx
        .insertInto("organization_agreements")
        .values({
          id: newId(),
          organization_id: ctx.orgId,
          document: "dpa",
          version: LEGAL_VERSIONS.dpa,
          accepted_by: ctx.userId!,
          ip_hash: ctx.ip ? hashIp(ctx.orgId, ctx.ip) : null,
        })
        .onConflict((oc) => oc.columns(["organization_id", "document", "version"]).doNothing())
        .returning("id")
        .executeTakeFirst();
      if (inserted)
        await audit(tx, ctx, {
          action: "organization.dpa_accepted",
          subjectType: "organization",
          subjectId: ctx.orgId,
          changes: { version: LEGAL_VERSIONS.dpa },
        });
    });
    return this.get(ctx);
  }

  async update(ctx: TenantContext, input: Partial<OrganizationInput>) {
    requirePermission(ctx, "org.settings.manage");
    validateOrgSettings(input);
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const values = {
        ...(input.display_name !== undefined ? { display_name: input.display_name.trim() } : {}),
        ...(input.legal_name !== undefined ? { legal_name: input.legal_name.trim() } : {}),
        ...(input.country !== undefined ? { country: input.country } : {}),
        ...(input.default_locale !== undefined ? { default_locale: input.default_locale } : {}),
        ...(input.time_zone !== undefined ? { time_zone: input.time_zone } : {}),
        ...(input.currency !== undefined ? { currency: input.currency } : {}),
        ...(input.postal_address !== undefined
          ? { postal_address: input.postal_address ? JSON.stringify(input.postal_address) : null }
          : {}),
      };
      if (Object.keys(values).length === 0) return;
      await tx.updateTable("organizations").set(values).where("id", "=", ctx.orgId).execute();
      await audit(tx, ctx, {
        action: "organization.updated",
        subjectType: "organization",
        subjectId: ctx.orgId,
        changes: input,
      });
    });
    return this.get(ctx);
  }
}
