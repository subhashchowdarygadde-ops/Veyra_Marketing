import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ok } from "../../../shared/http.js";
import type { AssistService } from "../application/assist-service.js";
import { ASSIST_MAX_INPUT, ASSIST_TASKS, ASSIST_TONES, type AssistTask } from "../domain/assist.js";

const TASKS = Object.keys(ASSIST_TASKS) as [AssistTask, ...AssistTask[]];

/** Writing assist (AI-01). Suggestions are limited per member to keep cost and abuse in check. */
export function assistRoutes(app: FastifyInstance, assist: AssistService) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  r.get("/assist/status", async (req) => ok(req, assist.status(await req.tenant())));
  r.post(
    "/assist/suggestions",
    {
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
      schema: {
        body: z
          .object({
            task: z.enum(TASKS),
            text: z.string().trim().min(1).max(ASSIST_MAX_INPUT),
            brand_id: z.uuid(),
            tone: z.enum(ASSIST_TONES).optional(),
            language: z
              .string()
              .regex(/^[a-z]{2,3}([_-][A-Z]{2})?$/)
              .optional(),
          })
          .strict(),
      },
    },
    async (req) => ok(req, await assist.suggest(await req.tenant(), req.body)),
  );
}
