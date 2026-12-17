import type { ExpressionBuilder, SelectQueryBuilder } from "kysely";
import type { BrandScope } from "./context.js";
import type { Database } from "./db-schema.js";

/**
 * The one place where list queries on brand-scoped tables are narrowed to the caller's brands
 * (ADR-0012). A workspace predicate would be added here if workspaces are introduced later.
 *
 * `shared` = whether rows with a null brand_id (shared across brands) are visible to everyone.
 */
type BrandScopedTable = {
  [K in keyof Database]: Database[K] extends { brand_id: string | null } ? K : never;
}[keyof Database];

export function scopeToBrands<DB, TB extends keyof DB, O>(
  query: SelectQueryBuilder<DB, TB, O>,
  table: BrandScopedTable & TB,
  scope: BrandScope,
  opts: { shared: boolean } = { shared: true },
): SelectQueryBuilder<DB, TB, O> {
  if (scope.all) return query;
  const ids = [...scope.brandIds];
  // Kysely cannot infer a dynamic column reference here; the column is always `${table}.brand_id`.
  const column = `${String(table)}.brand_id` as never;
  return query.where((eb: ExpressionBuilder<DB, TB>) => {
    const conditions = [];
    if (ids.length > 0) conditions.push(eb(column, "in", ids as never));
    if (opts.shared) conditions.push(eb(column, "is", null as never));
    return conditions.length > 0 ? eb.or(conditions) : eb.val(false);
  });
}
