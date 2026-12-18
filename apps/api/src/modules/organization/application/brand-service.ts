import {
  assertBrandAccess,
  requireAllBrands,
  requirePermission,
  type TenantContext,
} from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db } from "../../../shared/db.js";
import type { PostalAddress } from "../../../shared/db-schema.js";
import { scopeToBrands } from "../../../shared/brand-scope.js";
import { AppError, conflict, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { audit } from "../../../shared/audit.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import { BrandKit, resolveBrandKit } from "@veyra-marketing/content-model";
import { slugify } from "../domain/naming.js";
import type { PlanLimits } from "./ports.js";

export interface BrandInput {
  name: string;
  legal_footer_text?: string | null;
  footer_address?: PostalAddress | null;
}

const COLUMNS = [
  "id",
  "name",
  "slug",
  "is_default",
  "legal_footer_text",
  "footer_address",
  "kit",
  "archived_at",
  "created_at",
  "updated_at",
] as const;

/**
 * Brands (ADR-0012, PLT-11, PLT-12). Organizations manage several brands without workspaces. Members
 * and API keys limited to some brands see only those; other brands behave as if they did not exist.
 */
export class BrandService {
  constructor(
    private readonly db: Db,
    private readonly limits: PlanLimits,
  ) {}

  async list(ctx: TenantContext, opts: { includeArchived?: boolean } = {}) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let q = tx.selectFrom("brands").select(COLUMNS);
      // brands.id is the brand itself, so scope on id rather than a brand_id column.
      if (!ctx.brands.all)
        q = q.where(
          "id",
          "in",
          ctx.brands.brandIds.length ? [...ctx.brands.brandIds] : ["00000000-0000-0000-0000-000000000000"],
        );
      if (!opts.includeArchived) q = q.where("archived_at", "is", null);
      return (await q.orderBy("is_default", "desc").orderBy("name").execute()).map(withKit);
    });
  }

  async get(ctx: TenantContext, id: string) {
    assertBrandAccess(ctx, id, "Brand");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const brand = await tx.selectFrom("brands").select(COLUMNS).where("id", "=", id).executeTakeFirst();
      if (!brand) throw notFound("Brand");
      return withKit(brand);
    });
  }

  /**
   * Brand kit basics: logo, colours and font, used by the email editor and renderer. The logo must
   * be an uploaded image of this brand or a shared one.
   */
  async updateKit(ctx: TenantContext, id: string, input: Partial<BrandKit>) {
    requirePermission(ctx, "brand_kit.manage");
    assertBrandAccess(ctx, id, "Brand");
    const parsed = BrandKit.partial().strict().safeParse(input);
    if (!parsed.success)
      throw validation(
        "Check the brand kit",
        parsed.error.issues.map((i) => ({
          field: i.path.join(".") || "kit",
          code: "invalid",
          message: i.message,
        })),
      );
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const brand = await tx
        .selectFrom("brands")
        .select(["archived_at", "kit"])
        .where("id", "=", id)
        .executeTakeFirst();
      if (!brand) throw notFound("Brand");
      if (brand.archived_at)
        throw new AppError("invalid_state_transition", "Restore the brand before editing it");
      const logo = parsed.data.logo_file_id;
      if (logo) {
        const f = await tx
          .selectFrom("files")
          .select(["brand_id", "status", "purpose", "mime_type"])
          .where("id", "=", logo)
          .executeTakeFirst();
        const usable =
          f &&
          (f.brand_id === null || f.brand_id === id) &&
          f.status === "uploaded" &&
          f.purpose === "asset" &&
          /^image\/(png|jpeg|gif|webp)$/.test(f.mime_type);
        if (!usable)
          throw validation("Check the brand kit", [
            {
              field: "logo_file_id",
              code: "invalid",
              message: "Upload a PNG, JPEG, GIF or WebP image for this brand",
            },
          ]);
      }
      const kit = { ...resolveBrandKit(brand.kit), ...parsed.data };
      await tx
        .updateTable("brands")
        .set({ kit: JSON.stringify(kit) })
        .where("id", "=", id)
        .execute();
      await audit(tx, ctx, {
        action: "brand.kit_updated",
        subjectType: "brand",
        subjectId: id,
        brandId: id,
        changes: parsed.data,
      });
    });
    return this.get(ctx, id);
  }

  async create(ctx: TenantContext, input: BrandInput) {
    requirePermission(ctx, "brands.manage");
    requireAllBrands(ctx);
    const id = newId();
    try {
      await withTenant(this.db, ctx.orgId, async (tx) => {
        const { count } = await tx
          .selectFrom("brands")
          .select((eb) => eb.fn.countAll<string>().as("count"))
          .where("archived_at", "is", null)
          .executeTakeFirstOrThrow();
        await this.limits.assertWithinLimit(tx, ctx.orgId, "brands", Number(count));
        await tx
          .insertInto("brands")
          .values({
            id,
            organization_id: ctx.orgId,
            name: input.name.trim(),
            slug: await this.freeSlug(ctx, input.name),
            legal_footer_text: input.legal_footer_text ?? null,
            footer_address: input.footer_address ? JSON.stringify(input.footer_address) : null,
          })
          .execute();
        await audit(tx, ctx, {
          action: "brand.created",
          subjectType: "brand",
          subjectId: id,
          brandId: id,
          changes: { name: input.name },
        });
        await enqueueEvent(tx, ctx, {
          type: "brand.created",
          subjectType: "brand",
          subjectId: id,
          data: { brand_id: id, is_default: false },
        });
      });
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict("A brand with this name already exists", [
          { field: "name", code: "taken", message: "Choose another name" },
        ]);
      throw err;
    }
    return this.get(ctx, id);
  }

  private async freeSlug(ctx: TenantContext, name: string): Promise<string> {
    const base = slugify(name, 56);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const taken = new Set(
        (await tx.selectFrom("brands").select("slug").where("slug", "like", `${base}%`).execute()).map(
          (r) => r.slug,
        ),
      );
      if (!taken.has(base)) return base;
      for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
    });
  }

  async update(ctx: TenantContext, id: string, input: Partial<BrandInput>) {
    requirePermission(ctx, "brands.manage");
    assertBrandAccess(ctx, id, "Brand");
    try {
      await withTenant(this.db, ctx.orgId, async (tx) => {
        const brand = await tx
          .selectFrom("brands")
          .select(["archived_at"])
          .where("id", "=", id)
          .executeTakeFirst();
        if (!brand) throw notFound("Brand");
        if (brand.archived_at)
          throw new AppError("invalid_state_transition", "Restore the brand before editing it");
        const values = {
          ...(input.name !== undefined ? { name: input.name.trim() } : {}),
          ...(input.legal_footer_text !== undefined ? { legal_footer_text: input.legal_footer_text } : {}),
          ...(input.footer_address !== undefined
            ? { footer_address: input.footer_address ? JSON.stringify(input.footer_address) : null }
            : {}),
        };
        if (Object.keys(values).length === 0) return;
        await tx.updateTable("brands").set(values).where("id", "=", id).execute();
        await audit(tx, ctx, {
          action: "brand.updated",
          subjectType: "brand",
          subjectId: id,
          brandId: id,
          changes: input,
        });
      });
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict("A brand with this name already exists", [
          { field: "name", code: "taken", message: "Choose another name" },
        ]);
      throw err;
    }
    return this.get(ctx, id);
  }

  /** Archived brands keep their objects; nothing new can be created in them. The default brand cannot be archived. */
  async archive(ctx: TenantContext, id: string) {
    requirePermission(ctx, "brands.manage");
    requireAllBrands(ctx);
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const brand = await tx
        .selectFrom("brands")
        .select(["is_default", "archived_at"])
        .where("id", "=", id)
        .forUpdate()
        .executeTakeFirst();
      if (!brand) throw notFound("Brand");
      if (brand.is_default)
        throw new AppError(
          "invalid_state_transition",
          "The default brand cannot be archived. Make another brand the default first.",
        );
      if (brand.archived_at) return;
      await tx.updateTable("brands").set({ archived_at: new Date() }).where("id", "=", id).execute();
      await audit(tx, ctx, { action: "brand.archived", subjectType: "brand", subjectId: id, brandId: id });
      await enqueueEvent(tx, ctx, {
        type: "brand.archived",
        subjectType: "brand",
        subjectId: id,
        data: { brand_id: id },
      });
    });
    return this.get(ctx, id);
  }

  async restore(ctx: TenantContext, id: string) {
    requirePermission(ctx, "brands.manage");
    requireAllBrands(ctx);
    try {
      await withTenant(this.db, ctx.orgId, async (tx) => {
        const brand = await tx
          .selectFrom("brands")
          .select(["archived_at"])
          .where("id", "=", id)
          .forUpdate()
          .executeTakeFirst();
        if (!brand) throw notFound("Brand");
        if (!brand.archived_at) return;
        const { count } = await tx
          .selectFrom("brands")
          .select((eb) => eb.fn.countAll<string>().as("count"))
          .where("archived_at", "is", null)
          .executeTakeFirstOrThrow();
        await this.limits.assertWithinLimit(tx, ctx.orgId, "brands", Number(count));
        await tx.updateTable("brands").set({ archived_at: null }).where("id", "=", id).execute();
        await audit(tx, ctx, { action: "brand.restored", subjectType: "brand", subjectId: id, brandId: id });
      });
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict("An active brand already uses this name; rename one of them first");
      throw err;
    }
    return this.get(ctx, id);
  }

  async makeDefault(ctx: TenantContext, id: string) {
    requirePermission(ctx, "brands.manage");
    requireAllBrands(ctx);
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const brand = await tx
        .selectFrom("brands")
        .select(["is_default", "archived_at"])
        .where("id", "=", id)
        .forUpdate()
        .executeTakeFirst();
      if (!brand) throw notFound("Brand");
      if (brand.archived_at)
        throw new AppError("invalid_state_transition", "Restore the brand before making it the default");
      if (brand.is_default) return;
      await tx.updateTable("brands").set({ is_default: false }).where("is_default", "=", true).execute();
      await tx.updateTable("brands").set({ is_default: true }).where("id", "=", id).execute();
      await audit(tx, ctx, {
        action: "brand.made_default",
        subjectType: "brand",
        subjectId: id,
        brandId: id,
      });
    });
    return this.get(ctx, id);
  }

  /** Validates brand ids supplied for member, invitation or API key access lists. */
  async assertBrandsExist(ctx: TenantContext, brandIds: readonly string[]): Promise<void> {
    if (brandIds.length === 0) return;
    const found = await withTenant(this.db, ctx.orgId, (tx) =>
      tx
        .selectFrom("brands")
        .select("id")
        .where("id", "in", [...brandIds])
        .where("archived_at", "is", null)
        .execute(),
    );
    if (found.length !== new Set(brandIds).size)
      throw new AppError("validation_failed", "One or more brands do not exist", [
        { field: "brand_ids", code: "unknown_brand", message: "Choose brands of this organization" },
      ]);
  }
}

/** Re-exported so other modules use the one brand-scope helper. */
export { scopeToBrands };

function withKit<T extends { kit: unknown }>(row: T): T & { kit: BrandKit } {
  return { ...row, kit: resolveBrandKit(row.kit) };
}
