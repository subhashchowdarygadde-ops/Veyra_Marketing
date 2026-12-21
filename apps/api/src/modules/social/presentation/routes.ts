import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ok } from "../../../shared/http.js";
import type { PostService } from "../application/post-service.js";
import type { PublishService } from "../application/publish-service.js";
import { NETWORK_KEYS, NETWORKS, lengthFor } from "../domain/rules.js";

const IdParam = z.object({ id: z.uuid() });
const Network = z.enum(NETWORK_KEYS as [keyof typeof NETWORKS, ...(keyof typeof NETWORKS)[]]);
const HttpsUrl = z
  .string()
  .trim()
  .max(2000)
  .refine((v) => /^https:\/\/[^\s]+$/i.test(v), "Use an https:// address");

const PostFields = {
  networks: z.array(Network).min(1).max(4),
  body: z.string().max(63206),
  media_file_ids: z.array(z.uuid()).max(10),
  link_url: HttpsUrl.nullable(),
  scheduled_at: z.coerce.date().nullable(),
};

/** Social posts (SOC-01). */
export function socialRoutes(app: FastifyInstance, deps: { posts: PostService; publishing: PublishService }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { posts, publishing } = deps;

  /** Each network's connection (connected, disconnected or not configured), with what it means. */
  r.get("/social-connections", async (req) => ok(req, await publishing.connections(await req.tenant())));
  r.get("/social-posts/:id/publications", { schema: { params: IdParam } }, async (req) =>
    ok(req, await publishing.publications(await req.tenant(), req.params.id)),
  );
  r.post("/social-posts/:id/schedule", { schema: { params: IdParam } }, async (req) =>
    ok(req, await publishing.schedule(await req.tenant(), req.params.id)),
  );
  r.post("/social-posts/:id/unschedule", { schema: { params: IdParam } }, async (req) => {
    const ctx = await req.tenant();
    await publishing.unschedule(ctx, req.params.id);
    return ok(req, await posts.get(ctx, req.params.id));
  });

  /** The networks' rules, so the editor counts characters the way each network does. */
  r.get("/social-networks", async (req) => {
    await req.tenant();
    return ok(
      req,
      NETWORK_KEYS.map((key) => ({ key, ...NETWORKS[key] })),
    );
  });
  r.post(
    "/social-networks/count",
    {
      schema: {
        body: z
          .object({ body: z.string().max(63206), link_url: z.string().max(2000).nullable().optional() })
          .strict(),
      },
    },
    async (req) => {
      await req.tenant();
      return ok(
        req,
        Object.fromEntries(
          NETWORK_KEYS.map((n) => [n, lengthFor(n, req.body.body, req.body.link_url ?? null)]),
        ),
      );
    },
  );

  r.get(
    "/social-posts",
    {
      schema: {
        querystring: z.object({
          from: z.coerce.date().optional(),
          to: z.coerce.date().optional(),
          brand_id: z.uuid().optional(),
          status: z.enum(["draft", "in_review", "approved", "archived"]).optional(),
        }),
      },
    },
    async (req) => ok(req, await posts.list(await req.tenant(), req.query)),
  );
  r.post(
    "/social-posts",
    {
      schema: {
        body: z
          .object({
            brand_id: z.uuid(),
            networks: PostFields.networks,
            body: PostFields.body.optional(),
            media_file_ids: PostFields.media_file_ids.optional(),
            link_url: PostFields.link_url.optional(),
            scheduled_at: PostFields.scheduled_at.optional(),
          })
          .strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await posts.create(await req.tenant(), req.body));
    },
  );
  r.get("/social-posts/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await posts.get(await req.tenant(), req.params.id)),
  );
  r.patch(
    "/social-posts/:id",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            networks: PostFields.networks.optional(),
            body: PostFields.body.optional(),
            media_file_ids: PostFields.media_file_ids.optional(),
            link_url: PostFields.link_url.optional(),
            scheduled_at: PostFields.scheduled_at.optional(),
            version: z.number().int().positive().optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await posts.update(await req.tenant(), req.params.id, req.body)),
  );
  r.post("/social-posts/:id/submit", { schema: { params: IdParam } }, async (req) =>
    ok(req, await posts.submit(await req.tenant(), req.params.id)),
  );
  r.post("/social-posts/:id/approve", { schema: { params: IdParam } }, async (req) =>
    ok(req, await posts.approve(await req.tenant(), req.params.id)),
  );
  r.post(
    "/social-posts/:id/request-changes",
    { schema: { params: IdParam, body: z.object({ note: z.string().trim().min(1).max(1000) }).strict() } },
    async (req) => ok(req, await posts.requestChanges(await req.tenant(), req.params.id, req.body.note)),
  );
  r.post("/social-posts/:id/archive", { schema: { params: IdParam } }, async (req) =>
    ok(req, await posts.archive(await req.tenant(), req.params.id)),
  );
  r.post("/social-posts/:id/restore", { schema: { params: IdParam } }, async (req) =>
    ok(req, await posts.restore(await req.tenant(), req.params.id)),
  );
}
