import {
  BLOCK_TARGETS,
  FONT_STACKS,
  SOCIAL_NETWORKS,
  blocksOf,
  type Block,
  type PageDocument,
  type Section,
} from "../document.js";
import type { BrandInfo, Issue } from "./compile.js";
import { escapeHtml, linksIn, sanitizeCustomHtml, sanitizeText } from "./sanitize.js";

/**
 * Landing page rendering (LP-01, ADR-0009): the block document → one HTML fragment with its own
 * scoped styles, rendered once when a page is published and served as it is. Pages are seen by
 * anonymous visitors, so there is no personalization: Liquid in a page is reported as an issue and
 * printed as text. Author HTML goes through the same allow-lists as emails (no scripts, no event
 * handlers, no forms), and forms are placeholders the public page fills with the real form.
 */
export interface PageOptions {
  brand: BrandInfo;
  /** Public address of an uploaded image, or null when the file is not a usable image. */
  assetUrl: (fileId: string) => string | null;
  /** The public key of a published form of the page's brand, or null. */
  formKey: (formId: string) => string | null;
}

export interface PageSeo {
  title: string;
  description: string;
}

export interface RenderedPage {
  /** Body fragment, styles included; safe to insert as HTML. */
  html: string;
  /** Public keys of the forms on the page, in order. */
  forms: string[];
}

