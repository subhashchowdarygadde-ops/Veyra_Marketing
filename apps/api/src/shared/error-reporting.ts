/* eslint-disable @typescript-eslint/no-explicit-any -- Sentry events are loosely typed JSON; scrubEvent handles them field by field. */
import * as Sentry from "@sentry/node";

/**
 * Error monitoring (launch readiness, Monitoring E). Unhandled API errors and failed jobs go to
 * Sentry when SENTRY_DSN is set; with no DSN nothing is sent anywhere. Events are scrubbed before
 * they leave the process: no request bodies, cookies, headers or query strings, no user details but
 * an id, and email addresses, bearer tokens, API keys and long secrets in messages are masked.
 * Environment (development, staging, production) and release are attached to every event.
 */
export interface ErrorReporter {
  readonly enabled: boolean;
  capture(
    err: unknown,
    context?: { requestId?: string; route?: string; method?: string; task?: string; orgId?: string },
  ): void;
  flush(timeoutMs?: number): Promise<void>;
}

export interface ErrorReportingSettings {
  dsn?: string;
  environment: string;
  release?: string;
  service: "api" | "worker";
  tracesSampleRate?: number;
}

export const noErrorReporter: ErrorReporter = {
  enabled: false,
  capture: () => {},
  flush: async () => {},
};

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const VEYRA_KEY = /\bvm_(live|test)_[A-Za-z0-9_-]+/g;
const WEBHOOK_SECRET = /\bwhsec_[A-Za-z0-9_-]+/g;
const LONG_TOKEN = /\b[A-Za-z0-9_-]{40,}\b/g;
const SECRET_KEYS =
  /pass(word)?|secret|token|authori[sz]ation|cookie|api[_-]?key|session|csrf|otp|^code$|auth_?code|card|cvv|iban/i;

/** Masks personal data and credentials in a string. */
export function scrubText(s: string): string {
  return s
    .replace(EMAIL, "[email]")
    .replace(BEARER, "$1 [redacted]")
    .replace(VEYRA_KEY, "[api-key]")
    .replace(WEBHOOK_SECRET, "[secret]")
    .replace(LONG_TOKEN, "[token]");
}

function scrubValue(v: unknown, depth = 0): unknown {
  if (depth > 6) return "[truncated]";
  if (typeof v === "string") return scrubText(v);
  if (Array.isArray(v)) return v.map((x) => scrubValue(x, depth + 1));
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v))
      out[k] = SECRET_KEYS.test(k) ? "[redacted]" : scrubValue(x, depth + 1);
    return out;
  }
  return v;
}

/** The event as it may leave the process (Sentry's beforeSend). Pure, so it is tested directly. */
export function scrubEvent<E extends Record<string, any>>(event: E): E {
  const e: Record<string, any> = { ...event };
  if (e.request) {
    const { method, url } = e.request as { method?: string; url?: string };
    e.request = { method, url: url ? url.split("?")[0] : undefined };
  }
  if (e.user) e.user = e.user.id ? { id: String(e.user.id) } : undefined;
  if (typeof e.message === "string") e.message = scrubText(e.message);
  if (e.exception?.values)
    e.exception = {
      ...e.exception,
      values: e.exception.values.map((x: any) => ({
        ...x,
        value: typeof x.value === "string" ? scrubText(x.value) : x.value,
        stacktrace: x.stacktrace
          ? {
              ...x.stacktrace,
              frames: x.stacktrace.frames?.map((f: any) => {
                const { vars: _vars, ...frame } = f;
                return frame;
              }),
            }
          : x.stacktrace,
      })),
    };
  if (e.breadcrumbs)
    e.breadcrumbs = e.breadcrumbs.map((b: any) => ({
      ...b,
      message: typeof b.message === "string" ? scrubText(b.message) : b.message,
      data: b.data ? scrubValue(b.data) : b.data,
    }));
  if (e.extra) e.extra = scrubValue(e.extra);
  if (e.contexts) e.contexts = scrubValue(e.contexts);
  delete e.server_name;
  return e as E;
}

export function createErrorReporter(s: ErrorReportingSettings): ErrorReporter {
  if (!s.dsn) return noErrorReporter;
  Sentry.init({
    dsn: s.dsn,
    environment: s.environment,
    release: s.release,
    // Collect nothing about the user or the request beyond what scrubEvent keeps.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
    },
    tracesSampleRate: s.tracesSampleRate ?? 0,
    initialScope: { tags: { service: s.service } },
    beforeSend: (event) => scrubEvent(event as Record<string, any>) as typeof event,
    beforeSendTransaction: (event) => scrubEvent(event as Record<string, any>) as typeof event,
    beforeBreadcrumb: (b) => (b.category === "console" ? null : b),
  });
  return {
    enabled: true,
    capture(err, context = {}) {
      Sentry.withScope((scope) => {
        for (const [k, v] of Object.entries(context)) if (v) scope.setTag(k, v);
        Sentry.captureException(err);
      });
    },
    async flush(timeoutMs = 2000) {
      await Sentry.flush(timeoutMs);
    },
  };
}
