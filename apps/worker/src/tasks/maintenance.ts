import type { Task } from "graphile-worker";

/**
 * maintenance:cleanup (hourly): removes expired sessions, used or expired one-time tokens,
 * idempotency keys older than 24 hours and landing page visitor hashes of past days. Only global
 * tables and SECURITY DEFINER functions are touched, so no tenant context is needed.
 */
export const MAINTENANCE_TASK = "maintenance:cleanup";

export const maintenanceTask: Task = async (_payload, helpers) => {
  const result = await helpers.withPgClient(async (c) => {
    const sessions = await c.query(
      "DELETE FROM sessions WHERE expires_at < now() - interval '7 days' OR revoked_at < now() - interval '7 days'",
    );
    const tokens = await c.query("DELETE FROM user_tokens WHERE expires_at < now() OR used_at IS NOT NULL");
    const idem = await c.query<{ n: number }>(
      "SELECT app_purge_expired_idempotency(now() - interval '24 hours') AS n",
    );
    // Landing page visitor hashes are only kept for their day (any time zone's today is >= yesterday UTC).
    await c.query("SELECT app_purge_page_visitors((now() AT TIME ZONE 'UTC')::date - 1)");
    return {
      sessions: sessions.rowCount ?? 0,
      tokens: tokens.rowCount ?? 0,
      idempotency: idem.rows[0]?.n ?? 0,
    };
  });
  helpers.logger.info(
    `Cleanup removed ${result.sessions} sessions, ${result.tokens} tokens, ${result.idempotency} idempotency keys`,
  );
};
