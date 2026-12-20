import { EmailDocument } from "@veyra-marketing/content-model";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ok } from "../../../shared/http.js";
import type { CampaignService } from "../application/campaign-service.js";

export interface CampaignServices {
  campaigns: CampaignService;
}

const IdParam = z.object({ id: z.uuid() });
const Doc = EmailDocument as unknown as z.ZodType<EmailDocument>;
const Ids = z.array(z.uuid()).max(20);
const Status = z.enum([
  "draft",
  "in_review",
  "scheduled",
  "sending",
  "paused",
  "completed",
  "cancelled",
  "failed",
]);
const Comment = z.string().max(2000);

export function campaignRoutes(app: FastifyInstance, s: CampaignServices) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    "/campaigns",
    {
      schema: {
        querystring: z.object({
          status: Status.optional(),
          brand_id: z.uuid().optional(),
          include_archived: z.enum(["true", "false"]).optional(),
        }),
      },
    },
    async (req) =>
      ok(
        req,
        await s.campaigns.list(await req.tenant(), {
          status: req.query.status,
          brand_id: req.query.brand_id,
          include_archived: req.query.include_archived === "true",
        }),
      ),
  );
  r.post(
    "/campaigns",
    {
      schema: {
        body: z
          .object({
            name: z.string().max(120),
            brand_id: z.uuid(),
            template_id: z.uuid().nullable().optional(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      const c = await s.campaigns.create(await req.tenant(), req.body);
      reply.code(201);
      return ok(req, c);
    },
  );
  r.get("/campaigns/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.campaigns.get(await req.tenant(), req.params.id)),
  );
  r.patch(
    "/campaigns/:id",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            name: z.string().max(120).optional(),
            objective: z.string().max(500).nullable().optional(),
            sender_identity_id: z.uuid().nullable().optional(),
            subject: z.string().max(200).optional(),
            preheader: z.string().max(200).optional(),
            document: Doc.optional(),
            audience: z
              .object({
                include_lists: Ids,
                include_segments: Ids,
                exclude_lists: Ids,
                exclude_segments: Ids,
              })
              .strict()
              .optional(),
            utm: z
              .object({
                source: z.string().max(100),
                medium: z.string().max(100),
                campaign: z.string().max(100),
              })
              .strict()
              .nullable()
              .optional(),
            track_clicks: z.boolean().optional(),
            track_opens: z.boolean().optional(),
            ab_test: z
              .object({
                subject_b: z.string().max(200),
                preheader_b: z.string().max(200).optional(),
                test_percent: z.number().int(),
                metric: z.enum(["opens", "clicks"]),
                wait_hours: z.number().int(),
              })
              .strict()
              .nullable()
              .optional(),
            send_time: z.enum(["organization", "contact_local"]).optional(),
            scheduled_at: z.iso.datetime({ offset: true }).nullable().optional(),
            version: z.number().int().positive().optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.campaigns.update(await req.tenant(), req.params.id, req.body)),
  );
  r.post("/campaigns/:id/duplicate", { schema: { params: IdParam } }, async (req, reply) => {
    const c = await s.campaigns.duplicate(await req.tenant(), req.params.id);
    reply.code(201);
    return ok(req, c);
  });
  r.post("/campaigns/:id/archive", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.campaigns.setArchived(await req.tenant(), req.params.id, true)),
  );
  r.post("/campaigns/:id/restore", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.campaigns.setArchived(await req.tenant(), req.params.id, false)),
  );
  r.get("/campaigns/:id/readiness", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.campaigns.readiness(await req.tenant(), req.params.id)),
  );
  r.post(
    "/campaigns/:id/check-links",
    {
      schema: {
        params: IdParam,
        body: z.object({ fresh: z.boolean().optional() }).strict().optional(),
      },
    },
    async (req) =>
      ok(req, await s.campaigns.checkLinks(await req.tenant(), req.params.id, { fresh: req.body?.fresh })),
  );
  r.post(
    "/campaigns/:id/test-send",
    {
      schema: {
        params: IdParam,
        body: z.object({ to: z.array(z.string().max(254)).min(1).max(10) }).strict(),
      },
    },
    async (req, reply) => {
      const result = await s.campaigns.sendTest(await req.tenant(), req.params.id, req.body);
      reply.code(202);
      return ok(req, result);
    },
  );

  const commentBody = z.object({ comment: Comment.nullable().optional() }).strict();
  r.post("/campaigns/:id/submit", { schema: { params: IdParam, body: commentBody } }, async (req) =>
    ok(req, await s.campaigns.submit(await req.tenant(), req.params.id, req.body)),
  );
  r.post("/campaigns/:id/approve", { schema: { params: IdParam, body: commentBody } }, async (req) =>
    ok(req, await s.campaigns.approve(await req.tenant(), req.params.id, req.body)),
  );
  r.post(
    "/campaigns/:id/reject",
    { schema: { params: IdParam, body: z.object({ comment: Comment }).strict() } },
    async (req) => ok(req, await s.campaigns.reject(await req.tenant(), req.params.id, req.body)),
  );
  r.post("/campaigns/:id/withdraw", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.campaigns.withdraw(await req.tenant(), req.params.id)),
  );

  r.post(
    "/campaigns/:id/launch",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            confirm_count: z.number().int().min(0).optional(),
            version: z.number().int().positive().optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.campaigns.launch(await req.tenant(), req.params.id, req.body)),
  );
  r.post("/campaigns/:id/unschedule", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.campaigns.unschedule(await req.tenant(), req.params.id)),
  );
  r.post("/campaigns/:id/pause", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.campaigns.pause(await req.tenant(), req.params.id)),
  );
  r.post("/campaigns/:id/resume", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.campaigns.resume(await req.tenant(), req.params.id)),
  );
  r.post("/campaigns/:id/cancel", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.campaigns.cancel(await req.tenant(), req.params.id)),
  );
  r.get("/campaigns/:id/report", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.campaigns.report(await req.tenant(), req.params.id)),
  );
  r.get("/campaigns/:id/report.csv", { schema: { params: IdParam } }, async (req, reply) => {
    const f = await s.campaigns.reportCsv(await req.tenant(), req.params.id);
    return reply
      .type("text/csv; charset=utf-8")
      .header("Content-Disposition", `attachment; filename="${f.name}"`)
      .header("Cache-Control", "no-store")
      .send(f.csv);
  });
  r.get(
    "/campaigns/:id/recipients",
    {
      schema: {
        params: IdParam,
        querystring: z.object({
          status: z.enum(["pending", "held", "queued", "excluded", "skipped"]).optional(),
          cursor: z.uuid().optional(),
          limit: z.coerce.number().int().min(1).max(100).default(50),
        }),
      },
    },
    async (req) => {
      const page = await s.campaigns.recipients(await req.tenant(), req.params.id, req.query);
      return ok(req, page.data, { next_cursor: page.next_cursor });
    },
  );

  r.get("/campaign-settings", async (req) => ok(req, await s.campaigns.getSettings(await req.tenant())));
  r.put(
    "/campaign-settings",
    {
      schema: {
        body: z
          .object({
            approval_required: z.boolean(),
            confirm_threshold: z.number().int().min(1).max(100_000_000),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.campaigns.updateSettings(await req.tenant(), req.body)),
  );
}
