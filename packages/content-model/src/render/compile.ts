import { convert } from "html-to-text";
import mjml2html from "mjml";
import {
  FONT_STACKS,
  SOCIAL_NETWORKS,
  blocksOf,
  type Block,
  type BrandKit,
  type EmailDocument,
  type Section,
} from "../document.js";
import { VARIABLES } from "../variables.js";
import { checkLiquid, isLinkVariable, renderLiquid } from "./liquid.js";
import { escapeHtml, linksIn, sanitizeCustomHtml, sanitizeText } from "./sanitize.js";

/**
 * Email rendering (ADR-0009): document → MJML → HTML, plus a plain-text part. Compiling happens once
 * per content version and keeps the authors' Liquid in place; rendering for one person runs only
 * Liquid over the compiled parts, with HTML escaping in the HTML part.
 */
export interface EmailSource {
  subject: string;
  preheader: string;
  document: EmailDocument;
}

export interface BrandInfo {
  name: string;
  kit: BrandKit;
  /** Legal footer text and the postal address on one line; null when the brand has none. */
  footer_text: string | null;
  address: string | null;
}

export interface CompileOptions {
  brand: BrandInfo;
  /** Public address of an uploaded image, or null when the file is not a usable image. */
  assetUrl: (fileId: string) => string | null;
  /** The organization's custom fields, as contact.attributes.<key>. */
  extraVariables?: readonly string[];
}

export interface CompiledEmail {
  subject: string;
  html: string;
  text: string;
}

export interface Issue {
  path: string;
  message: string;
}

const LINK = /^(https?:\/\/[^\s/"'<>]+[^\s"'<>]*|mailto:[^\s"'<>]+|tel:\+?[0-9][0-9 -]{2,30})$/i;

