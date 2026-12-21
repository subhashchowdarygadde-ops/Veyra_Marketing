import { z } from "zod";

/**
 * Runtime configuration, validated once at start-up. Every variable is documented in .env.example.
 * Region and cell are configuration (ADR-0011): nothing in code names an AWS region.
 */
const bool = z.enum(["true", "false"]).transform((v) => v === "true");

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().url(),
  DB_POOL_MAX: z.coerce.number().int().positive().default(10),
  API_PORT: z.coerce.number().int().positive().default(4000),
  API_PUBLIC_URL: z.string().url().default("http://localhost:4000"),
  WEB_PUBLIC_URL: z.string().url().default("http://localhost:3000"),
  /**
   * Where tracked links and the open pixel point (a host that routes to the API, such as
   * https://t.example.com). Empty: API_PUBLIC_URL. Same value in the API and the worker.
   */
  TRACKING_PUBLIC_URL: z.union([z.literal(""), z.string().url()]).default(""),
  /**
   * Base address of published landing pages; a page is <base>/<organization slug>/<page slug>. It
   * must route to the web app's /p pages. Empty: WEB_PUBLIC_URL/p. In production it must be a host
   * of its own, so customers' pages never share the app's origin (decision D-10, separate pages domain).
   */
  PAGES_PUBLIC_URL: z.union([z.literal(""), z.string().url()]).default(""),
  /** Hosting cell this process belongs to, and the AWS region of that cell. */
  CELL_ID: z
    .string()
    .regex(/^[a-z0-9-]{2,32}$/)
    .default("local"),
  AWS_REGION: z.string().regex(/^[a-z]{2}-[a-z]+-[0-9]$/),
  SESSION_SECRET: z.string().min(32),
  SESSION_TTL_HOURS: z.coerce.number().positive().default(12),
  SESSION_IDLE_MINUTES: z.coerce.number().int().positive().default(30),
  LOGIN_LOCKOUT_THRESHOLD: z.coerce.number().int().min(3).default(10),
  LOGIN_LOCKOUT_MINUTES: z.coerce.number().int().positive().default(15),
  EMAIL_TOKEN_TTL_HOURS: z.coerce.number().positive().default(48),
  PASSWORD_RESET_TTL_MINUTES: z.coerce.number().int().min(5).max(120).default(30),
  INVITATION_TTL_HOURS: z.coerce.number().positive().default(72),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(300),
  AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(10),
  // Per IP, for anonymous writes: form submissions, double opt-in confirmations, preference changes.
  PUBLIC_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(30),
  /**
   * Earlier values of SESSION_SECRET, comma-separated, newest first, after a rotation (R-05). They
   * only verify links in emails already sent (unsubscribe, preferences, tracking, images) and open
   * webhook secrets until ops:reseal-secrets has run. Keep them for at least 90 days.
   */
  SESSION_SECRET_PREVIOUS: z.string().default(""),
  /** 32 random bytes, base64. Encrypts authenticator secrets and (derived) DKIM keys at rest. */
  MFA_ENCRYPTION_KEY: z.string(),
  /** Earlier values of MFA_ENCRYPTION_KEY, comma-separated, until ops:reseal-secrets has run. */
  MFA_ENCRYPTION_KEY_PREVIOUS: z.string().default(""),
  /** Object storage: local (development and tests) or s3. */
  STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
  STORAGE_LOCAL_DIR: z.string().default(".data/files"),
  S3_BUCKET: z.string().optional(),
  /** Only for S3-compatible local services such as MinIO. */
  S3_ENDPOINT: z.string().url().optional(),
  MAX_UPLOAD_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(25 * 1024 * 1024),
  /** Contact import CSVs (read as a stream in batches): a 1M-row file is about 60 MB. */
  MAX_IMPORT_UPLOAD_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(100 * 1024 * 1024),
  TRUST_PROXY: bool.default(false),
  /** Plan for new organizations (trial = Pro limits until billing exists, D-09). */
  DEFAULT_PLAN: z.enum(["free", "growth", "pro", "business", "trial"]).default("trial"),
  /**
   * Email sending (ADR-0010): capture (default; emails go to each organization's test inbox),
   * allowlist (Amazon SES, only to SENDING_ALLOWLIST) or live (refused until approved).
   */
  SENDING_MODE: z.enum(["capture", "allowlist", "live"]).default("capture"),
  /** Comma-separated addresses or @domains that may receive email in allowlist mode. */
  SENDING_ALLOWLIST: z.string().default(""),
  SES_CONFIGURATION_SET: z.string().optional(),
  /** SNS topic of the configuration set's event destination; SES webhooks from other topics are refused. */
  SES_EVENTS_TOPIC_ARN: z
    .string()
    .regex(/^arn:aws[a-z-]*:sns:[a-z0-9-]+:\d{12}:[A-Za-z0-9_-]{1,256}$/)
    .optional(),
  /** Development and tests: domains under .test count as verified without DNS lookups. */
  DNS_TEST_DOMAINS: bool.default(false),
  /** Development and tests: webhooks may go to http:// and private addresses (never in production). */
  WEBHOOKS_ALLOW_PRIVATE: bool.default(false),
  /**
   * Writing assist (AI-01): off (default; no AI features are shown) or anthropic (Claude, needs
   * ANTHROPIC_API_KEY). Switching it on sends authors' draft text to the provider and costs money per
   * use: it needs the product owner's approval of the provider and its cost.
   */
  AI_PROVIDER: z.enum(["off", "anthropic"]).default("off"),
  ANTHROPIC_API_KEY: z.string().optional(),
  AI_MODEL: z
    .string()
    .regex(/^claude-[a-z0-9-]+$/)
    .default("claude-opus-5-5"),
  /**
   * Error monitoring (Sentry). Empty: off, nothing is sent. Each environment gets its own value of
   * SENTRY_ENVIRONMENT (development, staging, production) so production stays separate.
   */
  SENTRY_DSN: z.union([z.literal(""), z.string().url()]).default(""),
  SENTRY_ENVIRONMENT: z
    .string()
    .regex(/^[a-z0-9-]{1,32}$/)
    .optional(),
  /** The release (version or commit) reported with each error. */
  SENTRY_RELEASE: z.string().max(100).optional(),
  /** Share of requests traced for performance (0 to 1). 0 keeps within the free plan. */
  SENTRY_TRACES_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(0),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export type AppConfig = z.infer<typeof EnvSchema>;