const LINK = /^(https?:\/\/[^\s/"'<>]+[^\s"'<>]*|mailto:[^\s"'<>]+|tel:\+?[0-9][0-9 -]{2,30})$/i;
const LIQUID = /\{\{|\{%/;

/** Problems that stop a page from being published, by path, in reading order. */
export function validatePage(doc: PageDocument, seo: PageSeo, opts: PageOptions): Issue[] {
  const issues: Issue[] = [];
  const noLiquid = (path: string, s: string | null | undefined) => {
    if (s && LIQUID.test(s))
      issues.push({ path, message: "Personalization isn't available on landing pages: remove {{ … }}" });
  };
  const link = (path: string, url: string | null | undefined, required: boolean) => {
    const u = (url ?? "").trim();
    if (!u) {
      if (required) issues.push({ path, message: "Enter a link" });
      return;
    }
    if (!LINK.test(u))
      issues.push({ path, message: "Use a full address starting with https://, or mailto: or tel:" });
  };
  const links = (path: string, html: string) => {
    for (const href of linksIn(sanitizeCustomHtml(html))) link(path, href, true);
    if (/href\s*=\s*["']?\s*(javascript|data|vbscript):/i.test(html))
      issues.push({ path, message: "Links can only be https, http, mailto or tel addresses" });
  };

  if (!seo.title.trim()) issues.push({ path: "title", message: "Enter a page title for search engines" });
  if (seo.title.length > 70) issues.push({ path: "title", message: "Use up to 70 characters" });
  if (seo.description.length > 300) issues.push({ path: "description", message: "Use up to 300 characters" });

  const ids = new Set<string>();
  const seen = (id: string, path: string) => {
    if (ids.has(id)) issues.push({ path, message: "Duplicate id" });
    ids.add(id);
  };
  for (const [si, s] of doc.sections.entries()) {
    seen(s.id, `document.sections.${si}`);
    for (const [ci, c] of s.columns.entries()) seen(c.id, `document.sections.${si}.columns.${ci}`);
  }
  let blocks = 0;
  for (const { block: b, path: p } of blocksOf(doc)) {
    const path = `document.${p}`;
    blocks++;
    seen(b.id, path);
    if (!BLOCK_TARGETS[b.type].includes("page")) {
      issues.push({ path, message: "This block is for emails only" });
      continue;
    }
    switch (b.type) {
      case "heading":
        if (!b.text.trim()) issues.push({ path, message: "Enter the heading text" });
        noLiquid(path, b.text);
        break;
      case "text":
        noLiquid(path, b.html);
        links(path, b.html);
        break;
      case "button":
        if (!b.label.trim()) issues.push({ path, message: "Enter the button text" });
        noLiquid(path, b.label);
        link(path, b.url, true);
        break;
      case "image":
        if (b.file_id) {
          if (!opts.assetUrl(b.file_id)) issues.push({ path, message: "The image file was not found" });
        } else if (!b.src || !/^https:\/\/[^\s"'<>]+$/.test(b.src))
          issues.push({ path, message: "Upload an image or enter an https address" });
        if (!b.alt.trim()) issues.push({ path, message: "Describe the image for people who can't see it" });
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
        noLiquid(path, b.html);
        links(path, b.html);
        break;
      case "form":
        if (!b.form_id) issues.push({ path, message: "Choose a form" });
        else if (!opts.formKey(b.form_id))
          issues.push({ path, message: "Publish the form first (it must belong to this page's brand)" });
        break;
      case "divider":
      case "spacer":
      case "footer":
        break;
    }
  }
  if (blocks === 0) issues.push({ path: "document", message: "Add some content to the page" });
  return issues;
}

const HEADING_SIZE = { 1: 40, 2: 30, 3: 22 } as const;
const attr = (s: string) => escapeHtml(s);
/** Only plain #rrggbb colours reach the style sheet (the schema checks them; this is a second guard). */
const color = (c: string | null | undefined, fallback: string) =>
  c && /^#[0-9a-f]{6}$/i.test(c) ? c : fallback;

/** Renders a page whose validatePage issues are empty (with issues it still renders, for previews). */
export function renderPage(doc: PageDocument, opts: PageOptions): RenderedPage {
  const { settings } = doc;
  const forms: string[] = [];
  // Only allowed link forms reach an href, even in a preview of a page with issues.
  const href = (u: string) => (LINK.test(u.trim()) ? attr(u.trim()) : "#");
  const textAlign = (a: string) => `text-align:${a === "center" || a === "right" ? a : "left"}`;

  const block = (b: Block): string => {
    switch (b.type) {
      case "heading":
        return `<h${b.level} class="vp-h vp-h${b.level}" style="${textAlign(b.align)}${
          b.color ? `;color:${color(b.color, settings.text_color)}` : ""
        }">${escapeHtml(b.text)}</h${b.level}>`;
      case "text":
        return `<div class="vp-text" style="${textAlign(b.align)}">${sanitizeText(b.html)}</div>`;
      case "button": {
        const bg = color(b.background_color, opts.brand.kit.primary_color);
        const fg = color(b.text_color, "#ffffff");
        return `<p class="vp-btn-row" style="${textAlign(b.align)}"><a class="vp-btn${
          b.full_width ? " vp-btn-full" : ""
        }" href="${href(b.url)}" style="background:${bg};color:${fg}">${escapeHtml(b.label)}</a></p>`;
      }
      case "image": {
        const src = b.file_id ? opts.assetUrl(b.file_id) : b.src;
        if (!src || !/^https?:\/\//i.test(src)) return "";
        const img = `<img src="${attr(src)}" alt="${attr(b.alt)}"${
          b.width ? ` width="${b.width}"` : ""
        } loading="lazy" />`;
        return `<p class="vp-img" style="${textAlign(b.align)}">${b.url ? `<a href="${href(b.url)}">${img}</a>` : img}</p>`;
      }
      case "logo": {
        const id = opts.brand.kit.logo_file_id;
        const src = id ? opts.assetUrl(id) : null;
        if (!src) return "";
        const img = `<img src="${attr(src)}" alt="${attr(opts.brand.name)}" width="${b.width}" />`;
        return `<p class="vp-img" style="${textAlign(b.align)}">${b.url ? `<a href="${href(b.url)}">${img}</a>` : img}</p>`;
      }
      case "social": {
        const links = opts.brand.kit.social_links
          .map(
            (l) =>
              `<a href="${href(l.url)}" style="color:${color(null, opts.brand.kit.primary_color)}" rel="noopener">${SOCIAL_NETWORKS[l.network]}</a>`,
          )
          .join(" &middot; ");
        return links ? `<p style="${textAlign(b.align)}">${links}</p>` : "";
      }
      case "divider":
        return `<hr class="vp-hr" style="border-top:${b.thickness}px solid ${color(b.color, "#e5e7eb")}" />`;
      case "spacer":
        return `<div aria-hidden="true" style="height:${b.height}px"></div>`;
      case "html":
        return `<div class="vp-html">${sanitizeCustomHtml(b.html)}</div>`;
      case "form": {
        const key = b.form_id ? opts.formKey(b.form_id) : null;
        if (!key) return "";
        forms.push(key);
        return `<div class="vp-form" style="${textAlign(b.align)}" data-veyra-form="${attr(key)}"></div>`;
      }
      case "footer":
        return "";
    }
  };

  const section = (s: Section) =>
    `<section class="vp-section" style="background:${color(
      s.background_color,
      settings.content_background_color,
    )};padding:${s.padding}px 0"><div class="vp-row vp-cols-${s.columns.length}">${s.columns
      .map((c) => `<div class="vp-col">${c.blocks.map(block).join("")}</div>`)
      .join("")}</div></section>`;

  const link = color(settings.link_color, "#4f46e5");
  const css = `.vp-page{background:${color(settings.background_color, "#ffffff")};color:${color(
    settings.text_color,
    "#1f2937",
  )};font-family:${FONT_STACKS[settings.font]};font-size:18px;line-height:1.6;min-height:100vh}
.vp-page a{color:${link}}
.vp-row{max-width:${settings.width}px;margin:0 auto;padding:0 24px;display:flex;gap:32px;box-sizing:border-box}
.vp-col{flex:1 1 0;min-width:0}
.vp-h{margin:0 0 16px;line-height:1.2;font-weight:700}.vp-h1{font-size:${HEADING_SIZE[1]}px}.vp-h2{font-size:${HEADING_SIZE[2]}px}.vp-h3{font-size:${HEADING_SIZE[3]}px}
.vp-text p{margin:0 0 16px}
.vp-btn-row{margin:16px 0}.vp-btn{display:inline-block;padding:14px 28px;border-radius:8px;font-weight:600;text-decoration:none}.vp-btn-full{display:block;text-align:center}
.vp-img{margin:16px 0}.vp-img img{max-width:100%;height:auto}
.vp-hr{border:0;margin:24px 0}
.vp-form{margin:16px 0}.vp-form>*{text-align:left;margin-left:auto;margin-right:auto;max-width:560px}
@media (max-width:640px){.vp-row{flex-direction:column;gap:0}.vp-h1{font-size:30px}.vp-h2{font-size:24px}}`;

  return {
    html: `<style>${css}</style><div class="vp-page">${doc.sections.map(section).join("")}</div>`,
    forms,
  };
}
