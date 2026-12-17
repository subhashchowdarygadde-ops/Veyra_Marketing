import { scopeToBrands } from "../../../shared/brand-scope.js";
import { requirePermission, type TenantContext } from "../../../shared/context.js";
import { withTenant, type Db } from "../../../shared/db.js";
import { decodeCursor, encodeCursor } from "../../../shared/pagination.js";

export interface AuditQuery {
  limit: number;
  cursor?: string;
  action?: string;
  subject_type?: string;
  subject_id?: string;
  actor_id?: string;
}

/** Read side of the append-only audit log (writes happen in each module's transactions). */
export class AuditService {
  constructor(private readonly db: Db) {}

  async list(ctx: TenantContext, query: AuditQuery) {
    requirePermission(ctx, "org.audit.read");
    const cursor = decodeCursor(query.cursor);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let q = scopeToBrands(
        tx
          .selectFrom("audit_logs")
          .leftJoin("users", "users.id", "audit_logs.actor_id")
          .select([
            "audit_logs.id",
            "audit_logs.brand_id",
            "audit_logs.actor_type",
            "audit_logs.actor_id",
            "users.name as actor_name",
            "audit_logs.action",
            "audit_logs.subject_type",
            "audit_logs.subject_id",
            "audit_logs.changes",
            "audit_logs.request_id",
            "audit_logs.ip",
            "audit_logs.occurred_at",
          ]),
        "audit_logs",
        ctx.brands,
      );
      if (query.action) q = q.where("audit_logs.action", "=", query.action);
      if (query.subject_type) q = q.where("audit_logs.subject_type", "=", query.subject_type);
      if (query.subject_id) q = q.where("audit_logs.subject_id", "=", query.subject_id);
      if (query.actor_id) q = q.where("audit_logs.actor_id", "=", query.actor_id);
      if (cursor)
        q = q.where((eb) =>
          eb.or([
            eb("audit_logs.occurred_at", "<", new Date(cursor.t)),
            eb.and([
              eb("audit_logs.occurred_at", "=", new Date(cursor.t)),
              eb("audit_logs.id", "<", cursor.id),
            ]),
          ]),
        );
      const rows = await q
        .orderBy("audit_logs.occurred_at", "desc")
        .orderBy("audit_logs.id", "desc")
        .limit(query.limit + 1)
        .execute();
      const page = rows.slice(0, query.limit);
      const last = page[page.length - 1];
      return {
        items: page,
        next_cursor:
          rows.length > query.limit && last
            ? encodeCursor({ t: last.occurred_at.toISOString(), id: last.id })
            : null,
      };
    });
  }
}
