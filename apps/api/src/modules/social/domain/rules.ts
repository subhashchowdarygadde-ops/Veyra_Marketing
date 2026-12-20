import type { ErrorDetail } from "../../../shared/errors.js";

/**
 * Per-network rules for a social post (SOC-01). Pure. The limits are the networks' published limits
 * for organic posts; when a post goes to several networks it must meet the strictest of them.
 */
export const NETWORKS = {
  linkedin: { label: "LinkedIn", maxChars: 3000, maxImages: 9, needsImage: false },
  facebook: { label: "Facebook", maxChars: 63206, maxImages: 10, needsImage: false },
  instagram: { label: "Instagram", maxChars: 2200, maxImages: 10, needsImage: true },
  x: { label: "X", maxChars: 280, maxImages: 4, needsImage: false },
} as const;
export type Network = keyof typeof NETWORKS;
export const NETWORK_KEYS = Object.keys(NETWORKS) as Network[];

/** X counts every link as 23 characters, whatever its length. */
const X_LINK_LENGTH = 23;
const URL_IN_TEXT = /https?:\/\/[^\s]+/g;

export interface PostContent {
  networks: Network[];
  body: string;
  media: { id: string; mime_type: string }[];
  link_url: string | null;
}

/** Characters as each network counts them (by Unicode code point; X with links shortened). */
export function lengthFor(network: Network, body: string, linkUrl: string | null): number {
  const text = linkUrl && network === "x" ? `${body} ${linkUrl}` : body;
  if (network === "x") {
    const urls = text.match(URL_IN_TEXT) ?? [];
    const without = urls.reduce((t, u) => t.replace(u, ""), text);
    return [...without].length + urls.length * X_LINK_LENGTH;
  }
  return [...text].length;
}

/** What stops the post from going to review, by field. Empty when it is ready. */
export function checkPost(p: PostContent): ErrorDetail[] {
  const issues: ErrorDetail[] = [];
  const issue = (field: string, message: string) => issues.push({ field, code: "invalid", message });
  if (p.networks.length === 0) issue("networks", "Choose at least one network");
  if (!p.body.trim() && p.media.length === 0) issue("body", "Write the post or add an image");
  if (p.link_url && !/^https:\/\/[^\s"'<>]+$/.test(p.link_url))
    issue("link_url", "Use a full https:// address");
  if (p.media.some((m) => !/^image\/(png|jpeg|gif|webp)$/.test(m.mime_type)))
    issue("media", "Posts can have PNG, JPEG, GIF or WebP images");
  for (const n of p.networks) {
    const rule = NETWORKS[n];
    const length = lengthFor(n, p.body, p.link_url);
    if (length > rule.maxChars)
      issue(
        `body.${n}`,
        `${rule.label} allows ${rule.maxChars.toLocaleString("en")} characters; this is ${length.toLocaleString("en")}`,
      );
    if (p.media.length > rule.maxImages) issue(`media.${n}`, `${rule.label} allows ${rule.maxImages} images`);
    if (rule.needsImage && p.media.length === 0)
      issue(`media.${n}`, `${rule.label} posts need at least one image`);
  }
  return issues;
}
