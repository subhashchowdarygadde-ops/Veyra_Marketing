import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { migrateDown, migrateUp, resetDatabase } from "../scripts/migrator.js";

const OWNER_URL = (
  process.env.TEST_DATABASE_OWNER_URL ??
  "postgres://veyra_marketing_owner:owner_dev@localhost:5432/veyra_marketing_test"
).replace(/\/[^/]+$/, "/veyra_marketing_migrations_test");
const quiet = () => {};
const ALL = [
  "0001_platform",
  "0002_audience",
  "0003_imports_exports",
  "0004_segments",
  "0005_tracking",
  "0006_forms",
  "0007_load_indexes",
  "0008_content",
  "0009_messaging",
  "0010_delivery",
  "0011_campaigns",
  "0012_engagement",
  "0013_reporting",
  "0014_webhooks",
  "0015_send_tiers",
  "0016_link_checks",
  "0017_journeys",
  "0018_journey_retries",
  "0019_journey_dates",
  "0020_auth_hardening",
  "0021_landing_pages",
  "0022_page_analytics",
  "0023_browser_tracking",
  "0024_page_domains",
  "0025_assets",
  "0026_social_posts",
  "0027_text_templates",
  "0028_conversions",
  "0029_ab_tests",
  "0030_sealed_secret_orgs",
  "0031_launch_readiness",
  "0032_organization_closure",
];

async function query<T extends pg.QueryResultRow>(sql: string): Promise<T[]> {
  const c = new pg.Client({ connectionString: OWNER_URL });
  await c.connect();
  try {
    return (await c.query<T>(sql)).rows;
  } finally {
    await c.end();
  }
}

describe("migrations", () => {
  beforeAll(() => resetDatabase(OWNER_URL));

  it("apply, roll back and re-apply cleanly", async () => {
    expect(await migrateUp({ ownerUrl: OWNER_URL, appPassword: "x", log: quiet })).toEqual(ALL);
    expect(await migrateUp({ ownerUrl: OWNER_URL, log: quiet })).toEqual([]);
    // Each down step reverts the latest migration only.
    for (const id of [...ALL].reverse())
      expect(await migrateDown({ ownerUrl: OWNER_URL, log: quiet })).toBe(id);
    const left = await query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'",
    );
    expect(left[0]!.n).toBe(0);
    expect(await migrateUp({ ownerUrl: OWNER_URL, log: quiet })).toEqual(ALL);
  });

  it("refuses to run when an applied migration was edited", async () => {
    await query("UPDATE schema_migrations SET checksum = 'tampered' WHERE id = '0001_platform'");
    await expect(migrateUp({ ownerUrl: OWNER_URL, log: quiet })).rejects.toThrow(/checksum mismatch/);
  });

  it("only resets databases that belong to this application", async () => {
    await expect(resetDatabase(OWNER_URL.replace(/\/[^/]+$/, "/veyra_sales"))).rejects.toThrow(
      /only databases named veyra_marketing/,
    );
  });

  it("gives the job queue to the application role without opening tenant tables", async () => {
    const policies = await query<{ tablename: string }>(
      "SELECT tablename FROM pg_policies WHERE schemaname = 'graphile_worker' AND policyname = 'app_access'",
    );
    expect(policies.length).toBeGreaterThan(0);
    const grants = await query<{ privilege_type: string }>(
      "SELECT privilege_type FROM information_schema.role_table_grants WHERE grantee = 'veyra_marketing_app' AND table_name = 'schema_migrations'",
    );
    expect(grants).toEqual([]);
  });
});
