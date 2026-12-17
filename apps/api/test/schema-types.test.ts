import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterAll, beforeAll, expect, it } from "vitest";
import pg from "pg";
import { TEST_OWNER_URL } from "./env.js";

/**
 * Kysely's types are hand-written (src/shared/db-schema.ts). This test keeps them honest: every table
 * and column in the database is typed, and every typed column exists.
 */
let owner: pg.Pool;
beforeAll(() => (owner = new pg.Pool({ connectionString: TEST_OWNER_URL, max: 1 })));
afterAll(() => owner.end());

function typedTables(): Map<string, Set<string>> {
  const path = new URL("../src/shared/db-schema.ts", import.meta.url);
  const src = ts.createSourceFile("db-schema.ts", readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  const interfaces = new Map<string, Set<string>>();
  let database: ts.InterfaceDeclaration | undefined;
  src.forEachChild((n) => {
    if (!ts.isInterfaceDeclaration(n)) return;
    if (n.name.text === "Database") database = n;
    interfaces.set(
      n.name.text,
      new Set(n.members.filter(ts.isPropertySignature).map((m) => (m.name as ts.Identifier).text)),
    );
  });
  const tables = new Map<string, Set<string>>();
  for (const m of database!.members.filter(ts.isPropertySignature)) {
    const typeName = (m.type as ts.TypeReferenceNode).typeName.getText();
    tables.set((m.name as ts.Identifier).text, interfaces.get(typeName)!);
  }
  return tables;
}

it("db-schema.ts matches the migrated database", async () => {
  const { rows } = await owner.query<{ table_name: string; column_name: string }>(
    `SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name <> 'schema_migrations'
        -- Monthly partitions share their parent's type (contact_events).
        AND table_name !~ '^contact_events_[0-9]{6}$'`,
  );
  const actual = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!actual.has(r.table_name)) actual.set(r.table_name, new Set());
    actual.get(r.table_name)!.add(r.column_name);
  }
  const typed = typedTables();
  expect([...typed.keys()].sort()).toEqual([...actual.keys()].sort());
  for (const [table, cols] of actual) expect([...typed.get(table)!].sort(), table).toEqual([...cols].sort());
});
