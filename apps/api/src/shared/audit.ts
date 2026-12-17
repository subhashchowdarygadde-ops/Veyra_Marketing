import type { TenantContext } from "./context.js";
import type { Tx } from "./db.js";
import { newId } from "./ids.js";

/**
 * Append-only audit log (SECURITY.md §2). Written in the same transaction as the change it
 * describes. `changes` must never contain secrets, tokens or password material.
 */
export interface AuditEntry {
  action: string; // module.verb, e.g. "brand.created"
  subjectType: string;
  subjectId: string | null;
  brandId?: string | null;
  changes?: Record<string, unknown>;
}

const REDACTED_KEYS = /password|secret|token|key_hash|recovery/i;

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        REDACTED_KEYS.test(k) ? "[redacted]" : redact(v),
      ]),
    );
  }
  return value;
}

export async function audit(tx: Tx, ctx: TenantContext, entry: AuditEntry): Promise<void> {
  await tx
    .insertInto("audit_logs")
    .values({
      id: newId(),
      organization_id: ctx.orgId,
      brand_id: entry.brandId ?? null,
      actor_type: ctx.actor.type,
      actor_id: ctx.actor.id,
      action: entry.action,
      subject_type: entry.subjectType,
      subject_id: entry.subjectId,
      changes: JSON.stringify(redact(entry.changes ?? {})),
      request_id: ctx.requestId,
      ip: ctx.ip,
    })
    .execute();
}

/** Several entries in one statement (bulk work such as imports); same rules as `audit`. */
export async function auditMany(tx: Tx, ctx: TenantContext, entries: AuditEntry[]): Promise<void> {
  for (let i = 0; i < entries.length; i += 1000)
    await tx
      .insertInto("audit_logs")
      .values(
        entries.slice(i, i + 1000).map((entry) => ({
          id: newId(),
          organization_id: ctx.orgId,
          brand_id: entry.brandId ?? null,
          actor_type: ctx.actor.type,
          actor_id: ctx.actor.id,
          action: entry.action,
          subject_type: entry.subjectType,
          subject_id: entry.subjectId,
          changes: JSON.stringify(redact(entry.changes ?? {})),
          request_id: ctx.requestId,
          ip: ctx.ip,
        })),
      )
      .execute();
}
