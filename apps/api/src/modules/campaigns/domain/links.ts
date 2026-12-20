/**
 * Link reachability (CMP-04): which links of a campaign's content are checked, and how an answer
 * is read. Checks only warn; they never block a launch.
 */

export type LinkResult = "ok" | "broken" | "unverified";

export interface LinkCheck {
  url: string;
  result: LinkResult;
  /** The last HTTP status seen, or null when no answer came. */
  status: number | null;
  /** Where redirects ended, when the link redirects. */
  final_url: string | null;
  error: string | null;
}

/** At most this many distinct links are checked per campaign. */
export const MAX_LINKS = 50;
/** A check is reused for this long. */
export const CHECK_TTL_MS = 24 * 3_600_000;

const HREF = /<a\b[^>]*?\bhref="(https?:\/\/[^"]+)"/gi;

/**
 * The web links of rendered content, in order and without duplicates: http(s) links in `<a href>`,
 * except our own hosts (unsubscribe, preference centre, tracking) and addresses over 2,048 characters.
 */
export function contentLinks(html: string, skipHosts: Set<string>): string[] {
  const found = new Set<string>();
  for (const m of html.matchAll(HREF)) {
    const url = m[1]!.replace(/&amp;/g, "&");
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

/**
 * What an answer means for a reader clicking the link. 2xx is fine; 404 and 410 and server errors
 * are broken, as is a host that does not exist; other client errors (401, 403, 405, 429: often bot
 * protection) and network problems on the way cannot confirm either.
 */
export function classify(a: { status: number | null; notFound: boolean; refused: boolean }): LinkResult {
  if (a.notFound || a.refused) return "broken";
  if (a.status === null) return "unverified";
  if (a.status >= 200 && a.status < 300) return "ok";
  if (a.status === 404 || a.status === 410 || a.status >= 500) return "broken";
  return "unverified";
}

/** One line a person can read: why a link is listed. */
export function describe(c: LinkCheck): string {
  if (c.result === "ok") return c.final_url ? `Works (goes on to ${c.final_url})` : "Works";
  if (c.error) return c.error;
  if (c.status === 404 || c.status === 410) return "The page does not exist (" + c.status + ")";
  if (c.status !== null && c.status >= 500) return `The site answered with an error (${c.status})`;
  if (c.status !== null) return `The site would not let us check it (${c.status})`;
  return "Could not be checked";
}
