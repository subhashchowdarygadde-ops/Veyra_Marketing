import { z } from "zod";

/**
 * The block document (ADR-0009): settings, then sections of 1 to 4 columns holding blocks. The same
 * structure serves emails now and landing pages later (per-target block availability). Authors'
 * strings may hold Liquid ({{ … }} and {% … %}); personalization.ts checks it.
 *
 * Schema version 1. A change that old documents cannot satisfy bumps the version and adds a
 * migration in migrate.ts; documents are stored with their version.
 */
export const SCHEMA_VERSION = 1;

export const LIMITS = {
  sections: 40,
  columns: 4,
  blocksPerColumn: 30,
  text: 20_000,
  html: 50_000,
  short: 500,
  url: 2_000,
} as const;

const Color = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a colour like #1a2b3c");
const Id = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
const Align = z.enum(["left", "center", "right"]);
const Short = z.string().max(LIMITS.short);
/** A link: https, http, mailto or tel, or a single Liquid link variable such as {{ unsubscribe_url }}. */
const Url = z.string().max(LIMITS.url);

export const FONT_STACKS = {
  system: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
  arial: "Arial, Helvetica, sans-serif",
  georgia: "Georgia, 'Times New Roman', serif",
  verdana: "Verdana, Geneva, sans-serif",
  trebuchet: "'Trebuchet MS', Helvetica, sans-serif",
  courier: "'Courier New', Courier, monospace",
} as const;
export type FontKey = keyof typeof FONT_STACKS;
const Font = z.enum(Object.keys(FONT_STACKS) as [FontKey, ...FontKey[]]);

const base = { id: Id };

export const HeadingBlock = z
  .object({
    ...base,
    type: z.literal("heading"),
    text: Short,
    level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    align: Align,
    color: Color.nullable().optional(),
  })
  .strict();

/** Rich text: paragraphs, line breaks, bold, italic, underline, links and lists (sanitised). */
export const TextBlock = z
  .object({ ...base, type: z.literal("text"), html: z.string().max(LIMITS.text), align: Align })
  .strict();

export const ButtonBlock = z
  .object({
    ...base,
    type: z.literal("button"),
    label: Short,
    url: Url,
    align: Align,
    background_color: Color.nullable().optional(),
    text_color: Color.nullable().optional(),
    full_width: z.boolean().optional(),
  })
  .strict();

export const ImageBlock = z
  .object({
    ...base,
    type: z.literal("image"),
    /** An uploaded image (files with purpose "asset"), or an https address. */
    file_id: z.uuid().nullable().optional(),
    src: z.string().max(LIMITS.url).nullable().optional(),
    alt: Short,
    width: z.number().int().min(20).max(800).nullable().optional(),
    url: Url.nullable().optional(),
    align: Align,
  })
  .strict();

/** The brand kit's logo. */
export const LogoBlock = z
  .object({
    ...base,
    type: z.literal("logo"),
    width: z.number().int().min(20).max(600),
    align: Align,
    url: Url.nullable().optional(),
  })
  .strict();

/** The brand kit's social links, as a row of text links (no remote icons, so nothing to track). */
export const SocialBlock = z.object({ ...base, type: z.literal("social"), align: Align }).strict();

export const DividerBlock = z
  .object({
    ...base,
    type: z.literal("divider"),
    color: Color.nullable().optional(),
    thickness: z.number().int().min(1).max(10),
  })
  .strict();

export const SpacerBlock = z
  .object({ ...base, type: z.literal("spacer"), height: z.number().int().min(4).max(200) })
  .strict();

/** Custom HTML, sanitised against an allow-list (no scripts, styles blocks, forms or event handlers). */
export const HtmlBlock = z
  .object({ ...base, type: z.literal("html"), html: z.string().max(LIMITS.html) })
  .strict();

/**
 * The brand's legal footer, postal address, and the unsubscribe and preference links. Marketing
 * emails must include one (the campaign readiness check enforces it).
 */
export const FooterBlock = z
  .object({ ...base, type: z.literal("footer"), text: Short.nullable().optional(), align: Align })
  .strict();

/** A published form, shown in place (landing pages only; emails cannot hold forms). */
export const FormBlock = z
  .object({ ...base, type: z.literal("form"), form_id: z.uuid().nullable(), align: Align })
  .strict();

