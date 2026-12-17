import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";
import { runMigrations } from "graphile-worker";

/**
 * Forward/backward SQL migration runner (pattern adapted from VEYRA Sales, no code dependency).
 * - Files: migrations/NNNN_name.up.sql and NNNN_name.down.sql, each run in its own transaction
 *   as the owner role (DATABASE_OWNER_URL).
 * - Applied migrations are recorded with a checksum; editing an applied migration is refused.
 * - The Graphile Worker job queue schema is installed (and upgraded) here too, by the owner, and the
 *   application role is granted only what it needs to add and run jobs.
 */
const MIGRATIONS_DIR = join(import.meta.dirname, "..", "migrations");
export const APP_ROLE = "veyra_marketing_app";

export interface MigrateOptions {
  ownerUrl: string;
  appPassword?: string;
  log?: (msg: string) => void;
}

async function listMigrations() {
  const files = await readdir(MIGRATIONS_DIR);
  const ids = [
    ...new Set(files.filter((f) => f.endsWith(".up.sql")).map((f) => f.replace(/\.up\.sql$/, ""))),
  ].sort();
  return ids.map((id) => ({
    id,
    up: join(MIGRATIONS_DIR, `${id}.up.sql`),
    down: join(MIGRATIONS_DIR, `${id}.down.sql`),
  }));
}

const checksum = (sql: string) => createHash("sha256").update(sql).digest("hex");

async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

export async function migrateUp({ ownerUrl, appPassword, log = console.log }: MigrateOptions) {
  const ran = await withClient(ownerUrl, async (c) => {
    await c.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      id text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    await c.query("REVOKE ALL ON schema_migrations FROM PUBLIC");
    const applied = new Map(
      (
        await c.query<{ id: string; checksum: string }>("SELECT id, checksum FROM schema_migrations")
      ).rows.map((r) => [r.id, r.checksum]),
    );
    const done: string[] = [];
    for (const m of await listMigrations()) {
      const sql = await readFile(m.up, "utf8");
      const sum = checksum(sql);
      const existing = applied.get(m.id);
      if (existing) {
        if (existing !== sum)
          throw new Error(`Applied migration ${m.id} was modified (checksum mismatch). Add a new migration.`);
        continue;
      }
      await c.query("BEGIN");
      try {
        await c.query(sql);
        await c.query("INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)", [m.id, sum]);
        await c.query("COMMIT");
      } catch (err) {
        await c.query("ROLLBACK");
        throw new Error(`Migration ${m.id} failed: ${(err as Error).message}`, { cause: err });
      }
      log(`applied ${m.id}`);
      done.push(m.id);
    }
    await c.query(`REVOKE ALL ON schema_migrations FROM ${APP_ROLE}`);
    if (appPassword) {
      await c.query(`ALTER ROLE ${APP_ROLE} WITH LOGIN PASSWORD ${c.escapeLiteral(appPassword)}`);
    }
    return done;
  });
  // Job queue schema (ADR-0002). Installed by the owner so the app role never needs CREATE rights.
  await runMigrations({ connectionString: ownerUrl, logger: undefined });
  await withClient(ownerUrl, async (c) => {
    await c.query(`GRANT USAGE ON SCHEMA graphile_worker TO ${APP_ROLE}`);
    await c.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA graphile_worker TO ${APP_ROLE}`,
    );
    await c.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA graphile_worker TO ${APP_ROLE}`);
    await c.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA graphile_worker TO ${APP_ROLE}`);
    // Graphile Worker turns RLS on (with no policies) for its private tables so that other roles see
    // nothing. The job queue holds no tenant rows of its own, so the app role gets full access to it.
    await c.query(`DO $$
      DECLARE t record;
      BEGIN
        FOR t IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'graphile_worker' AND c.relkind = 'r' AND c.relrowsecurity
        LOOP
          IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'graphile_worker'
                         AND tablename = t.relname AND policyname = 'app_access') THEN
            EXECUTE format('CREATE POLICY app_access ON graphile_worker.%I TO ${APP_ROLE} USING (true) WITH CHECK (true)', t.relname);
          END IF;
        END LOOP;
      END $$`);
  });
  return ran;
}

export async function migrateDown({ ownerUrl, log = console.log }: MigrateOptions): Promise<string | null> {
  return withClient(ownerUrl, async (c) => {
    const last = (await c.query<{ id: string }>("SELECT id FROM schema_migrations ORDER BY id DESC LIMIT 1"))
      .rows[0];
    if (!last) return null;
    const m = (await listMigrations()).find((x) => x.id === last.id);
    if (!m) throw new Error(`No files for applied migration ${last.id}`);
    await c.query("BEGIN");
    try {
      await c.query(await readFile(m.down, "utf8"));
      await c.query("DELETE FROM schema_migrations WHERE id = $1", [m.id]);
      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK");
      throw err;
    }
    log(`reverted ${m.id}`);
    return m.id;
  });
}

/**
 * Drop and recreate the target database. Refuses in production and only touches databases named
 * veyra_marketing*, so it can never drop another application's database.
 */
export async function resetDatabase(ownerUrl: string): Promise<void> {
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to reset a production database");
  const url = new URL(ownerUrl);
  const dbName = url.pathname.slice(1);
  if (!dbName.startsWith("veyra_marketing")) {
    throw new Error(
      `Refusing to reset "${dbName}": only databases named veyra_marketing* belong to this app`,
    );
  }
  url.pathname = "/postgres";
  await withClient(url.toString(), async (c) => {
    await c.query(`DROP DATABASE IF EXISTS ${c.escapeIdentifier(dbName)} WITH (FORCE)`);
    await c.query(`CREATE DATABASE ${c.escapeIdentifier(dbName)}`);
  });
}
