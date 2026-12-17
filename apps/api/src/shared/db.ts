import { Kysely, PostgresDialect, sql, type Transaction } from "kysely";
import pg from "pg";
import type { Database } from "./db-schema.js";

/**
 * Database access (ADR-0003). The API and worker connect as veyra_marketing_app, which is subject to
 * forced row-level security. Every query on tenant data runs inside withTenant, which opens a
 * transaction and sets app.org_id with SET LOCAL semantics: the setting disappears at COMMIT or
 * ROLLBACK, so a pooled connection can never carry one tenant's context into another request.
 */
export type Db = Kysely<Database>;
export type Tx = Transaction<Database>;

export function createDb(connectionString: string, max: number): { db: Db; pool: pg.Pool } {
  const pool = new pg.Pool({ connectionString, max });
  // NUMERIC and BIGINT stay strings (no float rounding); DATE stays 'YYYY-MM-DD' (no time-zone shift).
  pg.types.setTypeParser(1700, (v) => v);
  pg.types.setTypeParser(1082, (v) => v);
  const db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
  return { db, pool };
}

/** Run fn in a transaction scoped to one tenant. */
export function withTenant<T>(db: Db, orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction().execute(async (tx) => {
    await sql`SELECT set_config('app.org_id', ${orgId}, true)`.execute(tx);
    return fn(tx);
  });
}

/**
 * Run fn in a transaction with no tenant. Only for global tables (users, sessions, tokens, MFA) and
 * the narrow SECURITY DEFINER lookups. Tenant tables return no rows here, by design.
 */
export function withoutTenant<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction().execute(fn);
}

export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  const e = err as { code?: string; constraint?: string };
  return e?.code === "23505" && (!constraint || e.constraint === constraint);
}

export function isForeignKeyViolation(err: unknown): boolean {
  return (err as { code?: string })?.code === "23503";
}
