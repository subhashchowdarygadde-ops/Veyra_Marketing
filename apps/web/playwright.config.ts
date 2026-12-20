import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests: the real web app against the real API and a fresh PostgreSQL database.
 * E2E_DATABASE_OWNER_URL must point at a database named veyra_marketing* (it is reset on every run).
 */
const ownerUrl =
  process.env.E2E_DATABASE_OWNER_URL ??
  "postgres://veyra_marketing_owner:owner_dev@localhost:5432/veyra_marketing_e2e";
const appPassword = process.env.E2E_DATABASE_APP_PASSWORD ?? "app_e2e";
const appUrl = (() => {
  const u = new URL(ownerUrl);
  u.username = "veyra_marketing_app";
  u.password = appPassword;
  return u.toString();
})();
process.env.E2E_DATABASE_OWNER_URL = ownerUrl;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: "http://localhost:3100", trace: "off", ...devices["Desktop Chrome"] },
  webServer: [
    {
      // A fresh database for every run (the same migration command developers and CI use), before
      // the API and the worker connect. Servers start in this order.
      command:
        "pnpm --filter @veyra-marketing/database run reset && pnpm --filter @veyra-marketing/api exec tsx src/server.ts",
      url: "http://127.0.0.1:4100/health/live",
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        NODE_ENV: "test",
        DATABASE_OWNER_URL: ownerUrl,
        DATABASE_APP_PASSWORD: appPassword,
        DATABASE_URL: appUrl,
        API_PORT: "4100",
        API_PUBLIC_URL: "http://localhost:3100",
        WEB_PUBLIC_URL: "http://localhost:3100",
        AWS_REGION: "ap-south-1",
        CELL_ID: "e2e",
        SESSION_SECRET: "e2e-session-secret-that-is-long-enough-0123456789",
        MFA_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"),
        STORAGE_LOCAL_DIR: "/tmp/veyra-marketing-e2e-files",
        LOG_LEVEL: "warn",
        // Every browser in the suite shares one address; the per-address limit is meant for real
        // clients (rate limiting itself is covered by the API tests).
        RATE_LIMIT_PER_MINUTE: "3000",
        AUTH_RATE_LIMIT_PER_MINUTE: "100",
        PUBLIC_RATE_LIMIT_PER_MINUTE: "3000",
        // Emails go to the test inbox; .test sending domains verify without DNS.
        SENDING_MODE: "capture",
        DNS_TEST_DOMAINS: "true",
        // Webhooks go to a receiver the test starts on 127.0.0.1.
        WEBHOOKS_ALLOW_PRIVATE: "true",
      },
    },
    // The worker runs imports, exports and sends (to the test inbox). System emails are left queued (no mail server), so the
    // tests read them from the queue.
    {
      command: "pnpm --filter @veyra-marketing/worker exec tsx src/main.ts",
      wait: { stdout: /worker running/ },
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        NODE_ENV: "test",
        DATABASE_URL: appUrl,
        CELL_ID: "e2e",
        WORKER_CONCURRENCY: "2",
        EMAIL_TRANSPORT: "smtp",
        SMTP_URL: "smtp://127.0.0.1:9",
        STORAGE_LOCAL_DIR: "/tmp/veyra-marketing-e2e-files",
        LOG_LEVEL: "warn",
        SENDING_MODE: "capture",
        DNS_TEST_DOMAINS: "true",
        SESSION_SECRET: "e2e-session-secret-that-is-long-enough-0123456789",
        API_PUBLIC_URL: "http://localhost:3100",
        WEB_PUBLIC_URL: "http://localhost:3100",
        WEBHOOKS_ALLOW_PRIVATE: "true",
      },
    },
    {
      command: "pnpm exec next start --port 3100",
      url: "http://localhost:3100/login",
      reuseExistingServer: false,
      timeout: 60_000,
      // localhost is the app itself; any other host with a dot is a landing page domain (src/proxy.ts).
      env: {
        API_INTERNAL_URL: "http://127.0.0.1:4100",
        PORT: "3100",
        HOSTNAME: "127.0.0.1",
        APP_HOSTS: "localhost",
      },
    },
  ],
});
