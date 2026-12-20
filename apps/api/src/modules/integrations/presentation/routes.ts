import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ok } from "../../../shared/http.js";
import { PageQuery } from "../../../shared/pagination.js";
import type { WebhookService } from "../application/webhook-service.js";
import { EVENT_TYPES } from "../domain/webhooks.js";

export interface IntegrationServices {
  webhooks: WebhookService;
}

const IdParam = z.object({ id: z.uuid() });
const EndpointBody = {
  url: z.string().trim().max(2048),
  description: z.string().max(200).nullable().optional(),
  event_types: z.array(z.string().max(100)).min(1).max(100),
};

export function integrationRoutes(app: FastifyInstance, s: IntegrationServices) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  /** The events an endpoint can subscribe to (the event catalogue). */
  r.get("/webhook-event-types", async (req) => ok(req, EVENT_TYPES));

  r.get("/webhook-endpoints", async (req) => ok(req, await s.webhooks.list(await req.tenant())));
  r.post("/webhook-endpoints", { schema: { body: z.object(EndpointBody).strict() } }, async (req, reply) => {
    const e = await s.webhooks.create(await req.tenant(), req.body);
    reply.code(201).header("cache-control", "no-store");
    return ok(req, e);
  });
  r.get("/webhook-endpoints/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.webhooks.get(await req.tenant(), req.params.id)),
  );
  r.patch(
    "/webhook-endpoints/:id",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            url: EndpointBody.url.optional(),
            description: EndpointBody.description,
            event_types: EndpointBody.event_types.optional(),
            status: z.enum(["active", "disabled"]).optional(),
            version: z.number().int().positive().optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.webhooks.update(await req.tenant(), req.params.id, req.body)),
  );
  r.delete("/webhook-endpoints/:id", { schema: { params: IdParam } }, async (req, reply) => {
    await s.webhooks.remove(await req.tenant(), req.params.id);
    reply.code(204);
  });
  r.post("/webhook-endpoints/:id/rotate-secret", { schema: { params: IdParam } }, async (req, reply) => {
    reply.header("cache-control", "no-store");
    return ok(req, await s.webhooks.rotateSecret(await req.tenant(), req.params.id));
  });
  r.post("/webhook-endpoints/:id/test", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.webhooks.test(await req.tenant(), req.params.id)),
  );
  r.get(
    "/webhook-endpoints/:id/deliveries",
    {
      schema: {
        params: IdParam,
        querystring: PageQuery.extend({
          status: z.enum(["pending", "retrying", "succeeded", "failed"]).optional(),
        }),
      },
    },
    async (req) => {
      const page = await s.webhooks.deliveries(await req.tenant(), req.params.id, req.query);
      return ok(req, page.data, { next_cursor: page.next_cursor });
    },
  );
  r.get("/webhook-deliveries/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.webhooks.getDelivery(await req.tenant(), req.params.id)),
  );
  r.post("/webhook-deliveries/:id/replay", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.webhooks.replay(await req.tenant(), req.params.id)),
  );
}
