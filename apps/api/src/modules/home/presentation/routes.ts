import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ok } from "../../../shared/http.js";
import type { HomeService } from "../application/home-service.js";
import { PERIODS, type Period } from "../domain/home.js";

export interface HomeServices {
  home: HomeService;
}

const KpiQuery = z.object({
  days: z.coerce
    .number()
    .int()
    .refine((d) => (PERIODS as readonly number[]).includes(d), { message: "Use 7, 30 or 90" })
    .default(30),
});

export function homeRoutes(app: FastifyInstance, s: HomeServices) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  r.get("/home/attention", async (req) => ok(req, await s.home.attention(await req.tenant())));
  r.get("/home/kpis", { schema: { querystring: KpiQuery } }, async (req) =>
    ok(req, await s.home.kpis(await req.tenant(), req.query.days as Period)),
  );
  r.get("/home/upcoming", async (req) => ok(req, await s.home.upcoming(await req.tenant())));
}
