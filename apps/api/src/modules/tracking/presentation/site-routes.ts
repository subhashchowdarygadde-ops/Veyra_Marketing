import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { AppError } from "../../../shared/errors.js";
import { ok } from "../../../shared/http.js";
import type { SiteService } from "../application/site-service.js";

const IdParam = z.object({ id: z.uuid() });
const KeyParam = z.object({ key: z.string().min(1).max(60) });
const Name = z.string().trim().min(1).max(120);
const Origins = z.array(z.string().max(200)).max(20);
const Consent = z.enum(["opt_in", "opt_out"]);

const BrowserEvent = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("page_view"),
      url: z.string().max(2000),
      title: z.string().max(500).optional(),
      referrer: z.string().max(2000).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("event"),
      name: z.string().max(64),
      properties: z.record(z.string().max(64), z.unknown()).optional(),
    })
    .strict(),
]);

/** Settings › Website tracking, and the public endpoint the snippet (t.js) posts to. */
export function siteRoutes(app: FastifyInstance, sites: SiteService, publicRateLimit: number) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get("/tracking-sites", async (req) => ok(req, await sites.list(await req.tenant())));
  r.post(
    "/tracking-sites",
    {
      schema: {
        body: z.object({ name: Name, allowed_origins: Origins, consent_mode: Consent.optional() }).strict(),
      },
    },
    async (req, reply) => {
      reply.code(201);
      return ok(req, await sites.create(await req.tenant(), req.body));
    },
  );
  r.get("/tracking-sites/:id", { schema: { params: IdParam } }, async (req) =>
    ok(req, await sites.get(await req.tenant(), req.params.id)),
  );
  r.patch(
    "/tracking-sites/:id",
    {
      schema: {
        params: IdParam,
        body: z
          .object({
            name: Name.optional(),
            allowed_origins: Origins.optional(),
            consent_mode: Consent.optional(),
            status: z.enum(["active", "disabled"]).optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await sites.update(await req.tenant(), req.params.id, req.body)),
  );
  r.delete("/tracking-sites/:id", { schema: { params: IdParam } }, async (req, reply) => {
    await sites.remove(await req.tenant(), req.params.id);
    reply.code(204);
  });

  // ----- public: the snippet -----

  const anonymous = {
    public: true,
    anonymous: true,
    rateLimit: { max: publicRateLimit, timeWindow: "1 minute" },
  };

  /** CORS: only the site's own addresses get an Access-Control-Allow-Origin; others are refused. */
  async function cors(req: FastifyRequest<{ Params: { key: string } }>, reply: FastifyReply) {
    const origin = req.headers.origin;
    reply.header("vary", "Origin").header("cross-origin-resource-policy", "cross-origin");
    if (!(await sites.siteFor(req.params.key, origin)))
      throw new AppError("forbidden", "This site cannot send events with this key");
    reply
      .header("access-control-allow-origin", origin!)
      .header("access-control-allow-methods", "POST")
      .header("access-control-allow-headers", "content-type")
      .header("access-control-max-age", "600");
  }

  r.options(
    "/public/collect/:key",
    { schema: { params: KeyParam }, config: anonymous },
    async (req, reply) => {
      await cors(req, reply);
      return reply.code(204).send();
    },
  );

  r.post(
    "/public/collect/:key",
    {
      schema: {
        params: KeyParam,
        body: z
          .object({
            anonymous_id: z.string().max(64),
            consent: z.literal("granted").optional(),
            events: z.array(BrowserEvent).min(1).max(20),
          })
          .strict(),
      },
      config: anonymous,
    },
    async (req, reply) => {
      await cors(req, reply);
      // Global Privacy Control: the browser asks not to be tracked, whatever the snippet does.
      if (req.headers["sec-gpc"] === "1") return reply.code(204).send();
      await sites.collect(req.params.key, req.headers.origin, req.body);
      return reply.code(204).send();
    },
  );
}
