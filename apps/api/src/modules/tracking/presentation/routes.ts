import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ok } from "../../../shared/http.js";
import { PageQuery } from "../../../shared/pagination.js";
import { LIMITS } from "../domain/events.js";
import type { TrackingService } from "../application/tracking-service.js";

export interface TrackingServices {
  tracking: TrackingService;
}

const text = (max: number) => z.string().trim().min(1).max(max);
const ContactRef = z
  .object({
    contact_id: z.uuid().optional(),
    email: text(254).optional(),
    phone: text(32).optional(),
    external_id: text(200).optional(),
  })
  .strict();
const AnonymousId = text(100);
const Event = z
  .object({
    event: z.string().max(64),
    contact: ContactRef.optional(),
    anonymous_id: AnonymousId.optional(),
    properties: z.record(z.string().max(64), z.unknown()).optional(),
    occurred_at: z.coerce.date().optional(),
    event_id: text(100).optional(),
  })
  .strict();
const optText = (max: number) => z.string().max(max).nullable().optional();

export function trackingRoutes(app: FastifyInstance, s: TrackingServices) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  // One event, or { events: [...] } with up to 100. All or none are recorded.
  r.post(
    "/track",
    {
      schema: {
        body: z.union([Event, z.object({ events: z.array(Event).min(1).max(LIMITS.batch) }).strict()]),
      },
    },
    async (req, reply) => {
      const events = "events" in req.body ? req.body.events : [req.body];
      reply.code(202);
      return ok(req, await s.tracking.track(await req.tenant(), events));
    },
  );

  r.post(
    "/identify",
    {
      schema: {
        body: z
          .object({
            anonymous_id: AnonymousId.optional(),
            contact: ContactRef.omit({ contact_id: true }),
            traits: z
              .object({
                first_name: optText(100),
                last_name: optText(100),
                company_name: optText(200),
                job_title: optText(200),
                country: optText(2),
                region: optText(120),
                city: optText(120),
                locale: optText(35),
                time_zone: optText(64),
                audience_type: z.enum(["b2b", "b2c"]).nullable().optional(),
                attributes: z.record(z.string().max(50), z.unknown()).optional(),
              })
              .strict()
              .optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.tracking.identify(await req.tenant(), req.body)),
  );

  r.get(
    "/contacts/:id/timeline",
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        querystring: PageQuery.extend({
          // api: events sent with the tracking API; outbox: activity recorded by VEYRA Marketing.
          source: z.enum(["api", "outbox", "browser"]).optional(),
          // Comma separated event types.
          types: z
            .string()
            .max(1000)
            .optional()
            .transform((v) =>
              v
                ? v
                    .split(",")
                    .map((t) => t.trim())
                    .filter(Boolean)
                : undefined,
            ),
        }),
      },
    },
    async (req) => {
      const page = await s.tracking.timeline(await req.tenant(), req.params.id, req.query);
      return ok(req, page.items, { next_cursor: page.next_cursor });
    },
  );

  r.get("/event-definitions", async (req) => ok(req, await s.tracking.eventNames(await req.tenant())));
}
