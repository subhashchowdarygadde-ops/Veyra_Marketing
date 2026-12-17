import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests: the real web app against the real API and a fresh PostgreSQL database.
 * E2E_DATABASE_OWNER_URL must point at a database named veyra_marketing* (it is reset on every run).
 */
const ownerUrl =
  process.env.E2E_DATABASE_OWNER_URL ??
  "postgres://veyra_marketing_owner:owner_dev@localhost:5432/veyra_marketing_e2e";
const appUrl = (() => {
  const u = new URL(ownerUrl);
  u.username = "veyra_marketing_app";
  u.password = process.env.E2E_DATABASE_APP_PASSWORD ?? "app_e2e";
  return u.toString();
})();
process.env.E2E_DATABASE_OWNER_URL = ownerUrl;

export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: "http://localhost:3100", trace: "off", ...devices["Desktop Chrome"] },
  webServer: [
    {
      command: "pnpm --filter @veyra-marketing/api exec tsx src/server.ts",
      url: "http://127.0.0.1:4100/health/live",
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        NODE_ENV: "test",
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
      },
    },
    {
      command: "pnpm exec next start --port 3100",
      url: "http://localhost:3100/login",
      reuseExistingServer: false,
      timeout: 60_000,
      env: { API_INTERNAL_URL: "http://127.0.0.1:4100", PORT: "3100", HOSTNAME: "127.0.0.1" },
    },
  ],
});
