import sanitizeHtml from "sanitize-html";

/**
 * Allow-lists for author HTML (ADR-0009, SECURITY.md T5): nothing that runs (scripts, event
 * handlers, javascript: links), loads other pages (iframes, objects, forms) or restyles the whole
 * email (style blocks). Links may be https, http, mailto or tel.
 */
const SCHEMES = ["https", "http", "mailto", "tel"];

const TEXT: sanitizeHtml.IOptions = {
  allowedTags: ["p", "br", "strong", "b", "em", "i", "u", "a", "ul", "ol", "li"],
  allowedAttributes: { a: ["href", "title"] },
  allowedSchemes: SCHEMES,
  allowProtocolRelative: false,
  disallowedTagsMode: "discard",
};

const STYLE_VALUE = /^[#(),.%\w\s'"-]{1,200}$/;
const STYLES = Object.fromEntries(
  [
    "color",
    "background-color",
    "font-size",
    "font-weight",
    "font-style",
    "font-family",
    "line-height",
    "text-align",
    "text-decoration",
    "vertical-align",
    "padding",
    "padding-top",
    "padding-right",
    "padding-bottom",
    "padding-left",
    "margin",
    "margin-top",
    "margin-right",
    "margin-bottom",
    "margin-left",
    "border",
    "border-top",
    "border-right",
    "border-bottom",
    "border-left",
    "border-radius",
    "border-collapse",
    "width",
    "max-width",
    "height",
    "display",
  ].map((p) => [p, [STYLE_VALUE]]),
);

const HTML: sanitizeHtml.IOptions = {
  allowedTags: [
    "p",
    "br",
    "strong",
    "b",
    "em",
    "i",
    "u",
    "s",
    "a",
    "ul",
    "ol",
    "li",
    "h1",
    "h2",
    "h3",
    "h4",
    "blockquote",
    "hr",
    "div",
    "span",
    "img",
    "table",
    "thead",
    "tbody",
    "tfoot",
    "tr",
    "td",
    "th",
    "caption",
  ],
  allowedAttributes: {
    "*": ["style", "align", "class"],
    a: ["href", "title"],
    img: ["src", "alt", "width", "height"],
    table: ["width", "cellpadding", "cellspacing", "border", "bgcolor", "role"],
    td: ["width", "height", "colspan", "rowspan", "bgcolor", "valign"],
    th: ["width", "height", "colspan", "rowspan", "bgcolor", "valign"],
  },
  allowedStyles: { "*": STYLES },
  allowedSchemes: SCHEMES,
  allowedSchemesByTag: { img: ["https"] },
  allowProtocolRelative: false,
  disallowedTagsMode: "discard",
};

export const sanitizeText = (html: string) => sanitizeHtml(html, TEXT);
export const sanitizeCustomHtml = (html: string) => sanitizeHtml(html, HTML);

/** The href values of links in sanitised HTML (sanitize-html writes attributes in double quotes). */
export function linksIn(html: string): string[] {
  return [...html.matchAll(/<a\s[^>]*?href="([^"]*)"/g)].map((m) => unescapeAttr(m[1]!));
}

const unescapeAttr = (s: string) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
