import { z } from "zod";

/** Worker configuration, validated at start-up. Documented in .env.example. */
const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().url(),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(5),
  CELL_ID: z
    .string()
    .regex(/^[a-z0-9-]{2,32}$/)
    .default("local"),
  /**
   * System email transport: smtp (Mailpit locally; SES SMTP in AWS once approved) or log (development
   * only: prints the message instead of sending it).
   */
  EMAIL_TRANSPORT: z.enum(["smtp", "log"]).default("smtp"),
  SMTP_URL: z.string().default("smtp://localhost:1025"),
  EMAIL_FROM: z.string().default("VEYRA Marketing <no-reply@marketing.veyra.local>"),
  LOG_LEVEL: z.enum(["error", "warn", "info", "debug"]).default("info"),
});

export type WorkerConfig = z.infer<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success)
    throw new Error(
      `Invalid configuration: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
    );
  const c = parsed.data;
  if (c.NODE_ENV === "production" && c.EMAIL_TRANSPORT === "log")
    throw new Error("EMAIL_TRANSPORT=log is not allowed in production");
  return c;
}