export const Block = z.discriminatedUnion("type", [
  HeadingBlock,
  TextBlock,
  ButtonBlock,
  ImageBlock,
  LogoBlock,
  SocialBlock,
  DividerBlock,
  SpacerBlock,
  HtmlBlock,
  FooterBlock,
  FormBlock,
]);
export type Block = z.infer<typeof Block>;
export type BlockType = Block["type"];
export const BLOCK_TYPES = Block.options.map((o) => o.shape.type.value) as BlockType[];

/** What a document is for. The same blocks serve both, except where BLOCK_TARGETS says otherwise. */
export type ContentTarget = "email" | "page";
/**
 * Where each block can be used: the unsubscribe footer belongs to emails, forms to landing pages.
 * Validation reports a block used in the wrong place as an issue.
 */
export const BLOCK_TARGETS: Record<BlockType, readonly ContentTarget[]> = {
  heading: ["email", "page"],
  text: ["email", "page"],
  button: ["email", "page"],
  image: ["email", "page"],
  logo: ["email", "page"],
  social: ["email", "page"],
  divider: ["email", "page"],
  spacer: ["email", "page"],
  html: ["email", "page"],
  footer: ["email"],
  form: ["page"],
};

export const Column = z.object({ id: Id, blocks: z.array(Block).max(LIMITS.blocksPerColumn) }).strict();
export type Column = z.infer<typeof Column>;

export const Section = z
  .object({
    id: Id,
    background_color: Color.nullable().optional(),
    padding: z.number().int().min(0).max(80),
    /** Narrow screens stack the columns. */
    columns: z.array(Column).min(1).max(LIMITS.columns),
  })
  .strict();
export type Section = z.infer<typeof Section>;

export const DocumentSettings = z
  .object({
    width: z.number().int().min(480).max(800),
    background_color: Color,
    content_background_color: Color,
    text_color: Color,
    link_color: Color,
    font: Font,
  })
  .strict();
export type DocumentSettings = z.infer<typeof DocumentSettings>;

export const EmailDocument = z
  .object({
    schema_version: z.literal(SCHEMA_VERSION),
    settings: DocumentSettings,
    sections: z.array(Section).max(LIMITS.sections),
  })
  .strict();
export type EmailDocument = z.infer<typeof EmailDocument>;

/** Landing pages: the same document with a wider content area (up to 1200 px). */
export const PageDocument = EmailDocument.extend({
  settings: DocumentSettings.extend({ width: z.number().int().min(480).max(1200) }),
}).strict();
export type PageDocument = z.infer<typeof PageDocument>;

