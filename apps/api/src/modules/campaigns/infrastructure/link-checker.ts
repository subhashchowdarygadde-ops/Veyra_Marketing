import { safeRequest } from "../../../shared/safe-http.js";
import { classify, type LinkCheck } from "../domain/links.js";

/** Checks one link. Tests replace it. */
export type LinkChecker = (url: string) => Promise<LinkCheck>;

const MAX_REDIRECTS = 5;

/**
 * Checks a link as a reader's browser would reach it: a GET that stops after the headers, following
 * up to 5 redirects, each hop through `safeRequest` (public addresses only unless `allowPrivate`,
 * connection pinned to the checked address, 8 seconds).
 */
export function createLinkChecker(opts: { allowPrivate: boolean }): LinkChecker {
  return async (start) => {
    let url = start;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const r = await safeRequest({
        url,
        method: "GET",
        headers: { "user-agent": "VEYRA-Marketing-LinkCheck/1.0", accept: "text/html,*/*" },
        allowPrivate: opts.allowPrivate,
        timeoutMs: 8_000,
        maxBytes: 0,
      });
      const refused = r.status === null && !!r.error && r.error.includes("private address");
      if (r.status !== null && r.status >= 300 && r.status < 400 && r.location) {
        try {
          url = new URL(r.location, url).toString();
        } catch {
          return {
            url: start,
            result: "unverified",
            status: r.status,
            final_url: null,
            error: "Redirects to an address that is not valid",
          };
        }
        continue;
      }
      return {
        url: start,
        result: classify({ status: r.status, notFound: r.notFound, refused }),
        status: r.status,
        final_url: url === start ? null : url,
        error: r.notFound ? "The site was not found" : refused ? "Points to a private address" : r.error,
      };
    }
    return { url: start, result: "unverified", status: null, final_url: url, error: "Too many redirects" };
  };
}
