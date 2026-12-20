import { EmailDocument, PageDocument, Section } from "@veyra-marketing/content-model";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ok } from "../../../shared/http.js";
import type { PageDomainService } from "../application/page-domain-service.js";
import type { PageService } from "../application/page-service.js";
import type { TemplateService } from "../application/template-service.js";

export interface ContentServices {
  templates: TemplateService;
  pages: PageService;
  pageDomains: PageDomainService;
}

const IdParam = z.object({ id: z.uuid() });
const Name = z.string().trim().min(1).max(120);
const Subject = z.string().max(200);
// The document's shape is checked here; how its parts fit (links, variables, images) is reported as
// issues by the content model's validateEmail.
const Doc = EmailDocument as unknown as z.ZodType<EmailDocument>;
const PageDoc = PageDocument as unknown as z.ZodType<PageDocument>;
const Slug = z.string().min(1).max(64);
const VersionParams = z.object({ id: z.uuid(), versionId: z.uuid() });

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

  // ----- landing pages (LP-01)
  r.get(
    "/landing-pages",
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
        await s.pages.list(await req.tenant(), {
          brand_id: req.query.brand_id,
          include_archived: req.query.include_archived === "true",
        }),
      ),
  );

  r.post(
    "/landing-pages",
    {
      schema: {
        body: z
          .object({
            name: Name,
            brand_id: z.uuid(),
            slug: Slug.optional(),
            title: z.string().max(70).optional(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      const p = await s.pages.create(await req.tenant(), req.body);
      reply.code(201);
      return ok(req, p);
    },
  );

  r.get("/landing-pages/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.pages.get(await req.tenant(), req.params.id)),
  );

  r.patch(
    "/landing-pages/:id",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            name: Name.optional(),
            slug: Slug.optional(),
            title: z.string().max(70).optional(),
            description: z.string().max(300).optional(),
            og_image_file_id: z.uuid().nullable().optional(),
            canonical_url: z
              .string()
              .max(2000)
              .regex(/^https:\/\/\S+$/, "Use a full https:// address")
              .nullable()
              .optional(),
            noindex: z.boolean().optional(),
            document: PageDoc.optional(),
            version: z.number().int().positive().optional(),
            domain_id: z.uuid().nullable().optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await s.pages.update(await req.tenant(), req.params.id, req.body)),
  );

  // ----- custom domains for landing pages (5c)
  r.get("/page-domains", async (req) => ok(req, await s.pageDomains.list(await req.tenant())));
  r.post(
    "/page-domains",
    { schema: { body: z.object({ hostname: z.string().max(300) }).strict() } },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await s.pageDomains.create(await req.tenant(), req.body));
    },
  );
  r.get("/page-domains/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.pageDomains.get(await req.tenant(), req.params.id)),
  );
  r.post("/page-domains/:id/verify", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.pageDomains.verify(await req.tenant(), req.params.id)),
  );
  r.delete("/page-domains/:id", { schema: { params: IdParam } }, async (req, reply) => {
    await s.pageDomains.remove(await req.tenant(), req.params.id);
    reply.code(204);
  });

  r.post("/landing-pages/:id/publish", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.pages.publish(await req.tenant(), req.params.id)),
  );
  r.post("/landing-pages/:id/unpublish", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.pages.unpublish(await req.tenant(), req.params.id)),
  );
  r.post("/landing-pages/:id/archive", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.pages.archive(await req.tenant(), req.params.id)),
  );
  r.post("/landing-pages/:id/restore", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.pages.restore(await req.tenant(), req.params.id)),
  );
  r.get("/landing-pages/:id/versions", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.pages.versions(await req.tenant(), req.params.id)),
  );
  r.post(
    "/landing-pages/:id/versions/:versionId/restore",
    { schema: { params: VersionParams } },
    async (req) =>
      ok(req, await s.pages.restoreVersion(await req.tenant(), req.params.id, req.params.versionId)),
  );

  r.get(
    "/landing-pages/:id/report",
    {
      schema: {
        params: IdParam,
        querystring: z.object({ days: z.enum(["7", "30", "90"]).default("30") }),
      },
    },
    async (req) =>
      ok(req, await s.pages.report(await req.tenant(), req.params.id, Number(req.query.days) as 7 | 30 | 90)),
  );

  r.post(
    "/landing-page-preview",
    { schema: { body: z.object({ brand_id: z.uuid(), document: PageDoc }).strict() } },
    async (req) => ok(req, await s.pages.preview(await req.tenant(), req.body)),
  );
}

/** Public: a live landing page by its address. No session, API key or CSRF. */
export function publicPageRoutes(app: FastifyInstance, pages: PageService, rateLimit: number) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  r.get(
    "/public/pages/:org/:slug",
    {
      config: { public: true, anonymous: true, rateLimit: { max: rateLimit, timeWindow: "1 minute" } },
      schema: { params: z.object({ org: z.string().max(64), slug: z.string().max(64) }) },
    },
    async (req) => ok(req, await pages.publicPage(req.params.org, req.params.slug)),
  );
  // A page on a verified custom domain, by the host the visitor asked for (the web app passes it).
  r.get(
    "/public/hosts/:host/pages/:slug",
    {
      config: { public: true, anonymous: true, rateLimit: { max: rateLimit, timeWindow: "1 minute" } },
      schema: { params: z.object({ host: z.string().max(260), slug: z.string().max(64) }) },
    },
    async (req) => ok(req, await pages.publicPageOnHost(req.params.host, req.params.slug)),
  );
  // Sent by the page in the visitor's browser once it has loaded (cookieless analytics).
  r.post(
    "/public/pages/:org/:slug/view",
    {
      config: { public: true, anonymous: true, rateLimit: { max: rateLimit, timeWindow: "1 minute" } },
      schema: {
        params: z.object({ org: z.string().max(64), slug: z.string().max(64) }),
        body: z
          .object({ referrer: z.string().max(2000).optional(), utm_source: z.string().max(200).optional() })
          .strict(),
      },
    },
    async (req, reply) => {
      await pages.recordView(req.params.org, req.params.slug, {
        ...req.body,
        ip: req.ip ?? null,
        userAgent: req.headers["user-agent"] ?? null,
      });
      reply.code(204);
    },
  );
}
