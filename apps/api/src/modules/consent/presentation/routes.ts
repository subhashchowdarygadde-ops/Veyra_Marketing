import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ok } from "../../../shared/http.js";
import { PageQuery } from "../../../shared/pagination.js";
import type { ConsentService } from "../application/consent-service.js";
import type { SuppressionService } from "../application/suppression-service.js";
import type { TopicService } from "../application/topic-service.js";

export interface ConsentServices {
  consent: ConsentService;
  topics: TopicService;
  suppressions: SuppressionService;
}

const IdParam = z.object({ id: z.uuid() });
const Channel = z.enum(["email", "sms", "whatsapp"]);
const Basis = z.enum(["consent", "legitimate_interest", "contract", "legal_obligation"]);

export function consentRoutes(app: FastifyInstance, s: ConsentServices) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  // ----- consent of one contact -----
  r.get("/contacts/:id/consent", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.consent.history(await req.tenant(), req.params.id)),
  );

  r.post(
    "/contacts/:id/consent",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            channel: Channel,
            topic_id: z.uuid().nullable().optional(),
            status: z.enum(["opted_in", "opted_out"]),
            basis: Basis.nullable().optional(),
            // How the person gave or withdrew consent, in the recorder's words (kept as proof).
            note: z.string().trim().max(1000).optional(),
            source_ref: z.string().trim().max(200).optional(),
          })
          .strict(),
      },
    },
    async (req) => {
      const ctx = await req.tenant();
      const { note, ...change } = req.body;
      return ok(
        req,
        await s.consent.record(ctx, req.params.id, {
          ...change,
          source: ctx.actor.type === "api_key" ? "api" : "manual",
          evidence: note ? { note } : {},
        }),
      );
    },
  );

  // ----- subscription topics -----
  r.get(
    "/subscription-topics",
    {
      schema: {
        querystring: z.object({
          brand_id: z.uuid().optional(),
          include_archived: z.stringbool().default(false),
        }),
      },
    },
    async (req) => ok(req, await s.topics.list(await req.tenant(), req.query)),
  );

  r.post(
    "/subscription-topics",
    {
      schema: {
        body: z
          .object({
            brand_id: z.uuid(),
            channel: Channel.default("email"),
            name: z.string().trim().min(1).max(120),
            description: z.string().trim().max(500).nullable().optional(),
            default_for_new: z.boolean().optional(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await s.topics.create(await req.tenant(), req.body));
    },
  );

  r.get("/subscription-topics/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.topics.get(await req.tenant(), req.params.id)),
  );

  r.patch(
    "/subscription-topics/:id",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            name: z.string().trim().min(1).max(120).optional(),
            description: z.string().trim().max(500).nullable().optional(),
            default_for_new: z.boolean().optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.topics.update(await req.tenant(), req.params.id, req.body)),
  );

  r.post("/subscription-topics/:id/archive", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.topics.setArchived(await req.tenant(), req.params.id, true)),
  );
  r.post("/subscription-topics/:id/restore", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.topics.setArchived(await req.tenant(), req.params.id, false)),
  );

  // ----- suppressions -----
  r.get(
    "/suppressions",
    {
      schema: {
        querystring: PageQuery.extend({ channel: Channel.optional(), contact_id: z.uuid().optional() }),
      },
    },
    async (req) => {
      const page = await s.suppressions.list(await req.tenant(), req.query);
      return ok(req, page.items, { next_cursor: page.next_cursor });
    },
  );

  // POST so the address never appears in URLs or access logs.
  r.post(
    "/suppressions/check",
    { schema: { body: z.object({ channel: Channel, identifier: z.string().max(254) }).strict() } },
    async (req) =>
      ok(req, await s.suppressions.check(await req.tenant(), req.body.channel, req.body.identifier)),
  );

  r.post(
    "/suppressions",
    {
      schema: {
        body: z
          .object({
            channel: Channel,
            identifier: z.string().trim().min(3).max(254),
            reason: z.enum(["manual", "legal", "imported"]).default("manual"),
            note: z.string().trim().max(500).nullable().optional(),
            expires_at: z.coerce.date().nullable().optional(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await s.suppressions.create(await req.tenant(), req.body));
    },
  );

  r.delete("/suppressions/:id", { schema: { params: IdParam } }, async (req, reply) => {
    await s.suppressions.remove(await req.tenant(), req.params.id);
    reply.code(204);
  });
}
