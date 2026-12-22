import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { isTimeZone } from "../../../shared/geo.js";
import { AppError } from "../../../shared/errors.js";
import {
  clearSessionCookies,
  clientInfo,
  ok,
  requireUser,
  setSessionCookies,
  type SessionCookieOptions,
} from "../../../shared/http.js";
import type { IdentityService } from "../application/identity-service.js";

const Email = z.string().trim().email().max(254);
const Password = z.string().min(1).max(256);

export function identityRoutes(
  app: FastifyInstance,
  identity: IdentityService,
  cookies: SessionCookieOptions,
) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const authLimit = { config: { rateLimit: { max: app.authRateLimit, timeWindow: "1 minute" } } };
  // Routes reachable without a session (everything else needs one; see app.ts).
  const publicAuth = {
    config: { public: true, rateLimit: { max: app.authRateLimit, timeWindow: "1 minute" } },
  };

  r.post(
    "/auth/signup",
    {
      ...publicAuth,
      schema: {
        // Accepting the Terms of Service and Privacy Policy is required and recorded (Legal C).
        body: z.object({
          name: z.string().trim().min(1).max(200),
          email: Email,
          password: Password,
          accept_terms: z.literal(true),
        }),
      },
    },
    async (req, reply) => {
      const s = await identity.signup(req.body, clientInfo(req));
      setSessionCookies(reply, s.token, s.csrfToken, cookies);
      reply.code(201);
      return ok(req, await identity.me(s.userId));
    },
  );

  r.post(
    "/auth/login",
    { ...publicAuth, schema: { body: z.object({ email: Email, password: Password }) } },
    async (req, reply) => {
      const s = await identity.login(req.body, clientInfo(req));
      setSessionCookies(reply, s.token, s.csrfToken, cookies);
      return ok(req, { mfa_required: s.mfaRequired });
    },
  );

  r.post(
    "/auth/mfa/verify",
    { ...authLimit, schema: { body: z.object({ code: z.string().min(6).max(20) }) } },
    async (req, reply) => {
      const p = req.principal;
      if (!p || p.principalType !== "user") throw new AppError("unauthenticated", "Sign in to continue");
      if (!p.mfaPending) throw new AppError("invalid_state_transition", "This session does not need a code");
      const s = await identity.completeMfa(p.sessionId, p.userId, req.body.code, clientInfo(req));
      setSessionCookies(reply, s.token, s.csrfToken, cookies);
      return ok(req, { mfa_required: false });
    },
  );

  r.post("/auth/logout", { config: { public: true } }, async (req, reply) => {
    const p = req.principal;
    if (p?.principalType === "user") await identity.logout(p.sessionId);
    clearSessionCookies(reply);
    reply.code(204);
  });

  r.post(
    "/auth/email/verify",
    { ...publicAuth, schema: { body: z.object({ token: z.string().min(10).max(200) }) } },
    async (req) => {
      await identity.verifyEmail(req.body.token);
      return ok(req, { verified: true });
    },
  );

  r.post("/auth/email/resend", authLimit, async (req) => {
    const p = requireUser(req);
    await identity.resendEmailVerification(p.userId);
    return ok(req, { sent: true });
  });

  r.post(
    "/auth/password/forgot",
    { ...publicAuth, schema: { body: z.object({ email: Email }) } },
    async (req) => {
      await identity.requestPasswordReset(req.body.email);
      return ok(req, { sent: true }); // same answer whether or not the account exists
    },
  );

  r.post(
    "/auth/password/reset",
    { ...publicAuth, schema: { body: z.object({ token: z.string().min(10).max(200), password: Password }) } },
    async (req) => {
      await identity.resetPassword(req.body.token, req.body.password);
      return ok(req, { reset: true });
    },
  );

  r.get("/me", async (req) => {
    const p = requireUser(req);
    return ok(req, await identity.me(p.userId));
  });

  // A new version of the Terms or Privacy Policy is accepted here (the web app asks when /me lists it).
  r.post(
    "/me/legal-acceptances",
    {
      schema: {
        body: z
          .object({
            documents: z
              .array(z.enum(["terms", "privacy"]))
              .min(1)
              .max(2),
          })
          .strict(),
      },
    },
    async (req) => {
      const p = requireUser(req);
      return ok(req, await identity.acceptLegal(p.userId, [...new Set(req.body.documents)], clientInfo(req)));
    },
  );

  r.patch(
    "/me",
    {
      schema: {
        body: z.object({
          name: z.string().trim().min(1).max(200).optional(),
          locale: z.string().min(2).max(35).nullable().optional(),
          time_zone: z.string().min(1).max(64).nullable().optional(),
        }),
      },
    },
    async (req) => {
      const p = requireUser(req);
      if (req.body.time_zone && !isTimeZone(req.body.time_zone))
        throw new AppError("validation_failed", "Unknown time zone", [
          { field: "time_zone", code: "invalid", message: "Use an IANA time zone" },
        ]);
      return ok(req, await identity.updateProfile(p.userId, req.body));
    },
  );

  r.get("/me/sessions", async (req) => {
    const p = requireUser(req);
    return ok(req, await identity.listSessions(p.userId, p.sessionId));
  });

  r.delete("/me/sessions/:id", { schema: { params: z.object({ id: z.uuid() }) } }, async (req, reply) => {
    const p = requireUser(req);
    await identity.revokeSession(p.userId, req.params.id);
    reply.code(204);
  });

  r.post("/me/mfa/setup", async (req) => ok(req, await identity.startMfaEnrolment(requireUser(req).userId)));

  r.post("/me/mfa/enable", { schema: { body: z.object({ code: z.string().min(6).max(6) }) } }, async (req) =>
    ok(req, await identity.confirmMfaEnrolment(requireUser(req).userId, req.body.code)),
  );

  r.post("/me/mfa/disable", { schema: { body: z.object({ password: Password }) } }, async (req) => {
    await identity.disableMfa(requireUser(req).userId, req.body.password);
    return ok(req, { mfa_enabled: false });
  });
}

declare module "fastify" {
  interface FastifyInstance {
    authRateLimit: number;
  }
}
