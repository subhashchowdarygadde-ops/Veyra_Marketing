import { sql } from "kysely";
import type { Clock } from "../../../shared/clock.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import type { SourceMetricRow } from "../../../shared/db-schema.js";

export const SOURCE_ROLLUP_TASK = "messaging:rollup_source";

/** A report recomputes the rollup itself when it is older than this. */
const STALE_MS = 10 * 60_000;
const TOP_DOMAINS = 20;
const TOP_LINKS = 50;

export type SourceType = "campaign" | "journey";

export interface SourceMetrics {
  messages: number;
  accepted: number;
  delivered: number;
  deferred: number;
  bounced_soft: number;
  bounced_hard: number;
  complained: number;
  rejected: number;
  failed: number;
  opened: number;
  clicked: number;
  clicks: number;
  by_day: SourceMetricRow[];
  by_domain: SourceMetricRow[];
  by_link: SourceMetricRow[];
  computed_at: Date;
}

/**
 * Asks for a source's rollup a minute after one of its messages changed (status, open, click). The
 * job key keeps one pending job per source and the first run time, so a busy campaign is rolled up
 * once a minute rather than on every event.
 */
export async function scheduleRollup(tx: Tx, messageId: string): Promise<void> {
  await sql`
    SELECT graphile_worker.add_job(
      identifier => ${SOURCE_ROLLUP_TASK},
      payload => json_build_object('organization_id', organization_id, 'source_type', source_type, 'source_id', source_id),
      run_at => now() + interval '1 minute',
      max_attempts => 5,
      job_key => 'rollup:' || source_id::text,
      job_key_mode => 'preserve_run_at')
    FROM messages
    WHERE id = ${messageId} AND source_type IN ('campaign', 'journey') AND source_id IS NOT NULL`.execute(tx);
}

/**
 * Report rollups (ANL-02) for the messages of one campaign or journey: counts by final status, unique
 * opens and clicks, total clicks, and the same by day (organization's time zone), by recipient domain
 * and by link. Recomputed from the messages each time, so it is always consistent and idempotent.
 */
