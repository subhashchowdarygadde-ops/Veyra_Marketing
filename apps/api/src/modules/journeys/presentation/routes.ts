import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ok } from "../../../shared/http.js";
import type { JourneyService } from "../application/journey-service.js";

export interface JourneyServices {
  journeys: JourneyService;
}

const IdParam = z.object({ id: z.uuid() });
const Status = z.enum(["draft", "active", "paused", "archived"]);
const RunStatus = z.enum(["active", "waiting", "completed", "exited", "goal_reached", "failed", "cancelled"]);

/** Journeys (API_DOCUMENTATION.md §Journeys). The draft is checked by the definition schema. */
export function journeyRoutes(app: FastifyInstance, s: JourneyServices) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    "/journeys",
    { schema: { querystring: z.object({ status: Status.optional(), brand_id: z.uuid().optional() }) } },
    async (req) => ok(req, await s.journeys.list(await req.tenant(), req.query)),
  );
  r.get("/journey-playbooks", async (req) => ok(req, s.journeys.playbooks(await req.tenant())));
  r.post(
    "/journeys",
    {
      schema: {
        body: z
          .object({
            name: z.string().max(120),
            brand_id: z.uuid(),
            description: z.string().max(500).nullable().optional(),
            playbook: z
              .object({
                key: z.string().max(40),
                sender_identity_id: z.uuid(),
                form_id: z.uuid().optional(),
                segment_id: z.uuid().optional(),
                tag_id: z.uuid().optional(),
              })
              .strict()
              .optional(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      const j = await s.journeys.create(await req.tenant(), req.body);
      reply.code(201);
      return ok(req, j);
    },
  );
  r.get("/journeys/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.journeys.get(await req.tenant(), req.params.id)),
  );
  r.patch(
    "/journeys/:id",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            name: z.string().max(120).optional(),
            description: z.string().max(500).nullable().optional(),
            draft: z.record(z.string(), z.unknown()).optional(),
            version: z.number().int().optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.journeys.update(await req.tenant(), req.params.id, req.body)),
  );
  r.post("/journeys/:id/validate", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.journeys.validate(await req.tenant(), req.params.id)),
  );
  r.post("/journeys/:id/publish", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.journeys.publish(await req.tenant(), req.params.id)),
  );
  r.post("/journeys/:id/pause", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.journeys.pause(await req.tenant(), req.params.id)),
  );
  r.post("/journeys/:id/resume", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.journeys.resume(await req.tenant(), req.params.id)),
  );
  r.post("/journeys/:id/archive", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.journeys.archive(await req.tenant(), req.params.id)),
  );
  r.get("/journeys/:id/versions", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.journeys.versions(await req.tenant(), req.params.id)),
  );
  r.get(
    "/journeys/:id/runs",
    {
      schema: {
        params: IdParam,
        querystring: z.object({
          status: RunStatus.optional(),
          contact_id: z.uuid().optional(),
          limit: z.coerce.number().int().min(1).max(500).optional(),
        }),
      },
    },
    async (req) => ok(req, await s.journeys.runs(await req.tenant(), req.params.id, req.query)),
  );
  r.get("/journey-runs/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.journeys.trace(await req.tenant(), req.params.id)),
  );
  r.post("/journey-runs/:id/cancel", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.journeys.cancel(await req.tenant(), req.params.id)),
  );
  r.post("/journey-runs/:id/retry", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.journeys.retry(await req.tenant(), req.params.id)),
  );
  r.get(
    "/journeys/:id/stats",
    {
      schema: {
        params: IdParam,
        querystring: z.object({ version: z.coerce.number().int().positive().optional() }),
      },
    },
    async (req) => ok(req, await s.journeys.stats(await req.tenant(), req.params.id, req.query)),
  );
  r.get(
    "/journeys/:id/report",
    {
      schema: {
        params: IdParam,
        querystring: z.object({
          days: z.coerce
            .number()
            .int()
            .refine((d) => [7, 30, 90].includes(d))
            .default(30),
        }),
      },
    },
    async (req) => ok(req, await s.journeys.report(await req.tenant(), req.params.id, req.query)),
  );
  r.post("/journeys/:id/migrate", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.journeys.migrate(await req.tenant(), req.params.id)),
  );
  r.post(
    "/journeys/:id/test-run",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            contact_id: z.uuid(),
            events: z.enum(["happen", "time_out"]).optional(),
            send_emails: z.boolean().optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.journeys.testRun(await req.tenant(), req.params.id, req.body)),
  );
}
