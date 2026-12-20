import { sql } from "kysely";
import { scopeToBrands } from "../../../shared/brand-scope.js";
import type { Clock } from "../../../shared/clock.js";
import { assertBrandAccess, requirePermission, type TenantContext } from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import { healthScore, healthSigns } from "../domain/health.js";

export type Period = 7 | 30 | 90;
const DAY = 86_400_000;

export interface AnalyticsPorts {
  /** Contacts who may receive email marketing now (consent module). */
  marketable(tx: Tx, orgId: string): Promise<number>;
}

export interface EmailTotals {
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  unsubscribed: number;
  bounced: number;
  complained: number;
}

const SENT = sql<boolean>`messages.status NOT IN ('queued', 'rejected', 'failed')`;
const DELIVERED = sql<boolean>`messages.status IN ('delivered', 'complained')`;
const UNSUBSCRIBED = sql<boolean>`EXISTS (SELECT 1 FROM message_events e WHERE e.message_id = messages.id AND e.type = 'unsubscribed')`;

/**
 * Analytics across campaigns and journeys (Phase 7, ANL-03 / ANL-04): email performance for a period
 * against the period before, by day in the organization's time zone, by campaign and journey, and
 * the program's health. Marketing emails only (tests and transactional mail are left out); members
 * see only their brands' messages.
 */
