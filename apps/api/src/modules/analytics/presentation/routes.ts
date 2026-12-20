import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ok } from "../../../shared/http.js";
import type { AnalyticsService } from "../application/analytics-service.js";
import type { ConversionService } from "../application/conversion-service.js";
import { PageQuery } from "../../../shared/pagination.js";

/** Analytics (Phase 7). */
export function analyticsRoutes(
  app: FastifyInstance,
  deps: { analytics: AnalyticsService; conversions: ConversionService },
) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  r.get(
    "/analytics/overview",
    {
      schema: {
        querystring: z.object({
          days: z.enum(["7", "30", "90"]).default("30"),
          brand_id: z.uuid().optional(),
        }),
      },
    },
    async (req) =>
      ok(
        req,
        await deps.analytics.overview(await req.tenant(), {
          days: Number(req.query.days) as 7 | 30 | 90,
          brand_id: req.query.brand_id,
        }),
      ),
  );
  r.get("/analytics/health", async (req) => ok(req, await deps.analytics.health(await req.tenant())));
  r.get(
    "/analytics/revenue",
    { schema: { querystring: z.object({ days: z.enum(["7", "30", "90"]).default("30") }) } },
    async (req) =>
      ok(req, await deps.conversions.revenue(await req.tenant(), Number(req.query.days) as 7 | 30 | 90)),
  );

  r.get("/conversions", { schema: { querystring: PageQuery } }, async (req) => {
    const page = await deps.conversions.list(await req.tenant(), req.query);
    return ok(req, page.items, { next_cursor: page.next_cursor });
  });
  /** From other systems with an API key (conversions.write), such as VEYRA Sales on deal.won. */
  r.post(
    "/conversions",
    {
      config: { rateLimit: { max: 600, timeWindow: "1 minute" } },
      schema: {
        body: z
          .object({
            source: z.string().regex(/^[a-z][a-z0-9_.-]{0,39}$/, "Lower-case letters, digits, . _ or -"),
            external_id: z.string().trim().min(1).max(200),
            name: z
              .string()
              .regex(/^[a-z][a-z0-9_.]{0,79}$/, "Lower-case letters, digits, . or _, such as deal.won"),
            value: z.number().nonnegative().max(999_999_999_999.99).nullable().optional(),
            currency: z
              .string()
              .regex(/^[A-Z]{3}$/, "An ISO 4217 code such as INR")
              .nullable()
              .optional(),
            occurred_at: z.coerce.date().optional(),
            contact: z
              .object({
                id: z.uuid().optional(),
                email: z.string().max(320).optional(),
                external_id: z.string().max(200).optional(),
              })
              .strict()
              .optional(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      const r = await deps.conversions.record(await req.tenant(), req.body);
      reply.code(r.created ? 201 : 200);
      return ok(req, r.conversion);
    },
  );
}
