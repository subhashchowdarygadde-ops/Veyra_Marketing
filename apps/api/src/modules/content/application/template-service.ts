import {
  EmailDocument,
  Section,
  resolveBrandKit,
  starterDocument,
  withFreshIds,
} from "@veyra-marketing/content-model";
import { personalizationContext, sampleContext } from "@veyra-marketing/content-model/render";
import { sql } from "kysely";
import { audit } from "../../../shared/audit.js";
import { scopeToBrands } from "../../../shared/brand-scope.js";
import {
  assertBrandAccess,
  canAccessBrand,
  requirePermission,
  type TenantContext,
} from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, conflict, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import type { EmailRendering } from "./rendering.js";

const MAX_TEMPLATES = 1_000;
const MAX_SECTIONS = 500;

export interface TemplateInput {
  name: string;
  brand_id: string;
  subject?: string;
  preheader?: string;
  document?: EmailDocument;
  /**
   * Starter copy instead of a document: the brand's starting document with this heading and text,
   * without the button (no link to guess) and without the logo when the brand has none. Used by
   * journey playbooks.
   */
  copy?: { heading: string; html: string };
}

/** A contact as previews need it (from the audience module, with the caller's permissions). */
export interface PreviewContact {
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  company_name: string | null;
  job_title: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
  attributes: unknown;
}
export type PreviewContacts = (ctx: TenantContext, id: string) => Promise<PreviewContact>;

const LIST_COLUMNS = [
  "id",
  "brand_id",
  "name",
  "subject",
  "issue_count",
  "version",
  "archived_at",
  "created_at",
  "updated_at",
] as const;

/**
 * Email templates and saved sections (content module). A template belongs to one brand and is
 * rendered with that brand's kit, footer and images. Saving never fails because of content problems
 * (an empty link, an unknown variable): they are returned as issues and counted, and an email with
 * issues cannot be sent (Phase 3 readiness checks).
 */
export class TemplateService {
  constructor(
    private readonly db: Db,
    private readonly rendering: EmailRendering,
    private readonly previewContact: PreviewContacts,
  ) {}