/** A comma-separated list of earlier secrets (SESSION_SECRET_PREVIOUS, MFA_ENCRYPTION_KEY_PREVIOUS). */
export function previousSecrets(value: string): string[] {
  return value
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  // An empty value (KEY= in .env) means "not set", so optional settings can be left blank.
  const parsed = EnvSchema.safeParse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== "")));
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${issues}`);
  }
  const c = parsed.data;
  if (Buffer.from(c.MFA_ENCRYPTION_KEY, "base64").length !== 32)
    throw new Error("MFA_ENCRYPTION_KEY must be 32 bytes, base64-encoded");
  for (const k of previousSecrets(c.MFA_ENCRYPTION_KEY_PREVIOUS))
    if (Buffer.from(k, "base64").length !== 32)
      throw new Error("Each MFA_ENCRYPTION_KEY_PREVIOUS value must be 32 bytes, base64-encoded");
  for (const k of previousSecrets(c.SESSION_SECRET_PREVIOUS))
    if (k.length < 32) throw new Error("Each SESSION_SECRET_PREVIOUS value must be at least 32 characters");
  if (c.AI_PROVIDER === "anthropic" && !c.ANTHROPIC_API_KEY)
    throw new Error("ANTHROPIC_API_KEY is required when AI_PROVIDER=anthropic");
  if (c.STORAGE_DRIVER === "s3" && !c.S3_BUCKET)
    throw new Error("S3_BUCKET is required when STORAGE_DRIVER=s3");
  if (c.NODE_ENV === "production") {
    for (const key of [
      "WEB_PUBLIC_URL",
      "API_PUBLIC_URL",
      "TRACKING_PUBLIC_URL",
      "PAGES_PUBLIC_URL",
    ] as const)
      if (c[key] && !c[key].startsWith("https://")) throw new Error(`${key} must use https in production`);
    if (!c.PAGES_PUBLIC_URL || new URL(c.PAGES_PUBLIC_URL).host === new URL(c.WEB_PUBLIC_URL).host)
      throw new Error("PAGES_PUBLIC_URL must be set to a host other than the app's in production");
    if (c.SESSION_SECRET.length < 48 || c.SESSION_SECRET.startsWith("replace-"))
      throw new Error("SESSION_SECRET must be a long random value in production (48+ characters)");
    if (c.STORAGE_DRIVER !== "s3") throw new Error("STORAGE_DRIVER must be s3 in production");
    if (c.DNS_TEST_DOMAINS) throw new Error("DNS_TEST_DOMAINS is not allowed in production");
    if (c.WEBHOOKS_ALLOW_PRIVATE) throw new Error("WEBHOOKS_ALLOW_PRIVATE is not allowed in production");
    if (Buffer.from(c.MFA_ENCRYPTION_KEY, "base64").every((b) => b === 0))
      throw new Error("MFA_ENCRYPTION_KEY must be a random value in production (openssl rand -base64 32)");
  }
  return c;
}
