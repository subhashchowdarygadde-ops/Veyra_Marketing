import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { notFound } from "../../../shared/errors.js";
import { ok } from "../../../shared/http.js";
import { PageQuery } from "../../../shared/pagination.js";
import type { ApiKeyService } from "../application/api-key-service.js";
import type { AuditService } from "../application/audit-service.js";
import type { EntitlementService } from "../application/entitlement-service.js";
import type { FileService } from "../application/file-service.js";
import { contentDisposition } from "../infrastructure/storage.js";

export interface PlatformServices {
  apiKeys: ApiKeyService;
  entitlements: EntitlementService;
  files: FileService;
  audit: AuditService;
}

const IdParam = z.object({ id: z.uuid() });

export function platformRoutes(app: FastifyInstance, s: PlatformServices) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  // ----- plan and usage -----
  r.get("/usage", async (req) => ok(req, await s.entitlements.usage(await req.tenant())));

  // ----- API keys -----
  r.get("/api-keys", async (req) => ok(req, await s.apiKeys.list(await req.tenant())));

  r.post(
    "/api-keys",
    {
      schema: {
        body: z
          .object({
            name: z.string().trim().min(1).max(120),
            permissions: z.array(z.string().max(64)).min(1).max(100),
            brand_access: z.enum(["all", "selected"]).default("all"),
            brand_ids: z.array(z.uuid()).max(500).optional(),
            expires_at: z.coerce.date().nullable().optional(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      const key = await s.apiKeys.create(await req.tenant(), req.body);
      reply.code(201);
      reply.header("cache-control", "no-store");
      return ok(req, key);
    },
  );

  r.delete("/api-keys/:id", { schema: { params: IdParam } }, async (req, reply) => {
    await s.apiKeys.revoke(await req.tenant(), req.params.id);
    reply.code(204);
  });

  // ----- audit log -----
  r.get(
    "/audit-logs",
    {
      schema: {
        querystring: PageQuery.extend({
          action: z.string().max(100).optional(),
          subject_type: z.string().max(50).optional(),
          subject_id: z.uuid().optional(),
          actor_id: z.uuid().optional(),
        }),
      },
    },
    async (req) => {
      const page = await s.audit.list(await req.tenant(), req.query);
      return ok(req, page.items, { next_cursor: page.next_cursor });
    },
  );

  // ----- files -----
  r.post(
    "/files",
    {
      schema: {
        body: z
          .object({
            filename: z
              .string()
              .trim()
              .min(1)
              .max(255)
              .refine(
                (f) => !/[\\/]/.test(f) && ![...f].some((ch) => ch.charCodeAt(0) < 32),
                "Invalid file name",
              ),
            mime_type: z.string().max(127),
            size_bytes: z.number().int().positive(),
            purpose: z.enum(["asset", "import", "export", "attachment"]).default("asset"),
            brand_id: z.uuid().nullable(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      const created = await s.files.create(await req.tenant(), req.body);
      reply.code(201);
      return ok(req, created);
    },
  );

  r.get(
    "/files",
    { schema: { querystring: PageQuery.extend({ brand_id: z.uuid().optional() }) } },
    async (req) => {
      const page = await s.files.list(await req.tenant(), req.query);
      return ok(req, page.items, { next_cursor: page.next_cursor });
    },
  );

  r.get("/files/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.files.get(await req.tenant(), req.params.id)),
  );

  r.post("/files/:id/complete", { schema: { params: IdParam } }, async (req) =>
    ok(req, await s.files.complete(await req.tenant(), req.params.id)),
  );

  r.get("/files/:id/download", { schema: { params: IdParam } }, async (req) =>
    ok(req, { url: await s.files.downloadUrl(await req.tenant(), req.params.id) }),
  );

  r.delete("/files/:id", { schema: { params: IdParam } }, async (req, reply) => {
    await s.files.remove(await req.tenant(), req.params.id);
    reply.code(204);
  });

  // Images in emails: fetched by mail clients without credentials; the signed link names one image.
  r.get(
    "/public/images/:id/:sig",
    {
      schema: { params: z.object({ id: z.uuid(), sig: z.string().regex(/^[A-Za-z0-9_-]{32}$/) }) },
      config: { public: true, anonymous: true },
    },
    async (req, reply) => {
      const img = await s.files.readPublicImage(req.params.id, req.params.sig);
      if (!img) throw notFound("Image");
      reply
        .header("content-type", img.mimeType)
        .header("content-length", String(img.size))
        .header("cache-control", "public, max-age=31536000, immutable")
        .header("x-content-type-options", "nosniff")
        .header("cross-origin-resource-policy", "cross-origin");
      return reply.send(img.stream);
    },
  );

  r.get("/files/:id/content", { schema: { params: IdParam } }, async (req, reply) => {
    const c = await s.files.readContent(await req.tenant(), req.params.id);
    reply
      .header("content-type", c.mimeType)
      .header("content-length", String(c.size))
      .header("content-disposition", contentDisposition(c.filename))
      .header("cache-control", "private, no-store");
    return reply.send(c.stream);
  });

  // Upload through the API (local storage only): the raw body is streamed to storage, not buffered.
  app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", (_req, payload, done) => done(null, payload));
    scope
      .withTypeProvider<ZodTypeProvider>()
      .put("/files/:id/content", { schema: { params: IdParam } }, async (req, reply) => {
        const length = req.headers["content-length"] ? Number(req.headers["content-length"]) : null;
        await s.files.writeContent(
          await req.tenant(),
          req.params.id,
          req.body as never,
          Number.isFinite(length) ? length : null,
        );
        reply.code(204);
      });
  });
}
