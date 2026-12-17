import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ok } from "../../../shared/http.js";
import { PageQuery } from "../../../shared/pagination.js";
import type { Group } from "../domain/rules.js";
import type { SegmentService } from "../application/segment-service.js";

export interface SegmentationServices {
  segments: SegmentService;
}

const IdParam = z.object({ id: z.uuid() });
// The rule tree is checked in depth by validateRules (domain/rules.ts), which reports errors by path.
// Here only its outer shape and size are limited.
const Rules = z
  .object({
    type: z.literal("group"),
    match: z.enum(["all", "any"]),
    conditions: z.array(z.unknown()).max(20),
  })
  .loose() as unknown as z.ZodType<Group>;
const Name = z.string().trim().min(1).max(120);
const Description = z.string().trim().max(1000).nullable().optional();

export function segmentationRoutes(app: FastifyInstance, s: SegmentationServices) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    "/segments",
    { schema: { querystring: z.object({ include_archived: z.stringbool().default(false) }) } },
    async (req) => ok(req, await s.segments.list(await req.tenant(), req.query)),
  );

  r.post(
    "/segments",
    {
      schema: {
        body: z
          .object({ name: Name, description: Description, brand_id: z.uuid().nullable(), rules: Rules })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await s.segments.create(await req.tenant(), req.body));
    },
  );

  // Counts the contacts that match rules now, without saving them.
  r.post(
    "/segments/estimate",
    { schema: { body: z.object({ rules: Rules, brand_id: z.uuid().nullable().optional() }).strict() } },
    async (req) => ok(req, await s.segments.estimate(await req.tenant(), req.body)),
  );

  r.get("/segments/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.segments.get(await req.tenant(), req.params.id)),
  );

  r.patch(
    "/segments/:id",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            name: Name.optional(),
            description: Description,
            rules: Rules.optional(),
            version: z.number().int().positive().optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.segments.update(await req.tenant(), req.params.id, req.body)),
  );

  r.post("/segments/:id/archive", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.segments.setArchived(await req.tenant(), req.params.id, true)),
  );

  r.post("/segments/:id/restore", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.segments.setArchived(await req.tenant(), req.params.id, false)),
  );

  r.post("/segments/:id/refresh", { schema: { params: IdParam } }, async (req, reply) => {
    reply.code(202);
    return ok(req, await s.segments.requestRefresh(await req.tenant(), req.params.id));
  });

  r.get("/segments/:id/members", { schema: { params: IdParam, querystring: PageQuery } }, async (req) => {
    const page = await s.segments.members(await req.tenant(), req.params.id, req.query);
    return ok(req, page.items, { next_cursor: page.next_cursor });
  });
}
