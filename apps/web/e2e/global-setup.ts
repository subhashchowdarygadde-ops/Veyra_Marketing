import { execFileSync } from "node:child_process";

/** Fresh database for every run, created by the same migration command developers and CI use. */
export default function globalSetup() {
  execFileSync("pnpm", ["--filter", "@veyra-marketing/database", "run", "reset"], {
    stdio: "inherit",
    env: {
      ...process.env,
      DATABASE_OWNER_URL: process.env.E2E_DATABASE_OWNER_URL!,
      DATABASE_APP_PASSWORD: process.env.E2E_DATABASE_APP_PASSWORD ?? "app_e2e",
    },
  });
}
