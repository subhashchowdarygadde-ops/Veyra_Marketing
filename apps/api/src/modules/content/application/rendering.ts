import {
  blocksOf,
  customFieldPath,
  resolveBrandKit,
  type EmailDocument,
} from "@veyra-marketing/content-model";
import {
  compileEmail,
  renderEmail,
  validateEmail,
  type CompileOptions,
  type EmailSource,
  type Issue,
} from "@veyra-marketing/content-model/render";
import type { Tx } from "../../../shared/db.js";
import type { PostalAddress } from "../../../shared/db-schema.js";
import { notFound } from "../../../shared/errors.js";

export interface PreparedEmail {
  issues: Issue[];
  names: { organization: string; brand: string };
  hasFooter: boolean;
  hasAddress: boolean;
  render: ((context: object) => Promise<{ subject: string; html: string; text: string }>) | null;
}

const IMAGE_TYPES = /^image\/(png|jpeg|gif|webp)$/;

/**
 * What a brand's emails are rendered with: its name, kit, footer and address, the organization's
 * custom fields as variables, and public links for the images the document uses (content module).
 */
export class EmailRendering {
  constructor(private readonly imageUrl: (fileId: string) => string) {}

  async options(tx: Tx, brandId: string, doc: EmailDocument): Promise<CompileOptions & { orgName: string }> {
    const brand = await tx
      .selectFrom("brands")
      .innerJoin("organizations", "organizations.id", "brands.organization_id")
      .select([
        "brands.name",
        "brands.kit",
        "brands.legal_footer_text",
        "brands.footer_address",
        "organizations.display_name as org_name",
      ])
      .where("brands.id", "=", brandId)
      .executeTakeFirst();
    if (!brand) throw notFound("Brand");
    const kit = resolveBrandKit(brand.kit);
    const fields = await tx
      .selectFrom("custom_field_definitions")
      .select("key")
      .where("archived_at", "is", null)
      .execute();

    const ids = new Set<string>();
    if (kit.logo_file_id) ids.add(kit.logo_file_id);
    for (const { block } of blocksOf(doc))
      if (block.type === "image" && block.file_id) ids.add(block.file_id);
    const usable = new Set<string>();
    if (ids.size) {
      const files = await tx
        .selectFrom("files")
        .select(["id", "brand_id", "status", "purpose", "mime_type"])
        .where("id", "in", [...ids])
        .execute();
      for (const f of files)
        if (
          (f.brand_id === null || f.brand_id === brandId) &&
          f.status === "uploaded" &&
          f.purpose === "asset" &&
          IMAGE_TYPES.test(f.mime_type)
        )
          usable.add(f.id);
    }
    return {
      orgName: brand.org_name,
      brand: {
        name: brand.name,
        kit,
        footer_text: brand.legal_footer_text,
        address: formatAddress(brand.footer_address as PostalAddress | null),
      },
      assetUrl: (id) => (usable.has(id) ? this.imageUrl(id) : null),
      extraVariables: fields.map((f) => customFieldPath(f.key)),
    };
  }

  validate(src: EmailSource, opts: CompileOptions): Issue[] {
    return validateEmail(src, opts);
  }

  /**
   * Compiles an email once to render it for many people (campaigns): the issues, whether it carries
   * the unsubscribe footer and the brand's postal address, and a render function, which is null
   * when the email cannot be compiled.
   */
  async prepare(tx: Tx, brandId: string, src: EmailSource): Promise<PreparedEmail> {
    const opts = await this.options(tx, brandId, src.document);
    const issues = validateEmail(src, opts);
    const hasFooter = [...blocksOf(src.document)].some(({ block }) => block.type === "footer");
    const base = {
      issues,
      names: { organization: opts.orgName, brand: opts.brand.name },
      hasFooter,
      hasAddress: Boolean(opts.brand.address),
    };
    if (issues.length) return { ...base, render: null };
    try {
      const compiled = await compileEmail(src, opts);
      return { ...base, render: (context: object) => renderEmail(compiled, context) };
    } catch (err) {
      return {
        ...base,
        issues: [{ path: "document", message: `The email could not be rendered: ${(err as Error).message}` }],
        render: null,
      };
    }
  }

  /** HTML, text and subject for one context. Null with issues when the email cannot be rendered. */
  async render(src: EmailSource, opts: CompileOptions, context: object) {
    const issues = validateEmail(src, opts);
    // Personalization errors stop rendering; other problems (an empty link) still show a preview.
    if (issues.some((i) => i.message.startsWith("Personalization error"))) return { issues, rendered: null };
    try {
      const compiled = await compileEmail(src, opts);
      return { issues, rendered: await renderEmail(compiled, context) };
    } catch (err) {
      return {
        issues: [
          ...issues,
          { path: "document", message: `The email could not be rendered: ${(err as Error).message}` },
        ],
        rendered: null,
      };
    }
  }
}

export function formatAddress(a: PostalAddress | null): string | null {
  if (!a) return null;
  const locality = [a.city, a.region, a.postal_code].filter(Boolean).join(" ");
  return [...a.lines, locality, a.country].filter(Boolean).join(", ");
}
