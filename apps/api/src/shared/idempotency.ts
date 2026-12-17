import { createHash } from "node:crypto";
import { AppError } from "./errors.js";
import type { TenantContext } from "./context.js";
import type { Tx } from "./db.js";

/**
 * Idempotency-Key support (API_DOCUMENTATION.md §1). Runs inside the caller's tenant transaction:
 * the key row is inserted first, so a concurrent retry waits for the first request and then replays
 * its stored response. A rolled-back request leaves no key behind.
 */
export async function withIdempotency<T>(
  tx: Tx,
  ctx: TenantContext,
  key: string | undefined,
  request: unknown,
  fn: () => Promise<T>,
): Promise<T> {
  if (!key) return fn();
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(key))
    throw new AppError("validation_failed", "Idempotency-Key must be 8–100 letters, digits, - or _", [
      { field: "Idempotency-Key", code: "invalid", message: "Use a UUID" },
    ]);
  const principalId = ctx.actor.id ?? "00000000-0000-0000-0000-000000000000";
  const hash = createHash("sha256").update(JSON.stringify(request)).digest("hex");
  const inserted = await tx
    .insertInto("idempotency_keys")
    .values({ organization_id: ctx.orgId, key, principal_id: principalId, request_hash: hash })
    .onConflict((oc) => oc.doNothing())
    .executeTakeFirst();
  if (inserted.numInsertedOrUpdatedRows === 0n) {
    const existing = await tx
      .selectFrom("idempotency_keys")
      .select(["request_hash", "response_body"])
      .where("key", "=", key)
      .where("principal_id", "=", principalId)
      .executeTakeFirstOrThrow();
    if (existing.request_hash !== hash)
      throw new AppError("idempotency_mismatch", "This Idempotency-Key was used with a different request");
    if (existing.response_body !== null) return existing.response_body as T;
  }
  const result = await fn();
  await tx
    .updateTable("idempotency_keys")
    .set({ response_body: JSON.stringify(result) })
    .where("key", "=", key)
    .where("principal_id", "=", principalId)
    .execute();
  return result;
}
