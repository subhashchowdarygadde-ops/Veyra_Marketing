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
  /** Marketing email sending, as for the API (ADR-0010): capture, allowlist, or live (refused). */
  SENDING_MODE: z.enum(["capture", "allowlist", "live"]).default("capture"),
  SENDING_ALLOWLIST: z.string().default(""),
  SES_CONFIGURATION_SET: z.string().optional(),
  DNS_TEST_DOMAINS: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  /** Development and tests: webhooks may go to http:// and private addresses (never in production). */
  WEBHOOKS_ALLOW_PRIVATE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  LOG_LEVEL: z.enum(["error", "warn", "info", "debug"]).default("info"),
  /**
   * The same values as the API's: campaign emails carry unsubscribe and preference links signed with
   * SESSION_SECRET (the API verifies them) and point at the public web and API addresses.
   */
  SESSION_SECRET: z.string().min(32),
  /** As for the API: earlier SESSION_SECRET values after a rotation; open webhook secrets sealed before it. */
  SESSION_SECRET_PREVIOUS: z.string().default(""),
  /** Error monitoring, as for the API: empty means off. */
  SENTRY_DSN: z.union([z.literal(""), z.string().url()]).default(""),
  SENTRY_ENVIRONMENT: z
    .string()
    .regex(/^[a-z0-9-]{1,32}$/)
    .optional(),
  SENTRY_RELEASE: z.string().max(100).optional(),
  API_PUBLIC_URL: z.string().url().default("http://localhost:4000"),
  WEB_PUBLIC_URL: z.string().url().default("http://localhost:3000"),
  /**
   * Where tracked links and the open pixel point (a host that routes to the API, such as
   * https://t.example.com). Empty: API_PUBLIC_URL. Same value in the API and the worker.
   */
  TRACKING_PUBLIC_URL: z.union([z.literal(""), z.string().url()]).default(""),
  /** Object storage, as for the API (imports read uploaded files; exports write files). */
  STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
  STORAGE_LOCAL_DIR: z.string().default(".data/files"),
  S3_BUCKET: z.string().optional(),
  S3_ENDPOINT: z.string().url().optional(),
  AWS_REGION: z
    .string()
    .regex(/^[a-z]{2}-[a-z]+-[0-9]$/)
    .optional(),
});

export type WorkerConfig = z.infer<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  // An empty value (KEY= in .env) means "not set", as for the API.
  const parsed = EnvSchema.safeParse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== "")));
  if (!parsed.success)
    throw new Error(
      `Invalid configuration: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
    );
  const c = parsed.data;
  if (c.NODE_ENV === "production" && c.EMAIL_TRANSPORT === "log")
    throw new Error("EMAIL_TRANSPORT=log is not allowed in production");
  if (c.STORAGE_DRIVER === "s3" && (!c.S3_BUCKET || !c.AWS_REGION))
    throw new Error("S3_BUCKET and AWS_REGION are required when STORAGE_DRIVER=s3");
  if (c.NODE_ENV === "production" && c.DNS_TEST_DOMAINS)
    throw new Error("DNS_TEST_DOMAINS is not allowed in production");
  if (c.NODE_ENV === "production" && c.WEBHOOKS_ALLOW_PRIVATE)
    throw new Error("WEBHOOKS_ALLOW_PRIVATE is not allowed in production");
  if (
    c.NODE_ENV === "production" &&
    (c.SESSION_SECRET.length < 48 || c.SESSION_SECRET.startsWith("replace-"))
  )
    throw new Error("SESSION_SECRET must be a long random value in production (48+ characters)");
  if (c.NODE_ENV === "production")
    for (const key of ["WEB_PUBLIC_URL", "API_PUBLIC_URL", "TRACKING_PUBLIC_URL"] as const)
      if (c[key] && !c[key].startsWith("https://")) throw new Error(`${key} must use https in production`);
  if (c.NODE_ENV === "production" && c.STORAGE_DRIVER !== "s3")
    throw new Error("STORAGE_DRIVER must be s3 in production");
  return c;
}
