import { sql } from "kysely";
import { audit } from "../../../shared/audit.js";
import {
  requireAllBrands,
  requirePermission,
  type BrandScope,
  type TenantContext,
} from "../../../shared/context.js";
import { withTenant, withoutTenant, type Db } from "../../../shared/db.js";
import { notFound, validation } from "../../../shared/errors.js";
import { hashToken, newId, newToken } from "../../../shared/ids.js";
import type { Clock } from "../../../shared/clock.js";
import type { EntitlementService } from "./entitlement-service.js";

export interface ApiKeyInput {
  name: string;
  permissions: string[];
  brand_access: "all" | "selected";
  brand_ids?: string[];
  expires_at?: Date | null;
}

/** What the composition root needs to know about permissions (from the organization module). */
export interface PermissionCatalogue {
  isAvailable(code: string): boolean;
}

const KEY_PREFIX = "vmk_";
const COLUMNS = [
  "id",
  "name",
  "prefix",
  "permissions",
  "brand_access",
  "created_by",
  "last_used_at",
  "expires_at",
  "revoked_at",
  "created_at",
] as const;

/**
 * Organization API keys (API_DOCUMENTATION.md §2). The secret is shown once; only its SHA-256 hash is
 * stored. A key holds a subset of its creator's permissions and may be limited to some brands.
 */
export class ApiKeyService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly entitlements: EntitlementService,
    private readonly catalogue: PermissionCatalogue,
  ) {}

  async list(ctx: TenantContext) {
    requirePermission(ctx, "developers.manage");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const keys = await tx.selectFrom("api_keys").select(COLUMNS).orderBy("created_at", "desc").execute();
      const links = await tx.selectFrom("api_key_brands").select(["api_key_id", "brand_id"]).execute();
      return keys.map((k) => ({
        ...k,
        brand_ids:
          k.brand_access === "selected"
            ? links.filter((l) => l.api_key_id === k.id).map((l) => l.brand_id)
            : null,
      }));
    });
  }

  async create(ctx: TenantContext, input: ApiKeyInput) {
    requirePermission(ctx, "developers.manage");
    requireAllBrands(ctx);
    const details = [];
    for (const p of input.permissions) {
      if (!this.catalogue.isAvailable(p))
        details.push({
          field: "permissions",
          code: "unknown_permission",
          message: `Unknown permission ${p}`,
        });
      else if (!ctx.permissions.has(p))
        details.push({ field: "permissions", code: "not_held", message: `You do not hold ${p}` });
    }
    if (!input.permissions.length)
      details.push({ field: "permissions", code: "required", message: "Choose at least one permission" });
    if (input.brand_access === "selected" && !input.brand_ids?.length)
      details.push({ field: "brand_ids", code: "required", message: "Choose at least one brand" });
    if (input.expires_at && input.expires_at <= this.clock.now())
      details.push({ field: "expires_at", code: "in_past", message: "Choose a future date" });
    if (details.length) throw validation("Check the API key settings", details);

    const id = newId();
    const prefix = newToken(6).replace(/[-_]/g, "x").slice(0, 8);
    const secret = `${KEY_PREFIX}${prefix}_${newToken(32)}`;
    const permissions = [...new Set(input.permissions)].sort();
    const brandIds = [...new Set(input.brand_ids ?? [])];
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const { n } = await tx
        .selectFrom("api_keys")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .where("revoked_at", "is", null)
        .executeTakeFirstOrThrow();
      await this.entitlements.assertWithinLimit(tx, ctx.orgId, "api_keys", Number(n));
      if (input.brand_access === "selected") {
        const found = await tx
          .selectFrom("brands")
          .select("id")
          .where("id", "in", brandIds)
          .where("archived_at", "is", null)
          .execute();
        if (found.length !== brandIds.length)
          throw validation("Unknown brand", [
            {
              field: "brand_ids",
              code: "unknown_brand",
              message: "Choose active brands of this organization",
            },
          ]);
      }
      await tx
        .insertInto("api_keys")
        .values({
          id,
          organization_id: ctx.orgId,
          name: input.name.trim(),
          prefix,
          key_hash: hashToken(secret),
          permissions,
          brand_access: input.brand_access,
          created_by: ctx.userId,
          expires_at: input.expires_at ?? null,
        })
        .execute();
      if (input.brand_access === "selected")
        await tx
          .insertInto("api_key_brands")
          .values(brandIds.map((brand_id) => ({ organization_id: ctx.orgId, api_key_id: id, brand_id })))
          .execute();
      await audit(tx, ctx, {
        action: "api_key.created",
        subjectType: "api_key",
        subjectId: id,
        changes: { name: input.name, permissions, brand_access: input.brand_access, brand_ids: brandIds },
      });
    });
    const created = (await this.list(ctx)).find((k) => k.id === id)!;
    // The only time the secret is returned.
    return { ...created, secret };
  }

  async revoke(ctx: TenantContext, id: string) {
    requirePermission(ctx, "developers.manage");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const key = await tx
        .selectFrom("api_keys")
        .select(["revoked_at"])
        .where("id", "=", id)
        .executeTakeFirst();
      if (!key) throw notFound("API key");
      if (key.revoked_at) return;
      await tx.updateTable("api_keys").set({ revoked_at: this.clock.now() }).where("id", "=", id).execute();
      await audit(tx, ctx, { action: "api_key.revoked", subjectType: "api_key", subjectId: id });
    });
  }

  /**
   * Resolves `Authorization: Bearer vmk_...` to a tenant context, or null when the key is unknown,
   * revoked or expired (the caller answers 401 without saying which).
   */
  async authenticate(
    secret: string,
    request: { requestId: string; ip: string | null; userAgent: string | null },
  ): Promise<TenantContext | null> {
    if (!secret.startsWith(KEY_PREFIX) || secret.length > 200) return null;
    const now = this.clock.now();
    const key = await withoutTenant(this.db, async (tx) => {
      const { rows } = await sql<{
        id: string;
        organization_id: string;
        permissions: string[];
        brand_access: "all" | "selected";
        expires_at: Date | null;
        revoked_at: Date | null;
      }>`SELECT * FROM app_find_api_key(${hashToken(secret)})`.execute(tx);
      const k = rows[0];
      if (!k || k.revoked_at || (k.expires_at && k.expires_at <= now)) return null;
      await sql`SELECT app_touch_api_key(${k.id}, ${now})`.execute(tx);
      return k;
    });
    if (!key) return null;
    // A closed organization's keys stop working at once (organization closure).
    const org = await withTenant(this.db, key.organization_id, (tx) =>
      tx.selectFrom("organizations").select("status").executeTakeFirst(),
    );
    if (!org || org.status === "closed") return null;
    let brands: BrandScope = { all: true };
    if (key.brand_access === "selected") {
      const rows = await withTenant(this.db, key.organization_id, (tx) =>
        tx.selectFrom("api_key_brands").select("brand_id").where("api_key_id", "=", key.id).execute(),
      );
      brands = { all: false, brandIds: rows.map((r) => r.brand_id) };
    }
    return {
      orgId: key.organization_id,
      actor: { type: "api_key", id: key.id },
      userId: null,
      memberId: null,
      // Permissions that are no longer offered are dropped rather than honoured.
      permissions: new Set(key.permissions.filter((p) => this.catalogue.isAvailable(p))),
      brands,
      ...request,
    };
  }
}

export function isApiKeyToken(value: string): boolean {
  return value.startsWith(KEY_PREFIX);
}
