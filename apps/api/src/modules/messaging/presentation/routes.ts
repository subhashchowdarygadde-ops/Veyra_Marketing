import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ok } from "../../../shared/http.js";
import type { DeliveryService } from "../application/delivery-service.js";
import type { DomainService } from "../application/domain-service.js";
import type { EngagementService } from "../application/engagement-service.js";
import { PIXEL_GIF } from "../domain/engagement.js";
import type { PolicyService } from "../application/policy-service.js";
import type { MessagingService } from "../application/messaging-service.js";
import type { SenderService } from "../application/sender-service.js";

export interface MessagingServices {
  domains: DomainService;
  senders: SenderService;
  messaging: MessagingService;
  policies: PolicyService;
  delivery: DeliveryService;
  engagement: EngagementService;
}

const IdParam = z.object({ id: z.uuid() });
const Email = z.string().trim().max(254);
const Page = {
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
};

export function messagingRoutes(app: FastifyInstance, s: MessagingServices) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  // Any member: the app shows the sending mode (capture, allow-list) wherever emails can be sent.
  r.get("/sending/status", async (req) => {
    await req.tenant();
    return ok(req, s.messaging.status());
  });

  r.get("/sending-domains", async (req) => ok(req, await s.domains.list(await req.tenant())));
  r.post(
    "/sending-domains",
    { schema: { body: z.object({ domain: z.string().trim().min(1).max(253) }).strict() } },
    async (req, reply) => {
      const d = await s.domains.create(await req.tenant(), req.body);
      reply.code(201);
      return ok(req, d);
    },
  );
  r.get("/sending-domains/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.domains.get(await req.tenant(), req.params.id)),
  );
  r.post("/sending-domains/:id/check", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.domains.check(await req.tenant(), req.params.id)),
  );
  r.delete("/sending-domains/:id", { schema: { params: IdParam } }, async (req, reply) => {
    await s.domains.remove(await req.tenant(), req.params.id);
    reply.code(204);
  });

  r.get(
    "/sender-identities",
    {
      schema: {
        querystring: z.object({
          brand_id: z.uuid().optional(),
          include_archived: z.enum(["true", "false"]).optional(),
        }),
      },
    },
    async (req) =>
      ok(
        req,
        await s.senders.list(await req.tenant(), {
          brand_id: req.query.brand_id,
          include_archived: req.query.include_archived === "true",
        }),
      ),
  );
  r.post(
    "/sender-identities",
    {
      schema: {
        body: z
          .object({
            from_name: z.string().max(100),
            from_email: Email,
            reply_to: Email.nullable().optional(),
            brand_id: z.uuid().nullable(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      const sender = await s.senders.create(await req.tenant(), req.body);
      reply.code(201);
      return ok(req, sender);
    },
  );
  r.get("/sender-identities/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.senders.get(await req.tenant(), req.params.id)),
  );
  r.patch(
    "/sender-identities/:id",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            from_name: z.string().max(100).optional(),
            from_email: Email.optional(),
            reply_to: Email.nullable().optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.senders.update(await req.tenant(), req.params.id, req.body)),
  );
  r.post("/sender-identities/:id/archive", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.senders.archive(await req.tenant(), req.params.id, true)),
  );
  r.post("/sender-identities/:id/restore", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.senders.archive(await req.tenant(), req.params.id, false)),
  );

  r.post(
    "/email-templates/:id/test-send",
    {
      schema: {
        params: IdParam,
        body: z.object({ sender_identity_id: z.uuid(), to: z.array(Email).min(1).max(5) }).strict(),
      },
    },
    async (req, reply) => {
      const result = await s.messaging.sendTest(await req.tenant(), {
        template_id: req.params.id,
        ...req.body,
      });
      reply.code(202);
      return ok(req, result);
    },
  );

  r.get(
    "/messages",
    {
      schema: {
        querystring: z.object({
          source_type: z.enum(["test", "campaign", "journey"]).optional(),
          source_id: z.uuid().optional(),
          ...Page,
        }),
      },
    },
    async (req) => {
      const page = await s.messaging.listMessages(await req.tenant(), req.query);
      return ok(req, page.data, { next_cursor: page.next_cursor });
    },
  );
  r.get("/messages/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.messaging.getMessage(await req.tenant(), req.params.id)),
  );

  r.post(
    "/captured-emails/:id/simulate",
    {
      schema: {
        params: IdParam,
        body: z
          .object({ type: z.enum(["delivered", "deferred", "bounced_soft", "bounced_hard", "complained"]) })
          .strict(),
      },
    },
    async (req) => ok(req, await s.delivery.simulate(await req.tenant(), req.params.id, req.body.type)),
  );

  r.get("/sending/policy", async (req) => ok(req, await s.policies.get(await req.tenant())));
  r.put(
    "/sending/policy",
    {
      schema: {
        body: z
          .object({
            frequency_cap_count: z.number().int().min(1).max(100).nullable(),
            frequency_cap_days: z.number().int().min(1).max(90),
            quiet_hours_start: z.string().max(8).nullable(),
            quiet_hours_end: z.string().max(8).nullable(),
            max_per_hour: z.number().int().min(100).max(1_000_000).nullable().optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.policies.update(await req.tenant(), req.body)),
  );

  // Amazon SES events through SNS: signed by SNS, sent as text/plain JSON. Anonymous by design; the
  // signature, the topic and the age of the message are checked before anything is stored.
  app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "string", bodyLimit: 256 * 1024 }, (_req, body, done) =>
      done(null, body),
    );
    scope.post(
      "/public/webhooks/ses",
      { config: { public: true, anonymous: true, rateLimit: { max: 600, timeWindow: "1 minute" } } },
      async (req, reply) => {
        const result = await s.delivery.receiveSes(String(req.body ?? ""));
        reply.code(result === "queued" ? 202 : 200);
        return { status: result };
      },
    );
  });

  // Tracked links and the open pixel (EML-05): anonymous, signed tokens, no cookies. A click goes on
  // to the address stored for the link; a token that is not valid gets a plain page, never a redirect.
  const Token = z.object({ token: z.string().max(100) });
  r.route({
    method: ["GET", "HEAD"],
    url: "/public/r/:token",
    schema: { params: Token },
    config: { public: true, anonymous: true, rateLimit: { max: 300, timeWindow: "1 minute" } },
    handler: async (req, reply) => {
      const url = await s.engagement.click(req.params.token, {
        method: req.method,
        userAgent: req.headers["user-agent"],
      });
      reply.header("Cache-Control", "no-store").header("Referrer-Policy", "no-referrer");
      if (!url)
        return reply
          .code(404)
          .type("text/plain; charset=utf-8")
          .send("This link is not valid. Open the website directly instead.");
      return reply.redirect(url, 302);
    },
  });
  r.get(
    "/public/o/:token",
    {
      schema: { params: Token },
      config: { public: true, anonymous: true, rateLimit: { max: 300, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      await s.engagement.open(req.params.token);
      return reply
        .header("Cache-Control", "no-store, private")
        .type("image/gif")
        .send(PIXEL_GIF);
    },
  );

  r.get("/captured-emails", { schema: { querystring: z.object(Page) } }, async (req) => {
    const page = await s.messaging.listCaptured(await req.tenant(), req.query);
    return ok(req, page.data, { next_cursor: page.next_cursor });
  });
  r.get("/captured-emails/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.messaging.getCaptured(await req.tenant(), req.params.id)),
  );
}
