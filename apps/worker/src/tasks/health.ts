import type { Task } from "graphile-worker";

/**
 * ops:health (every minute): writes one JSON line with platform health numbers to stdout, prefixed
 * `ops_health`. In AWS, CloudWatch metric filters turn these fields into metrics and the alarms in
 * infrastructure/aws/alarms.yaml watch them (docs/operations/ALARMS.md). Aggregates only, read through
 * the SECURITY DEFINER function app_ops_health(): no tenant ids, names or addresses are logged.
 */
export const OPS_HEALTH_TASK = "ops:health";

export interface OpsHealth {
  jobs_due: number;
  jobs_oldest_due_secs: number;
  jobs_failed: number;
  webhooks_unprocessed: number;
  webhooks_oldest_secs: number;
  orgs_sending_paused: number;
  accepted_today: number;
  bounced_hard_today: number;
  complained_today: number;
  /** Platform-wide rates for the UTC day, in percent; null below 200 accepted messages. */
  bounce_rate_pct: number | null;
  complaint_rate_pct: number | null;
}

/** Below this many accepted messages a day, rates are too noisy to alarm on. */
export const MIN_VOLUME_FOR_RATES = 200;

export function toOpsHealth(row: Record<string, string | number | null>): OpsHealth {
  const n = (k: string) => Number(row[k] ?? 0);
  const accepted = n("accepted_today");
  const rate = (x: number) =>
    accepted >= MIN_VOLUME_FOR_RATES ? Math.round((x / accepted) * 100_000) / 1000 : null;
  return {
    jobs_due: n("jobs_due"),
    jobs_oldest_due_secs: n("jobs_oldest_due_secs"),
    jobs_failed: n("jobs_failed"),
    webhooks_unprocessed: n("webhooks_unprocessed"),
    webhooks_oldest_secs: n("webhooks_oldest_secs"),
    orgs_sending_paused: n("orgs_sending_paused"),
    accepted_today: accepted,
    bounced_hard_today: n("bounced_hard_today"),
    complained_today: n("complained_today"),
    bounce_rate_pct: rate(n("bounced_hard_today")),
    complaint_rate_pct: rate(n("complained_today")),
  };
}

export function opsHealthTask(write: (line: string) => void = (l) => console.log(l)): Task {
  return async (_payload, helpers) => {
    const row = await helpers.withPgClient(
      async (c) => (await c.query("SELECT * FROM app_ops_health()")).rows[0],
    );
    write(JSON.stringify({ msg: "ops_health", at: new Date().toISOString(), ...toOpsHealth(row ?? {}) }));
  };
}
