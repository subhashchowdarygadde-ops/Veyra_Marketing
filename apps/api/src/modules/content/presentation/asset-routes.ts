import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ok } from "../../../shared/http.js";
import type { AssetService } from "../application/asset-service.js";

const IdParam = z.object({ id: z.uuid() });
const FolderName = z.string().trim().min(1).max(80);

/** Content › Assets (Content Studio, CNT-01). */
export function assetRoutes(app: FastifyInstance, assets: AssetService) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get("/asset-folders", async (req) => ok(req, await assets.folders(await req.tenant())));
  r.post(
    "/asset-folders",
    {
      schema: {
        body: z
          .object({
            name: FolderName,
            brand_id: z.uuid().nullable(),
            parent_id: z.uuid().nullable().optional(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await assets.createFolder(await req.tenant(), req.body));
    },
  );
  r.patch(
    "/asset-folders/:id",
    { schema: { params: IdParam, body: z.object({ name: FolderName }).strict() } },
    async (req) => ok(req, await assets.renameFolder(await req.tenant(), req.params.id, req.body.name)),
  );
  r.delete("/asset-folders/:id", { schema: { params: IdParam } }, async (req, reply) => {
    await assets.removeFolder(await req.tenant(), req.params.id);
    reply.code(204);
  });

  r.get(
    "/assets",
    {
      schema: {
        querystring: z.object({
          limit: z.coerce.number().int().min(1).max(100).default(48),
          cursor: z.string().max(200).optional(),
          brand_id: z.uuid().optional(),
          folder_id: z.union([z.uuid(), z.literal("none")]).optional(),
          q: z.string().trim().max(100).optional(),
          tag: z.string().trim().max(40).optional(),
          kind: z.enum(["image", "document"]).optional(),
        }),
      },
    },
    async (req) => {
      const page = await assets.list(await req.tenant(), req.query);
      return ok(req, page.items, { next_cursor: page.next_cursor });
    },
  );
  r.get("/assets/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await assets.get(await req.tenant(), req.params.id)),
  );
  r.post(
    "/assets/:id/register",
    { schema: { params: IdParam, body: z.object({ folder_id: z.uuid().nullable().optional() }).strict() } },
    async (req) => ok(req, await assets.register(await req.tenant(), req.params.id, req.body)),
  );
  r.patch(
    "/assets/:id",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            name: z.string().trim().min(1).max(200).optional(),
            alt_text: z.string().max(300).optional(),
            tags: z.array(z.string().max(40)).max(20).optional(),
            folder_id: z.uuid().nullable().optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await assets.update(await req.tenant(), req.params.id, req.body)),
  );
  r.delete("/assets/:id", { schema: { params: IdParam } }, async (req, reply) => {
    await assets.remove(await req.tenant(), req.params.id);
    reply.code(204);
  });
}