  async list(ctx: TenantContext, q: { brand_id?: string; include_archived?: boolean } = {}) {
    requirePermission(ctx, "content.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let query = scopeToBrands(
        tx.selectFrom("email_templates").select(LIST_COLUMNS),
        "email_templates",
        ctx.brands,
        {
          shared: false,
        },
      );
      if (q.brand_id) query = query.where("brand_id", "=", q.brand_id);
      if (!q.include_archived) query = query.where("archived_at", "is", null);
      return query.orderBy("updated_at", "desc").limit(MAX_TEMPLATES).execute();
    });
  }

  async get(ctx: TenantContext, id: string) {
    requirePermission(ctx, "content.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const t = await this.find(tx, ctx, id);
      const document = EmailDocument.parse(t.document);
      const opts = await this.rendering.options(tx, t.brand_id, document);
      const issues = this.rendering.validate({ subject: t.subject, preheader: t.preheader, document }, opts);
      return { ...t, document, issues };
    });
  }

  async create(ctx: TenantContext, input: TemplateInput) {
    requirePermission(ctx, "content.write");
    assertBrandAccess(ctx, input.brand_id, "Brand");
    const id = newId();
    await this.unique(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const brand = await this.activeBrand(tx, input.brand_id);
        const { n } = await tx
          .selectFrom("email_templates")
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .where("archived_at", "is", null)
          .executeTakeFirstOrThrow();
        if (Number(n) >= MAX_TEMPLATES)
          throw new AppError("limit_exceeded", `An organization can have ${MAX_TEMPLATES} active templates`);
        const kit = resolveBrandKit(brand.kit);
        const document =
          input.document ??
          (input.copy ? withCopy(starterDocument(kit), input.copy, kit) : starterDocument(kit));
        const subject = input.subject ?? "";
        const preheader = input.preheader ?? "";
        const issues = await this.issues(tx, input.brand_id, { subject, preheader, document });
        await tx
          .insertInto("email_templates")
          .values({
            id,
            organization_id: ctx.orgId,
            brand_id: input.brand_id,
            name: input.name.trim(),
            subject,
            preheader,
            document: JSON.stringify(document),
            issue_count: issues.length,
            created_by: ctx.userId,
            updated_by: ctx.userId,
          })
          .execute();
        await audit(tx, ctx, {
          action: "email_template.created",
          subjectType: "email_template",
          subjectId: id,
          brandId: input.brand_id,
          changes: { name: input.name },
        });
      }),
    );
    return this.get(ctx, id);
  }

  async update(
    ctx: TenantContext,
    id: string,
    input: Partial<Omit<TemplateInput, "brand_id">> & { version?: number },
  ) {
    requirePermission(ctx, "content.write");
    await this.unique(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const t = await this.find(tx, ctx, id, true);
        if (t.archived_at)
          throw new AppError("invalid_state_transition", "Restore the template before editing it");
        if (input.version !== undefined && input.version !== t.version)
          throw conflict("Someone else changed this template. Reload to see their changes.");
        const next = {
          subject: input.subject ?? t.subject,
          preheader: input.preheader ?? t.preheader,
          document: input.document ?? EmailDocument.parse(t.document),
        };
        const issues = await this.issues(tx, t.brand_id, next);
        await tx
          .updateTable("email_templates")
          .set({
            ...(input.name !== undefined ? { name: input.name.trim() } : {}),
            subject: next.subject,
            preheader: next.preheader,
            document: JSON.stringify(next.document),
            issue_count: issues.length,
            version: t.version + 1,
            updated_by: ctx.userId,
          })
          .where("id", "=", id)
          .execute();
        await audit(tx, ctx, {
          action: "email_template.updated",
          subjectType: "email_template",
          subjectId: id,
          brandId: t.brand_id,
          changes: {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.subject !== undefined ? { subject: input.subject } : {}),
            ...(input.document !== undefined ? { document: "changed" } : {}),
          },
        });
      }),
    );
    return this.get(ctx, id);
  }

  async duplicate(ctx: TenantContext, id: string, input: { name?: string } = {}) {
    const t = await this.get(ctx, id);
    const document: EmailDocument = {
      ...t.document,
      sections: t.document.sections.map((s) => withFreshIds(s)),
    };
    return this.create(ctx, {
      name: input.name ?? `${t.name} (copy)`.slice(0, 120),
      brand_id: t.brand_id,
      subject: t.subject,
      preheader: t.preheader,
      document,
    });
  }

  /**
   * What a new campaign starts with: a copy of a template (with fresh block ids), or the brand's
   * starter document. The template must belong to the same brand.
   */
  async startingContent(ctx: TenantContext, brandId: string, templateId: string | null) {
    requirePermission(ctx, "content.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      if (templateId) {
        const t = await this.find(tx, ctx, templateId);
        if (t.brand_id !== brandId)
          throw validation("Check the highlighted fields", [
            {
              field: "template_id",
              code: "other_brand",
              message: "Choose a template of the campaign's brand",
            },
          ]);
        const doc = EmailDocument.parse(t.document);
        return {
          template_id: t.id,
          subject: t.subject,
          preheader: t.preheader,
          document: { ...doc, sections: doc.sections.map((s) => withFreshIds(s)) },
        };
      }
      const brand = await this.activeBrand(tx, brandId);
      return {
        template_id: null,
        subject: "",
        preheader: "",
        document: starterDocument(resolveBrandKit(brand.kit)),
      };
    });
  }

  async archive(ctx: TenantContext, id: string) {
    return this.setArchived(ctx, id, true);
  }

  async restore(ctx: TenantContext, id: string) {
    return this.setArchived(ctx, id, false);
  }

  /**
   * Renders a saved template, or unsaved editor content, with sample values or a chosen contact.
   * Nothing is stored or sent.
   */
  async preview(
    ctx: TenantContext,
    input:
      | { template_id: string; contact_id?: string }
      | {
          brand_id: string;
          subject: string;
          preheader: string;
          document: EmailDocument;
          contact_id?: string;
        },
  ) {
    requirePermission(ctx, "content.read");
    const contact = input.contact_id ? await this.previewContact(ctx, input.contact_id) : null;
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let brandId: string;
      let src: { subject: string; preheader: string; document: EmailDocument };
      if ("template_id" in input) {
        const t = await this.find(tx, ctx, input.template_id);
        brandId = t.brand_id;
        src = { subject: t.subject, preheader: t.preheader, document: EmailDocument.parse(t.document) };
      } else {
        assertBrandAccess(ctx, input.brand_id, "Brand");
        brandId = input.brand_id;
        src = { subject: input.subject, preheader: input.preheader, document: input.document };
      }
      const opts = await this.rendering.options(tx, brandId, src.document);
      const names = { organization: opts.orgName, brand: opts.brand.name };
      const sample = sampleContext(names);
      const context = contact
        ? personalizationContext({
            contact: {
              ...contact,
              attributes: (contact.attributes as Record<string, unknown>) ?? {},
            },
            organization_name: names.organization,
            brand_name: names.brand,
            unsubscribe_url: sample.unsubscribe_url,
            preferences_url: sample.preferences_url,
          })
        : sample;
      const { issues, rendered } = await this.rendering.render(src, opts, context);
      return { issues, ...(rendered ?? { subject: null, html: null, text: null }) };
    });
  }

  // ------------------------------------------------------------------ saved sections

  async listSections(ctx: TenantContext, q: { brand_id?: string } = {}) {
    requirePermission(ctx, "content.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let query = scopeToBrands(
        tx
          .selectFrom("saved_sections")
          .select(["id", "brand_id", "name", "section", "created_at", "updated_at"]),
        "saved_sections",
        ctx.brands,
        { shared: false },
      );
      if (q.brand_id) query = query.where("brand_id", "=", q.brand_id);
      return query
        .orderBy(sql`lower(name)`)
        .limit(MAX_SECTIONS)
        .execute();
    });
  }

  async createSection(ctx: TenantContext, input: { name: string; brand_id: string; section: Section }) {
    requirePermission(ctx, "content.write");
    assertBrandAccess(ctx, input.brand_id, "Brand");
    const id = newId();
    await this.unique(
      () =>
        withTenant(this.db, ctx.orgId, async (tx) => {
          await this.activeBrand(tx, input.brand_id);
          const { n } = await tx
            .selectFrom("saved_sections")
            .select((eb) => eb.fn.countAll<string>().as("n"))
            .executeTakeFirstOrThrow();
          if (Number(n) >= MAX_SECTIONS)
            throw new AppError("limit_exceeded", `An organization can have ${MAX_SECTIONS} saved sections`);
          await tx
            .insertInto("saved_sections")
            .values({
              id,
              organization_id: ctx.orgId,
              brand_id: input.brand_id,
              name: input.name.trim(),
              section: JSON.stringify(withFreshIds(input.section)),
              created_by: ctx.userId,
            })
            .execute();
          await audit(tx, ctx, {
            action: "saved_section.created",
            subjectType: "saved_section",
            subjectId: id,
            brandId: input.brand_id,
            changes: { name: input.name },
          });
        }),
      "A saved section with this name already exists",
    );
    return withTenant(this.db, ctx.orgId, (tx) =>
      tx.selectFrom("saved_sections").selectAll().where("id", "=", id).executeTakeFirstOrThrow(),
    );
  }

  async removeSection(ctx: TenantContext, id: string) {
    requirePermission(ctx, "content.write");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const s = await tx
        .selectFrom("saved_sections")
        .select(["brand_id", "name"])
        .where("id", "=", id)
        .executeTakeFirst();
      if (!s || !this.canSee(ctx, s.brand_id)) throw notFound("Saved section");
      await tx.deleteFrom("saved_sections").where("id", "=", id).execute();
      await audit(tx, ctx, {
        action: "saved_section.deleted",
        subjectType: "saved_section",
        subjectId: id,
        brandId: s.brand_id,
        changes: { name: s.name },
      });
    });
  }

  // ------------------------------------------------------------------ helpers

  private async issues(
    tx: Tx,
    brandId: string,
    src: { subject: string; preheader: string; document: EmailDocument },
  ) {
    const opts = await this.rendering.options(tx, brandId, src.document);
    return this.rendering.validate(src, opts);
  }

  private async setArchived(ctx: TenantContext, id: string, archived: boolean) {
    requirePermission(ctx, "content.write");
    await this.unique(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const t = await this.find(tx, ctx, id, true);
        if (!archived) await this.activeBrand(tx, t.brand_id);
        await tx
          .updateTable("email_templates")
          .set({ archived_at: archived ? new Date() : null })
          .where("id", "=", id)
          .execute();
        await audit(tx, ctx, {
          action: archived ? "email_template.archived" : "email_template.restored",
          subjectType: "email_template",
          subjectId: id,
          brandId: t.brand_id,
        });
      }),
    );
    return this.get(ctx, id);
  }

  private canSee(ctx: TenantContext, brandId: string) {
    return canAccessBrand(ctx, brandId);
  }

  private async find(tx: Tx, ctx: TenantContext, id: string, forUpdate = false) {
    let q = tx.selectFrom("email_templates").selectAll().where("id", "=", id);
    if (forUpdate) q = q.forUpdate();
    const t = await q.executeTakeFirst();
    // Templates of brands the caller cannot access behave as if they did not exist.
    if (!t || !this.canSee(ctx, t.brand_id)) throw notFound("Template");
    return t;
  }

  private async activeBrand(tx: Tx, brandId: string) {
    const brand = await tx
      .selectFrom("brands")
      .select(["archived_at", "kit"])
      .where("id", "=", brandId)
      .executeTakeFirst();
    if (!brand) throw notFound("Brand");
    if (brand.archived_at) throw new AppError("invalid_state_transition", "The brand is archived");
    return brand;
  }

  private async unique<T>(
    fn: () => Promise<T>,
    message = "A template with this name already exists",
  ): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict(message, [{ field: "name", code: "taken", message: "Choose another name" }]);
      throw err;
    }
  }
}

/** The starting document with a heading and text of its own (see TemplateInput.copy). */
function withCopy(
  doc: EmailDocument,
  copy: { heading: string; html: string },
  kit: ReturnType<typeof resolveBrandKit>,
): EmailDocument {
  for (const s of doc.sections)
    for (const c of s.columns)
      c.blocks = c.blocks
        .filter((b) => b.type !== "button" && (b.type !== "logo" || kit.logo_file_id))
        .map((b) =>
          b.type === "heading"
            ? { ...b, text: copy.heading }
            : b.type === "text"
              ? { ...b, html: copy.html }
              : b,
        );
  doc.sections = doc.sections.filter((s) => s.columns.some((c) => c.blocks.length));
  return doc;
}
