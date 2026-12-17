import type { FastifyReply, FastifyRequest } from "fastify";
import type {} from "@fastify/cookie";
import type { Principal, TenantContext } from "./context.js";
import { AppError } from "./errors.js";

declare module "fastify" {
  interface FastifyRequest {
    principal: Principal | null;
    /**
     * Tenant context of the request: the session's active organization (members) or the key's
     * organization (API keys). Resolved once per request by the composition root (app.ts).
     */
    tenant: () => Promise<TenantContext>;
  }
}

export const SESSION_COOKIE = "vm_session";
export const CSRF_COOKIE = "vm_csrf";
export const CSRF_HEADER = "x-csrf-token";

/** Success envelope: { data, meta: { request_id, ... } }. */
export function ok<T>(req: FastifyRequest, data: T, meta: Record<string, unknown> = {}) {
  return { data, meta: { request_id: req.id, ...meta } };
}

/** Signed-in user with the second factor done (when they have one). */
export function requireUser(req: FastifyRequest) {
  const p = req.principal;
  if (!p) throw new AppError("unauthenticated", "Sign in to continue");
  if (p.principalType !== "user") throw new AppError("forbidden", "This endpoint is for signed-in users");
  if (p.mfaPending) throw new AppError("mfa_required", "Enter the code from your authenticator app");
  return p;
}

export function clientInfo(req: FastifyRequest) {
  return { ip: req.ip ?? null, userAgent: req.headers["user-agent"] ?? null };
}

export interface SessionCookieOptions {
  secure: boolean;
  ttlHours: number;
}

export function setSessionCookies(
  reply: FastifyReply,
  token: string,
  csrfToken: string,
  opts: SessionCookieOptions,
) {
  const maxAge = Math.floor(opts.ttlHours * 3600);
  reply.setCookie(SESSION_COOKIE, token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: opts.secure,
    signed: true,
    maxAge,
  });
  // Readable by the web app and echoed in the X-CSRF-Token header (double-submit pattern).
  reply.setCookie(CSRF_COOKIE, csrfToken, {
    path: "/",
    httpOnly: false,
    sameSite: "lax",
    secure: opts.secure,
    maxAge,
  });
}

export function clearSessionCookies(reply: FastifyReply) {
  reply.clearCookie(SESSION_COOKIE, { path: "/" });
  reply.clearCookie(CSRF_COOKIE, { path: "/" });
}

/** RFC 6266 attachment header with a safe ASCII fallback and the UTF-8 name. */
export function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}