/** Brand kit basics (brands.kit): used for the logo block, footer and default colours. */
export const SOCIAL_NETWORKS = {
  website: "Website",
  facebook: "Facebook",
  instagram: "Instagram",
  linkedin: "LinkedIn",
  x: "X",
  youtube: "YouTube",
  tiktok: "TikTok",
  whatsapp: "WhatsApp",
} as const;
export type SocialNetwork = keyof typeof SOCIAL_NETWORKS;
export const SocialLink = z
  .object({
    network: z.enum(Object.keys(SOCIAL_NETWORKS) as [SocialNetwork, ...SocialNetwork[]]),
    url: z
      .string()
      .max(LIMITS.url)
      .regex(/^https:\/\/[^\s"'<>]+$/, "Use a full https:// address"),
  })
  .strict();

export const BrandKit = z
  .object({
    logo_file_id: z.uuid().nullable(),
    social_links: z.array(SocialLink).max(8),
    primary_color: Color,
    text_color: Color,
    background_color: Color,
    font: Font,
  })
  .strict();
export type BrandKit = z.infer<typeof BrandKit>;

export const DEFAULT_BRAND_KIT: BrandKit = {
  logo_file_id: null,
  social_links: [],
  primary_color: "#4f46e5",
  text_color: "#1f2937",
  background_color: "#f3f4f6",
  font: "system",
};

/** A stored kit (possibly partial or from an older version) with defaults for anything missing or invalid. */
export function resolveBrandKit(stored: unknown): BrandKit {
  const raw = stored && typeof stored === "object" ? (stored as Record<string, unknown>) : {};
  const out: Record<string, unknown> = { ...DEFAULT_BRAND_KIT };
  for (const [key, schema] of Object.entries(BrandKit.shape))
    if (key in raw && schema.safeParse(raw[key]).success) out[key] = raw[key];
  return out as BrandKit;
}

let counter = 0;
/** A short id for a new section, column or block (unique within a document). */
export function newBlockId(prefix = "b"): string {
  counter = (counter + 1) % 1_000_000;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** A new block of a type with sensible defaults. */
export function defaultBlock(type: BlockType, kit: BrandKit = DEFAULT_BRAND_KIT): Block {
  const id = newBlockId();
  switch (type) {
    case "heading":
      return { id, type, text: "Your headline", level: 1, align: "left" };
    case "text":
      return {
        id,
        type,
        html: '<p>Hi {{ contact.first_name | default: "there" }},</p><p>Write your message here.</p>',
        align: "left",
      };
    case "button":
      return {
        id,
        type,
        label: "Learn more",
        url: "https://",
        align: "left",
        background_color: kit.primary_color,
        text_color: "#ffffff",
      };
    case "image":
      return { id, type, file_id: null, src: null, alt: "", width: null, url: null, align: "center" };
    case "logo":
      return { id, type, width: 160, align: "center", url: null };
    case "social":
      return { id, type, align: "center" };
    case "divider":
      return { id, type, color: "#e5e7eb", thickness: 1 };
    case "spacer":
      return { id, type, height: 24 };
    case "html":
      return { id, type, html: "<p>Custom HTML</p>" };
    case "footer":
      return { id, type, text: null, align: "center" };
    case "form":
      return { id, type, form_id: null, align: "center" };
  }
}

export function newSection(columns = 1, blocks: Block[] = []): Section {
  return {
    id: newBlockId("s"),
    padding: 16,
    columns: Array.from({ length: columns }, (_, i) => ({
      id: newBlockId("c"),
      blocks: i === 0 ? blocks : [],
    })),
  };
}

/** A starting document: logo, heading, text, button and footer, in the brand's colours. */
export function starterDocument(kit: BrandKit = DEFAULT_BRAND_KIT): EmailDocument {
  return {
    schema_version: SCHEMA_VERSION,
    settings: {
      width: 600,
      background_color: kit.background_color,
      content_background_color: "#ffffff",
      text_color: kit.text_color,
      link_color: kit.primary_color,
      font: kit.font,
    },
    sections: [
      newSection(1, [defaultBlock("logo", kit)]),
      newSection(1, [defaultBlock("heading", kit), defaultBlock("text", kit), defaultBlock("button", kit)]),
      newSection(1, [defaultBlock("footer", kit)]),
    ],
  };
}

/** A starting landing page: the logo, a headline with text, and a form. */
export function starterPage(kit: BrandKit = DEFAULT_BRAND_KIT): PageDocument {
  return {
    schema_version: SCHEMA_VERSION,
    settings: {
      width: 960,
      background_color: "#ffffff",
      content_background_color: "#ffffff",
      text_color: kit.text_color,
      link_color: kit.primary_color,
      font: kit.font,
    },
    sections: [
      // The logo only when the brand has one, so a new page has nothing to fix but its form.
      ...(kit.logo_file_id ? [newSection(1, [defaultBlock("logo", kit)])] : []),
      newSection(1, [
        { ...defaultBlock("heading", kit), text: "A clear promise in one line" } as Block,
        {
          ...defaultBlock("text", kit),
          html: "<p>Say who this is for and what they get. Keep it short: two or three sentences.</p>",
        } as Block,
      ]),
      newSection(1, [defaultBlock("form", kit)]),
    ],
  };
}

/** Every block of a document, with where it is. */
export function* blocksOf(doc: EmailDocument | PageDocument): Generator<{ block: Block; path: string }> {
  for (const [si, s] of doc.sections.entries())
    for (const [ci, c] of s.columns.entries())
      for (const [bi, b] of c.blocks.entries())
        yield { block: b, path: `sections.${si}.columns.${ci}.blocks.${bi}` };
}

/** Gives every section, column and block a fresh id (for a pasted saved block or a duplicate). */
export function withFreshIds<T extends Block | Section>(x: T): T {
  const copy = structuredClone(x) as T;
  if ("columns" in copy) {
    copy.id = newBlockId("s");
    for (const c of copy.columns) {
      c.id = newBlockId("c");
      c.blocks = c.blocks.map((b) => ({ ...b, id: newBlockId() }));
    }
  } else copy.id = newBlockId();
  return copy;
}
