import { EmailDocument, Section } from "@veyra-marketing/content-model";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ok } from "../../../shared/http.js";
import type { TemplateService } from "../application/template-service.js";

export interface ContentServices {
  templates: TemplateService;
}

const IdParam = z.object({ id: z.uuid() });
const Name = z.string().trim().min(1).max(120);
const Subject = z.string().max(200);
// The document's shape is checked here; how its parts fit (links, variables, images) is reported as
// issues by the content model's validateEmail.
const Doc = EmailDocument as unknown as z.ZodType<EmailDocument>;

export function contentRoutes(app: FastifyInstance, s: ContentServices) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    "/email-templates",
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
        await s.templates.list(await req.tenant(), {
          brand_id: req.query.brand_id,
          include_archived: req.query.include_archived === "true",
        }),
      ),
  );

  r.post(
    "/email-templates",
    {
      schema: {
        body: z
          .object({
            name: Name,
            brand_id: z.uuid(),
            subject: Subject.optional(),
            preheader: Subject.optional(),
            document: Doc.optional(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      const t = await s.templates.create(await req.tenant(), req.body);
      reply.code(201);
      return ok(req, t);
    },
  );

  r.get("/email-templates/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.templates.get(await req.tenant(), req.params.id)),
  );

  r.patch(
    "/email-templates/:id",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            name: Name.optional(),
            subject: Subject.optional(),
            preheader: Subject.optional(),
            document: Doc.optional(),
            version: z.number().int().positive().optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.templates.update(await req.tenant(), req.params.id, req.body)),
  );

  r.post(
    "/email-templates/:id/duplicate",
    { schema: { params: IdParam, body: z.object({ name: Name.optional() }).strict().optional() } },
    async (req, reply) => {
      const t = await s.templates.duplicate(await req.tenant(), req.params.id, req.body ?? {});
      reply.code(201);
      return ok(req, t);
    },
  );

  r.post("/email-templates/:id/archive", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.templates.archive(await req.tenant(), req.params.id)),
  );

  r.post("/email-templates/:id/restore", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.templates.restore(await req.tenant(), req.params.id)),
  );

  r.post(
    "/email-templates/:id/preview",
    { schema: { params: IdParam, body: z.object({ contact_id: z.uuid().optional() }).strict().optional() } },
    async (req) =>
      ok(
        req,
        await s.templates.preview(await req.tenant(), {
          template_id: req.params.id,
          contact_id: req.body?.contact_id,
        }),
      ),
  );

  // Unsaved editor content: renders what is on screen without saving it.
  r.post(
    "/email-preview",
    {
      schema: {
        body: z
          .object({
            brand_id: z.uuid(),
            subject: Subject,
            preheader: Subject,
            document: Doc,
            contact_id: z.uuid().optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.templates.preview(await req.tenant(), req.body)),
  );

  r.get(
    "/saved-sections",
    { schema: { querystring: z.object({ brand_id: z.uuid().optional() }) } },
    async (req) => ok(req, await s.templates.listSections(await req.tenant(), req.query)),
  );

  r.post(
    "/saved-sections",
    {
      schema: {
        body: z
          .object({ name: Name, brand_id: z.uuid(), section: Section as unknown as z.ZodType<Section> })
          .strict(),
      },
    },
    async (req, reply) => {
      const created = await s.templates.createSection(await req.tenant(), req.body);
      reply.code(201);
      return ok(req, created);
    },
  );

  r.delete("/saved-sections/:id", { schema: { params: IdParam } }, async (req, reply) => {
    await s.templates.removeSection(await req.tenant(), req.params.id);
    reply.code(204);
  });
}
