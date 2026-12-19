import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Click and open tracking (messaging module, EML-05). Pure: tokens, the link rewriting and the
 * scanner heuristics. A tracked link is `/api/v1/public/r/<token>` and the open pixel
 * `/api/v1/public/o/<token>`. The token names the organization, the message and the link, signed with
 * a key of its own; the address a click goes to is looked up, so a token cannot be turned into a
 * redirect to anywhere else (no open redirect).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The pixel has no link: the third id is all zeros. */
export const NO_LINK = "00000000-0000-0000-0000-000000000000";
const SIG_BYTES = 12;

function uuidBytes(id: string): Buffer {
  return Buffer.from(id.replace(/-/g, ""), "hex");
}

function bytesUuid(b: Buffer): string {
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export interface TrackingClaims {
  orgId: string;
  messageId: string;
  /** NO_LINK for the open pixel. */
  linkId: string;
}

export function signTracking(key: Buffer, c: TrackingClaims): string {
  for (const id of [c.orgId, c.messageId, c.linkId]) if (!UUID.test(id)) throw new Error("Not a uuid");
  const body = Buffer.concat([uuidBytes(c.orgId), uuidBytes(c.messageId), uuidBytes(c.linkId)]);
  const sig = createHmac("sha256", key).update(body).digest().subarray(0, SIG_BYTES);
  return Buffer.concat([body, sig]).toString("base64url");
}

/** The claims, or null when the token is malformed or its signature is wrong. */
export function verifyTracking(key: Buffer, token: string): TrackingClaims | null {
  if (!/^[A-Za-z0-9_-]{60,80}$/.test(token)) return null;
  const raw = Buffer.from(token, "base64url");
  if (raw.length !== 48 + SIG_BYTES) return null;
  const body = raw.subarray(0, 48);
  const expected = createHmac("sha256", key).update(body).digest().subarray(0, SIG_BYTES);
  if (!timingSafeEqual(expected, raw.subarray(48))) return null;
  return {
    orgId: bytesUuid(body.subarray(0, 16)),
    messageId: bytesUuid(body.subarray(16, 32)),
    linkId: bytesUuid(body.subarray(32, 48)),
  };
}

const HREF = /(<a\b[^>]*?\bhref=")(https?:\/\/[^"]+)(")/gi;

function decodeHref(href: string): string {
  return href.replace(/&amp;/g, "&");
}

/**
 * The web links of an email that are tracked: http(s) links in `<a href>`, except our own hosts
 * (unsubscribe, preference centre, images) and addresses over 2,048 characters.
 */
export function trackableLinks(html: string, skipHosts: Set<string>): string[] {
  const found = new Set<string>();
  for (const m of html.matchAll(HREF)) {
    const url = decodeHref(m[2]!);
    if (url.length > 2048) continue;
    try {
      if (skipHosts.has(new URL(url).host.toLowerCase())) continue;
    } catch {
      continue;
    }
    found.add(url);
  }
  return [...found];
}

/** Replaces each tracked link by its redirect address (`hrefFor` returns null to leave one alone). */
export function rewriteLinks(html: string, hrefFor: (url: string) => string | null): string {
  return html.replace(HREF, (all, pre: string, href: string, post: string) => {
    const replaced = hrefFor(decodeHref(href));
    return replaced ? `${pre}${replaced}${post}` : all;
  });
}

/** Adds the 1×1 open pixel at the end of the body. */
export function addPixel(html: string, src: string): string {
  const img = `<img src="${src}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0" />`;
  const i = html.toLowerCase().lastIndexOf("</body>");
  return i === -1 ? html + img : html.slice(0, i) + img + html.slice(i);
}

const SCANNER_AGENTS =
  /bot\b|crawler|spider|preview|scanner|python|curl|wget|go-http|java\/|okhttp|headless|barracuda|proofpoint|mimecast|safelinks|urldefense|libwww|httpclient/i;

/**
 * Whether a click looks like a link scanner rather than a person: a HEAD request, no user agent, a
 * known scanner's agent, or a click within seconds of the email being sent. Such clicks still go
 * to the address but are not reported as clicks.
 */
export function looksAutomated(
  input: { method: string; userAgent: string | undefined; sentAt: Date | null },
  now: Date,
): boolean {
  if (input.method === "HEAD") return true;
  if (!input.userAgent || SCANNER_AGENTS.test(input.userAgent)) return true;
  if (input.sentAt && now.getTime() - input.sentAt.getTime() < 10_000) return true;
  return false;
}

/** A transparent 1×1 GIF. */
export const PIXEL_GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