export class RollupService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /** Worker job. */
  async rollup(orgId: string, type: SourceType, id: string): Promise<string> {
    const m = await withTenant(this.db, orgId, (tx) => this.computeInTx(tx, orgId, type, id));
    return `${m.messages} messages, ${m.delivered} delivered, ${m.clicked} clicked`;
  }

  /** The rollup for a report: recomputed first when there is none or it is older than 10 minutes. */
  async metrics(tx: Tx, orgId: string, type: SourceType, id: string): Promise<SourceMetrics> {
    const row = await tx
      .selectFrom("source_metrics")
      .selectAll()
      .where("organization_id", "=", orgId)
      .where("source_type", "=", type)
      .where("source_id", "=", id)
      .executeTakeFirst();
    if (row && this.clock.now().getTime() - row.computed_at.getTime() < STALE_MS) {
      const { organization_id: _o, source_type: _t, source_id: _s, ...m } = row;
      return m;
    }
    return this.computeInTx(tx, orgId, type, id);
  }

  async computeInTx(tx: Tx, orgId: string, type: SourceType, id: string): Promise<SourceMetrics> {
    const tz =
      (await tx.selectFrom("organizations").select("time_zone").where("id", "=", orgId).executeTakeFirst())
        ?.time_zone ?? "UTC";
    const where = sql`m.organization_id = ${orgId} AND m.source_type = ${type} AND m.source_id = ${id}`;
    // A message counts as accepted once the provider took it, and as delivered once a delivery event
    // came (a complaint can only follow a delivery). Statuses are final-state counts.
    const totals = (
      await sql<Record<string, string>>`
        SELECT
          count(*) AS messages,
          count(*) FILTER (WHERE m.status NOT IN ('queued', 'rejected', 'failed')) AS accepted,
          count(*) FILTER (WHERE m.status IN ('delivered', 'complained')) AS delivered,
          count(*) FILTER (WHERE m.status = 'deferred') AS deferred,
          count(*) FILTER (WHERE m.status = 'bounced_soft') AS bounced_soft,
          count(*) FILTER (WHERE m.status = 'bounced_hard') AS bounced_hard,
          count(*) FILTER (WHERE m.status = 'complained') AS complained,
          count(*) FILTER (WHERE m.status = 'rejected') AS rejected,
          count(*) FILTER (WHERE m.status = 'failed') AS failed,
          count(m.first_opened_at) AS opened,
          count(m.first_clicked_at) AS clicked,
          coalesce((SELECT sum(lc.clicks) FROM link_clicks lc JOIN messages m ON m.id = lc.message_id WHERE ${where}), 0) AS clicks
        FROM messages m WHERE ${where}`.execute(tx)
    ).rows[0]!;
    const n = (k: string) => Number(totals[k] ?? 0);

    const byDay = (
      await sql<{ day: string; delivered: string; opened: string; clicked: string; bounced: string }>`
        WITH d AS (
          SELECT (e.occurred_at AT TIME ZONE ${tz})::date AS day,
                 count(DISTINCT e.message_id) FILTER (WHERE e.type = 'delivered') AS delivered,
                 count(DISTINCT e.message_id) FILTER (WHERE e.type IN ('bounced_hard', 'bounced_soft')) AS bounced,
                 0::bigint AS opened, 0::bigint AS clicked
          FROM message_events e JOIN messages m ON m.id = e.message_id
          WHERE ${where} AND e.type IN ('delivered', 'bounced_hard', 'bounced_soft')
          GROUP BY 1
          UNION ALL
          SELECT (m.first_opened_at AT TIME ZONE ${tz})::date, 0, 0, count(*), 0
          FROM messages m WHERE ${where} AND m.first_opened_at IS NOT NULL GROUP BY 1
          UNION ALL
          SELECT (m.first_clicked_at AT TIME ZONE ${tz})::date, 0, 0, 0, count(*)
          FROM messages m WHERE ${where} AND m.first_clicked_at IS NOT NULL GROUP BY 1)
        SELECT to_char(day, 'YYYY-MM-DD') AS day, sum(delivered) AS delivered, sum(opened) AS opened,
               sum(clicked) AS clicked, sum(bounced) AS bounced
        FROM d GROUP BY day ORDER BY day LIMIT 400`.execute(tx)
    ).rows.map((r) => ({
      day: r.day,
      delivered: Number(r.delivered),
      opened: Number(r.opened),
      clicked: Number(r.clicked),
      bounced: Number(r.bounced),
    }));

    const byDomain = (
      await sql<Record<string, string>>`
        SELECT lower(split_part(m.to_address, '@', 2)) AS domain,
          count(*) FILTER (WHERE m.status NOT IN ('queued', 'rejected', 'failed')) AS accepted,
          count(*) FILTER (WHERE m.status IN ('delivered', 'complained')) AS delivered,
          count(*) FILTER (WHERE m.status IN ('bounced_hard', 'bounced_soft')) AS bounced,
          count(*) FILTER (WHERE m.status = 'complained') AS complained,
          count(m.first_opened_at) AS opened,
          count(m.first_clicked_at) AS clicked
        FROM messages m WHERE ${where}
        GROUP BY 1 ORDER BY count(*) DESC, 1 LIMIT ${TOP_DOMAINS}`.execute(tx)
    ).rows.map((r) => ({
      domain: r.domain,
      accepted: Number(r.accepted),
      delivered: Number(r.delivered),
      bounced: Number(r.bounced),
      complained: Number(r.complained),
      opened: Number(r.opened),
      clicked: Number(r.clicked),
    }));

    const byLink = (
      await sql<{ link_id: string; url: string; clicked: string; clicks: string }>`
        SELECT l.id AS link_id, l.url, count(lc.message_id) AS clicked, coalesce(sum(lc.clicks), 0) AS clicks
        FROM tracked_links l LEFT JOIN link_clicks lc ON lc.link_id = l.id
        WHERE l.organization_id = ${orgId} AND l.source_type = ${type} AND l.source_id = ${id}
        GROUP BY l.id, l.url ORDER BY count(lc.message_id) DESC, l.url LIMIT ${TOP_LINKS}`.execute(tx)
    ).rows.map((r) => ({
      link_id: r.link_id,
      url: r.url,
      clicked: Number(r.clicked),
      clicks: Number(r.clicks),
    }));

    const now = this.clock.now();
    const metrics: SourceMetrics = {
      messages: n("messages"),
      accepted: n("accepted"),
      delivered: n("delivered"),
      deferred: n("deferred"),
      bounced_soft: n("bounced_soft"),
      bounced_hard: n("bounced_hard"),
      complained: n("complained"),
      rejected: n("rejected"),
      failed: n("failed"),
      opened: n("opened"),
      clicked: n("clicked"),
      clicks: n("clicks"),
      by_day: byDay,
      by_domain: byDomain,
      by_link: byLink,
      computed_at: now,
    };
    const values = {
      ...metrics,
      by_day: JSON.stringify(byDay),
      by_domain: JSON.stringify(byDomain),
      by_link: JSON.stringify(byLink),
    };
    await tx
      .insertInto("source_metrics")
      .values({ organization_id: orgId, source_type: type, source_id: id, ...values })
      .onConflict((oc) => oc.columns(["organization_id", "source_type", "source_id"]).doUpdateSet(values))
      .execute();
    return metrics;
  }
}
