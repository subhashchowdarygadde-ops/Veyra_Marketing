import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ok } from "../../../shared/http.js";
import { PageQuery } from "../../../shared/pagination.js";
import type { TextService } from "../application/text-service.js";

const IdParam = z.object({ id: z.uuid() });
const Channel = z.enum(["sms", "whatsapp"]);
const Category = z.enum(["marketing", "utility"]);
const Language = z.string().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, "Use a language code such as en or pt_BR");
const Name = z.string().trim().min(1).max(120);
const Body = z.string().max(2000);

/** SMS and WhatsApp text templates and their test inbox (Phase 6). */
export function textRoutes(app: FastifyInstance, texts: TextService) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    "/text-templates",
    {
      schema: {
        querystring: z.object({
          channel: Channel.optional(),
          brand_id: z.uuid().optional(),
          archived: z.enum(["true", "false"]).optional(),
        }),
      },
    },
    async (req) =>
      ok(
        req,
        await texts.list(await req.tenant(), {
          channel: req.query.channel,
          brand_id: req.query.brand_id,
          archived: req.query.archived === "true",
        }),
      ),
  );
  r.post(
    "/text-templates",
    {
      schema: {
        body: z
          .object({
            brand_id: z.uuid(),
            channel: Channel,
            name: Name,
            body: Body.optional(),
            whatsapp_category: Category.optional(),
            language: Language.optional(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await texts.create(await req.tenant(), req.body));
    },
  );
  r.get("/text-templates/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await texts.get(await req.tenant(), req.params.id)),
  );
  r.patch(
    "/text-templates/:id",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            name: Name.optional(),
            body: Body.optional(),
            whatsapp_category: Category.optional(),
            language: Language.optional(),
            version: z.number().int().positive().optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await texts.update(await req.tenant(), req.params.id, req.body)),
  );
  r.post("/text-templates/:id/archive", { schema: { params: IdParam } }, async (req) =>
    ok(req, await texts.setArchived(await req.tenant(), req.params.id, true)),
  );
  r.post("/text-templates/:id/restore", { schema: { params: IdParam } }, async (req) =>
    ok(req, await texts.setArchived(await req.tenant(), req.params.id, false)),
  );
  r.post(
    "/text-templates/:id/test-send",
    { schema: { params: IdParam, body: z.object({ to_phone: z.string().trim().max(20) }).strict() } },
    async (req) => ok(req, await texts.testSend(await req.tenant(), req.params.id, req.body.to_phone)),
  );
  r.post(
    "/text-preview",
    { schema: { body: z.object({ brand_id: z.uuid(), channel: Channel, body: Body }).strict() } },
    async (req) => ok(req, await texts.preview(await req.tenant(), req.body)),
  );
  r.get("/captured-texts", { schema: { querystring: PageQuery } }, async (req) => {
    const page = await texts.listCaptured(await req.tenant(), req.query);
    return ok(req, page.items, { next_cursor: page.next_cursor });
  });
}
