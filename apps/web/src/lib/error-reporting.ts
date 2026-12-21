/**
 * Browser error monitoring (launch readiness, Monitoring E). Off unless NEXT_PUBLIC_SENTRY_DSN is
 * set at build time. Events are scrubbed before they leave the browser: no request details beyond
 * the page path, no user data, no form input, and email addresses and tokens in messages masked.
 */
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const VEYRA_KEY = /\bvm_(live|test)_[A-Za-z0-9_-]+/g;
const LONG_TOKEN = /\b[A-Za-z0-9_-]{40,}\b/g;

export function scrubText(s: string): string {
  return s
    .replace(EMAIL, "[email]")
    .replace(BEARER, "$1 [redacted]")
    .replace(VEYRA_KEY, "[api-key]")
    .replace(LONG_TOKEN, "[token]");
}

function stripQuery(url: unknown): unknown {
  return typeof url === "string" ? (url.split("?")[0] ?? "").split("#")[0] : url;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function scrubBrowserEvent<E extends Record<string, any>>(event: E): E {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const e: Record<string, any> = { ...event };
  if (e.request) e.request = { url: stripQuery(e.request.url) };
  delete e.user;
  if (typeof e.message === "string") e.message = scrubText(e.message);
  if (e.exception?.values)
    e.exception = {
      ...e.exception,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      values: e.exception.values.map((x: any) => ({
        ...x,
        value: typeof x.value === "string" ? scrubText(x.value) : x.value,
      })),
    };
  if (e.breadcrumbs)
    // Console output and typed input never leave the browser; navigation and fetch keep path only.
    e.breadcrumbs = e.breadcrumbs
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .filter((b: any) => b.category !== "console" && b.category !== "ui.input")
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .map((b: any) => ({
        category: b.category,
        level: b.level,
        timestamp: b.timestamp,
        type: b.type,
        message: typeof b.message === "string" ? scrubText(b.message) : undefined,
        data: b.data
          ? {
              url: stripQuery(b.data.url),
              from: stripQuery(b.data.from),
              to: stripQuery(b.data.to),
              method: b.data.method,
              status_code: b.data.status_code,
            }
          : undefined,
      }));
  delete e.extra;
  return e as E;
}
