import { AppError, forbidden, notFound } from "./errors.js";

/**
 * Who is calling (authentication-contract shapes). Resolved for every request by the identity module
 * (session cookie) or the platform module (API key).
 */
export type Principal =
  | {
      principalType: "user";
      userId: string;
      sessionId: string;
      email: string;
      name: string;
      emailVerified: boolean;
      /** Active organization for this session, null until the user picks or creates one. */
      orgId: string | null;
      /** Signed in with password but the second factor is still outstanding. */
      mfaPending: boolean;
    }
  | { principalType: "api_key"; apiKeyId: string; orgId: string };

/** Brands a caller may see and act in (ADR-0012). `all` includes brands created later. */
export type BrandScope = { all: true } | { all: false; brandIds: readonly string[] };

/**
 * Context for one tenant-scoped request or job, passed to application services. Built after
 * authentication by the organization module (members) or platform module (API keys).
 */
export interface TenantContext {
  orgId: string;
  actor: { type: "user" | "api_key" | "system" | "contact"; id: string | null };
  /** users.id for user actors, null otherwise. */
  userId: string | null;
  /** organization_members.id for user actors, null otherwise. */
  memberId: string | null;
  permissions: ReadonlySet<string>;
  brands: BrandScope;
  requestId: string;
  ip: string | null;
  userAgent: string | null;
}

export function can(ctx: TenantContext, permission: string): boolean {
  return ctx.permissions.has(permission);
}

export function requirePermission(ctx: TenantContext, permission: string): void {
  if (!can(ctx, permission)) throw forbidden();
}

/** True when the caller may see objects of this brand. Shared objects (null brand) are visible to all. */
export function canAccessBrand(ctx: TenantContext, brandId: string | null): boolean {
  if (brandId === null || ctx.brands.all) return true;
  return ctx.brands.brandIds.includes(brandId);
}

/**
 * Brand isolation for single objects: an object in a brand the caller cannot access is reported as
 * not found, exactly like an object of another organization (no existence leak).
 */
export function assertBrandAccess(ctx: TenantContext, brandId: string | null, what: string): void {
  if (!canAccessBrand(ctx, brandId)) throw notFound(what);
}

/** Creating brands and other org-wide configuration needs access to every brand. */
export function requireAllBrands(ctx: TenantContext): void {
  if (!ctx.brands.all) throw new AppError("forbidden", "This needs access to all brands of the organization");
}

/** Context for work done by VEYRA Marketing itself (jobs, verified webhooks). */
/**
 * A person acting for themselves on a public page (form, double opt-in confirmation, preference
 * centre). No permissions: public services check what the person may do themselves.
 */
export function contactContext(
  orgId: string,
  contactId: string | null,
  req: { requestId: string; ip: string | null; userAgent: string | null },
): TenantContext {
  return {
    orgId,
    actor: { type: "contact", id: contactId },
    userId: null,
    memberId: null,
    permissions: new Set(),
    brands: { all: true },
    ...req,
  };
}

export function systemContext(orgId: string, requestId: string): TenantContext {
  return {
    orgId,
    actor: { type: "system", id: null },
    userId: null,
    memberId: null,
    permissions: new Set(),
    brands: { all: true },
    requestId,
    ip: null,
    userAgent: null,
  };
}