export class AnalyticsService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly ports: AnalyticsPorts,
  ) {}

  async overview(ctx: TenantContext, q: { days: Period; brand_id?: string }) {
    requirePermission(ctx, "analytics.read");
    if (q.brand_id) assertBrandAccess(ctx, q.brand_id, "Brand");
    const to = this.clock.now();
    const from = new Date(to.getTime() - q.days * DAY);
    const before = new Date(from.getTime() - q.days * DAY);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const tz = await this.timeZone(tx, ctx.orgId);
      const base = () => {
        let query = scopeToBrands(
          tx.selectFrom("messages").where("messages.category", "=", "marketing"),
          "messages",
          ctx.brands,
        );
        if (q.brand_id) query = query.where("messages.brand_id", "=", q.brand_id);
        return query;
      };
      const totals = async (a: Date, b: Date): Promise<EmailTotals> => {
        const r = await base()
          .select([
            sql<string>`count(*) FILTER (WHERE ${SENT})`.as("sent"),
            sql<string>`count(*) FILTER (WHERE ${DELIVERED})`.as("delivered"),
            sql<string>`count(*) FILTER (WHERE first_opened_at IS NOT NULL)`.as("opened"),
            sql<string>`count(*) FILTER (WHERE first_clicked_at IS NOT NULL)`.as("clicked"),
            sql<string>`count(*) FILTER (WHERE ${UNSUBSCRIBED})`.as("unsubscribed"),
            sql<string>`count(*) FILTER (WHERE messages.status IN ('bounced_hard', 'bounced_soft'))`.as(
              "bounced",
            ),
            sql<string>`count(*) FILTER (WHERE messages.status = 'complained')`.as("complained"),
          ])
          .where("messages.created_at", ">=", a)
          .where("messages.created_at", "<", b)
          .executeTakeFirstOrThrow();
        return {
          sent: Number(r.sent),
          delivered: Number(r.delivered),
          opened: Number(r.opened),
          clicked: Number(r.clicked),
          unsubscribed: Number(r.unsubscribed),
          bounced: Number(r.bounced),
          complained: Number(r.complained),
        };
      };
      const [current, previous] = await Promise.all([totals(from, to), totals(before, from)]);

      const day = sql<string>`to_char(messages.created_at AT TIME ZONE ${tz}, 'YYYY-MM-DD')`;
      const byDay = await base()
        .select([
          day.as("day"),
          sql<string>`count(*) FILTER (WHERE ${SENT})`.as("sent"),
          sql<string>`count(*) FILTER (WHERE first_opened_at IS NOT NULL)`.as("opened"),
          sql<string>`count(*) FILTER (WHERE first_clicked_at IS NOT NULL)`.as("clicked"),
        ])
        .where("messages.created_at", ">=", from)
        .where("messages.created_at", "<", to)
        // By position: the time zone is a parameter, so the expression would not match itself.
        .groupBy(sql`1`)
        .orderBy(sql`1`)
        .execute();

      const bySource = async (type: "campaign" | "journey") => {
        const rows = await base()
          .select([
            "messages.source_id as id",
            sql<string>`count(*) FILTER (WHERE ${SENT})`.as("sent"),
            sql<string>`count(*) FILTER (WHERE ${DELIVERED})`.as("delivered"),
            sql<string>`count(*) FILTER (WHERE first_opened_at IS NOT NULL)`.as("opened"),
            sql<string>`count(*) FILTER (WHERE first_clicked_at IS NOT NULL)`.as("clicked"),
            sql<string>`count(*) FILTER (WHERE ${UNSUBSCRIBED})`.as("unsubscribed"),
          ])
          .where("messages.source_type", "=", type)
          .where("messages.source_id", "is not", null)
          .where("messages.created_at", ">=", from)
          .where("messages.created_at", "<", to)
          .groupBy("messages.source_id")
          .orderBy(sql`count(*)`, "desc")
          .limit(25)
          .execute();
        const ids = rows.map((r) => r.id!);
        const names =
          ids.length === 0
            ? []
            : type === "campaign"
              ? await tx.selectFrom("campaigns").select(["id", "name"]).where("id", "in", ids).execute()
              : await tx.selectFrom("journeys").select(["id", "name"]).where("id", "in", ids).execute();
        return rows.map((r) => ({
          id: r.id!,
          name: names.find((n) => n.id === r.id)?.name ?? "Deleted",
          sent: Number(r.sent),
          delivered: Number(r.delivered),
          opened: Number(r.opened),
          clicked: Number(r.clicked),
          unsubscribed: Number(r.unsubscribed),
        }));
      };

      return {
        period: { days: q.days, from, to, time_zone: tz },
        email: { current, previous },
        by_day: byDay.map((d) => ({
          day: d.day,
          sent: Number(d.sent),
          opened: Number(d.opened),
          clicked: Number(d.clicked),
        })),
        campaigns: await bySource("campaign"),
        journeys: await bySource("journey"),
        definitions: DEFINITIONS,
      };
    });
  }

  /** The last 30 days: each health sign, the score, and what to do. */
  async health(ctx: TenantContext) {
    requirePermission(ctx, "analytics.read");
    const to = this.clock.now();
    const from = new Date(to.getTime() - 30 * DAY);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const m = await scopeToBrands(
        tx
          .selectFrom("messages")
          .select([
            sql<string>`count(*) FILTER (WHERE ${SENT})`.as("sent"),
            sql<string>`count(*) FILTER (WHERE ${DELIVERED})`.as("delivered"),
            sql<string>`count(*) FILTER (WHERE messages.status = 'bounced_hard')`.as("bounced_hard"),
            sql<string>`count(*) FILTER (WHERE messages.status = 'complained')`.as("complained"),
            sql<string>`count(*) FILTER (WHERE ${UNSUBSCRIBED})`.as("unsubscribed"),
            sql<string>`count(*) FILTER (WHERE first_opened_at IS NOT NULL OR first_clicked_at IS NOT NULL)`.as(
              "engaged",
            ),
          ])
          .where("messages.category", "=", "marketing")
          .where("messages.created_at", ">=", from),
        "messages",
        ctx.brands,
      ).executeTakeFirstOrThrow();
      const contacts = await tx
        .selectFrom("contacts")
        .select(sql<string>`count(*)`.as("n"))
        .where("primary_email", "is not", null)
        .executeTakeFirstOrThrow();
      const domains = await tx
        .selectFrom("sending_domains")
        .select([
          sql<string>`count(*) FILTER (WHERE status = 'verified')`.as("verified"),
          sql<string>`count(*) FILTER (WHERE status = 'failed')`.as("failed"),
        ])
        .executeTakeFirstOrThrow();
      const signs = healthSigns({
        sent: Number(m.sent),
        delivered: Number(m.delivered),
        bouncedHard: Number(m.bounced_hard),
        complained: Number(m.complained),
        unsubscribed: Number(m.unsubscribed),
        engaged: Number(m.engaged),
        contactsWithEmail: Number(contacts.n),
        marketable: await this.ports.marketable(tx, ctx.orgId),
        domainsVerified: Number(domains.verified),
        domainsFailing: Number(domains.failed),
      });
      return { period: { days: 30, from, to }, score: healthScore(signs), signs };
    });
  }

  private async timeZone(tx: Tx, orgId: string) {
    const org = await tx
      .selectFrom("organizations")
      .select("time_zone")
      .where("id", "=", orgId)
      .executeTakeFirstOrThrow();
    return org.time_zone;
  }
}

/** What each number counts, shown next to the report. */
export const DEFINITIONS = {
  sent: "Marketing emails handed to the email provider (tests and transactional emails are not counted).",
  delivered: "Emails the receiving mail server accepted.",
  opened:
    "Emails opened at least once. Only counted where open tracking is on; privacy features make this a lower bound.",
  clicked: "Emails with at least one tracked link clicked by a person (link scanners are left out).",
  unsubscribed: "Emails whose recipient unsubscribed through them.",
  bounced: "Emails the receiving server refused (hard) or could not take for now (soft, after retries).",
  complained: "Emails the recipient marked as spam.",
};