/** Problems that stop an email from being saved or sent, by path, in reading order. */
export function validateEmail(src: EmailSource, opts: CompileOptions): Issue[] {
  const issues: Issue[] = [];
  const extra = opts.extraVariables ?? [];
  const liquid = (path: string, s: string | null | undefined) => {
    if (s) for (const i of checkLiquid(s, extra)) issues.push({ path, message: i.message });
  };
  const link = (path: string, url: string | null | undefined, required: boolean) => {
    const u = (url ?? "").trim();
    if (!u) {
      if (required) issues.push({ path, message: "Enter a link" });
      return;
    }
    if (isLinkVariable(u)) return;
    if (!LINK.test(u)) {
      issues.push({ path, message: "Use a full address starting with https://, or mailto: or tel:" });
      return;
    }
    liquid(path, u);
  };
  const links = (path: string, html: string) => {
    for (const href of linksIn(html)) link(path, href, true);
    if (/href\s*=\s*["']?\s*(javascript|data|vbscript):/i.test(html))
      issues.push({ path, message: "Links can only be https, http, mailto or tel addresses" });
  };

  if (!src.subject.trim()) issues.push({ path: "subject", message: "Enter a subject line" });
  if (src.subject.length > 200) issues.push({ path: "subject", message: "Use up to 200 characters" });
  liquid("subject", src.subject);
  if (src.preheader.length > 200) issues.push({ path: "preheader", message: "Use up to 200 characters" });
  liquid("preheader", src.preheader);

  const ids = new Set<string>();
  const seen = (id: string, path: string) => {
    if (ids.has(id)) issues.push({ path, message: "Duplicate id" });
    ids.add(id);
  };
  for (const [si, s] of src.document.sections.entries()) {
    seen(s.id, `document.sections.${si}`);
    for (const [ci, c] of s.columns.entries()) seen(c.id, `document.sections.${si}.columns.${ci}`);
  }
  for (const { block: b, path: p } of blocksOf(src.document)) {
    const path = `document.${p}`;
    seen(b.id, path);
    switch (b.type) {
      case "heading":
        if (!b.text.trim()) issues.push({ path, message: "Enter the heading text" });
        liquid(path, b.text);
        break;
      case "text":
        liquid(path, b.html);
        links(path, b.html);
        break;
      case "button":
        if (!b.label.trim()) issues.push({ path, message: "Enter the button text" });
        liquid(path, b.label);
        link(path, b.url, true);
        break;
      case "image":
        if (b.file_id) {
          if (!opts.assetUrl(b.file_id)) issues.push({ path, message: "The image file was not found" });
        } else if (!b.src || !/^https:\/\/[^\s"'<>]+$/.test(b.src))
          issues.push({ path, message: "Upload an image or enter an https address" });
        liquid(path, b.alt);
        link(path, b.url, false);
        break;
      case "logo":
        if (!opts.brand.kit.logo_file_id || !opts.assetUrl(opts.brand.kit.logo_file_id))
          issues.push({ path, message: "Add a logo to the brand kit first" });
        link(path, b.url, false);
        break;
      case "social":
        if (opts.brand.kit.social_links.length === 0)
          issues.push({ path, message: "Add social links to the brand kit first" });
        break;
      case "html":
        liquid(path, b.html);
        links(path, b.html);
        break;
      case "footer":
        liquid(path, b.text);
        break;
      case "form":
        issues.push({ path, message: "Forms can be used on landing pages only" });
        break;
      case "divider":
      case "spacer":
        break;
    }
  }
  return issues;
}

/** Keeps Liquid out of reach of sanitising, MJML and text conversion, then puts it back. */
class Protector {
  private readonly parts: string[] = [];
  protect = (s: string) =>
    s.replace(/\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/g, (m) => `VQ9TOK${this.parts.push(m) - 1}Z`);
  restore = (s: string) => s.replace(/VQ9TOK(\d+)Z/g, (_, n: string) => this.parts[Number(n)] ?? "");
}

const attr = (s: string) => escapeHtml(s);
const HEADING_SIZE = { 1: 28, 2: 22, 3: 18 } as const;

/** Compiles an email whose validateEmail issues are empty. */
export async function compileEmail(src: EmailSource, opts: CompileOptions): Promise<CompiledEmail> {
  const t = new Protector();
  const { settings } = src.document;
  const text = (s: string) => escapeHtml(t.protect(s));
  const url = (s: string) => attr(t.protect(s.trim()));

  const block = (b: Block): string => {
    switch (b.type) {
      case "heading":
        return `<mj-text align="${b.align}" font-size="${HEADING_SIZE[b.level]}px" font-weight="700" line-height="1.3"${
          b.color ? ` color="${b.color}"` : ""
        }><h${b.level} style="margin:0;font-size:inherit;font-weight:inherit">${text(b.text)}</h${b.level}></mj-text>`;
      case "text":
        return `<mj-text align="${b.align}">${sanitizeText(t.protect(b.html))}</mj-text>`;
      case "button":
        return `<mj-button href="${url(b.url)}" align="${b.align}" background-color="${
          b.background_color ?? opts.brand.kit.primary_color
        }" color="${b.text_color ?? "#ffffff"}"${b.full_width ? ' width="100%"' : ""}>${text(b.label)}</mj-button>`;
      case "image": {
        const src = b.file_id ? opts.assetUrl(b.file_id) : b.src;
        if (!src) return "";
        return `<mj-image src="${attr(src)}" alt="${text(b.alt)}" align="${b.align}"${
          b.width ? ` width="${b.width}px"` : ""
        }${b.url ? ` href="${url(b.url)}"` : ""} />`;
      }
      case "logo": {
        const id = opts.brand.kit.logo_file_id;
        const src = id ? opts.assetUrl(id) : null;
        if (!src) return "";
        return `<mj-image src="${attr(src)}" alt="${attr(opts.brand.name)}" width="${b.width}px" align="${b.align}"${
          b.url ? ` href="${url(b.url)}"` : ""
        } />`;
      }
      case "social": {
        const links = opts.brand.kit.social_links
          .map(
            (l) =>
              `<a href="${attr(l.url)}" style="color:${opts.brand.kit.primary_color}">${SOCIAL_NETWORKS[l.network]}</a>`,
          )
          .join(" &middot; ");
        return links ? `<mj-text align="${b.align}" font-size="13px">${links}</mj-text>` : "";
      }
      case "divider":
        return `<mj-divider border-color="${b.color ?? "#e5e7eb"}" border-width="${b.thickness}px" />`;
      case "spacer":
        return `<mj-spacer height="${b.height}px" />`;
      case "html":
        return `<mj-text>${sanitizeCustomHtml(t.protect(b.html))}</mj-text>`;
      case "footer": {
        const lines = [
          b.text ? escapeHtml(t.protect(b.text)) : null,
          opts.brand.footer_text ? escapeHtml(opts.brand.footer_text) : null,
          opts.brand.address ? escapeHtml(opts.brand.address) : null,
          `<a href="${t.protect("{{ unsubscribe_url }}")}">Unsubscribe</a> &middot; <a href="${t.protect(
            "{{ preferences_url }}",
          )}">Manage preferences</a>`,
        ].filter(Boolean);
        return `<mj-text align="${b.align}" font-size="12px" color="#6b7280">${lines.join("<br />")}</mj-text>`;
      }
      case "form":
        return "";
    }
  };

  const section = (s: Section) =>
    `<mj-section background-color="${s.background_color ?? settings.content_background_color}" padding="${
      s.padding
    }px 0">${s.columns
      .map((c) => `<mj-column>${c.blocks.map(block).join("")}</mj-column>`)
      .join("")}</mj-section>`;

  const source = `<mjml>
<mj-head>
<mj-title>${text(src.subject)}</mj-title>
${src.preheader.trim() ? `<mj-preview>${text(src.preheader)}</mj-preview>` : ""}
<mj-attributes>
<mj-all font-family="${attr(FONT_STACKS[settings.font])}" />
<mj-text color="${settings.text_color}" font-size="16px" line-height="1.5" padding="8px 24px" />
<mj-button font-size="16px" font-weight="600" border-radius="6px" inner-padding="12px 24px" padding="12px 24px" />
<mj-image padding="8px 24px" />
<mj-divider padding="12px 24px" />
</mj-attributes>
<mj-style>a { color: ${settings.link_color}; }</mj-style>
</mj-head>
<mj-body background-color="${settings.background_color}" width="${settings.width}px">
${src.document.sections.map(section).join("\n")}
</mj-body>
</mjml>`;

  const result = await mjml2html(source, { validationLevel: "soft", keepComments: false });
  const html = result.html;
  const plain = convert(html.replace(/<div style="display:none;[^"]*">[\s\S]*?<\/div>/, ""), {
    wordwrap: 78,
    selectors: [
      { selector: "img", format: "skip" },
      { selector: "a", options: { hideLinkHrefIfSameAsText: true } },
      { selector: "h1", options: { uppercase: false } },
      { selector: "h2", options: { uppercase: false } },
      { selector: "h3", options: { uppercase: false } },
    ],
  });
  return { subject: t.restore(src.subject), html: t.restore(html), text: t.restore(plain) };
}

/** The values a template can read for one person. Nothing else is in a rendering context. */
export interface PersonalizationInput {
  contact: {
    first_name?: string | null;
    last_name?: string | null;
    email?: string | null;
    phone?: string | null;
    company_name?: string | null;
    job_title?: string | null;
    city?: string | null;
    region?: string | null;
    country?: string | null;
    attributes?: Record<string, unknown>;
  };
  organization_name: string;
  brand_name: string;
  unsubscribe_url: string;
  preferences_url: string;
}

export function personalizationContext(i: PersonalizationInput) {
  const c = i.contact;
  const v = (x: string | null | undefined) => x ?? null;
  return {
    contact: {
      first_name: v(c.first_name),
      last_name: v(c.last_name),
      email: v(c.email),
      phone: v(c.phone),
      company_name: v(c.company_name),
      job_title: v(c.job_title),
      city: v(c.city),
      region: v(c.region),
      country: v(c.country),
      attributes: { ...(c.attributes ?? {}) },
    },
    organization: { name: i.organization_name },
    brand: { name: i.brand_name },
    unsubscribe_url: i.unsubscribe_url,
    preferences_url: i.preferences_url,
  };
}

/** A context made of the sample values, for previews without a contact. */
export function sampleContext(
  names: { organization: string; brand: string },
  attributes: Record<string, unknown> = {},
) {
  const s = (path: string) => VARIABLES.find((x) => x.path === path)!.sample;
  return personalizationContext({
    contact: {
      first_name: s("contact.first_name"),
      last_name: s("contact.last_name"),
      email: s("contact.email"),
      phone: s("contact.phone"),
      company_name: s("contact.company_name"),
      job_title: s("contact.job_title"),
      city: s("contact.city"),
      region: s("contact.region"),
      country: s("contact.country"),
      attributes,
    },
    organization_name: names.organization,
    brand_name: names.brand,
    unsubscribe_url: s("unsubscribe_url"),
    preferences_url: s("preferences_url"),
  });
}

/** Renders a compiled email for one person. */
export async function renderEmail(compiled: CompiledEmail, context: object) {
  const [subject, html, text] = await Promise.all([
    renderLiquid(compiled.subject, context, { escape: false }),
    renderLiquid(compiled.html, context, { escape: true }),
    renderLiquid(compiled.text, context, { escape: false }),
  ]);
  return { subject: subject.replace(/\s+/g, " ").trim(), html, text };
}
