import { sql } from "kysely";
import { scopeToBrands } from "../../../shared/brand-scope.js";
import type { Clock } from "../../../shared/clock.js";
import { can, type TenantContext } from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import {
  KPI_DEFINITIONS,
  percent,
  rate,
  sortAttention,
  type AttentionItem,
  type Kpi,
  type KpiKey,
  type Period,
} from "../domain/home.js";
import type { HomePorts } from "./ports.js";

const DAY = 86_400_000;
/** Per rule that lists campaigns, at most this many items. */
const MAX_PER_RULE = 5;

/**
 * Home (HOME-01 to HOME-03). Each part is shown only with the permissions it needs, and campaigns
 * only of the caller's brands. Read only; nothing is stored.
 */
export class HomeService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly ports: HomePorts,
  ) {}

  // ------------------------------------------------------------------ attention (HOME-01)

  async attention(ctx: TenantContext): Promise<AttentionItem[]> {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const items: AttentionItem[] = [];
      if (can(ctx, "campaigns.read") || can(ctx, "channels.manage"))
        items.push(...(await this.sending(tx, ctx)));
      if (can(ctx, "channels.manage")) items.push(...(await this.domains(tx)));
      if (can(ctx, "campaigns.read")) items.push(...(await this.campaigns(tx, ctx)));
      if (can(ctx, "contacts.import")) items.push(...(await this.imports(tx)));
      if (can(ctx, "journeys.read")) items.push(...(await this.journeys(tx, ctx)));
      if (can(ctx, "developers.manage") && ctx.brands.all) items.push(...(await this.webhooks(tx)));
      return sortAttention(items);
    });
  }

  private async sending(tx: Tx, ctx: TenantContext): Promise<AttentionItem[]> {
    const s = await this.ports.sending(tx, ctx.orgId);
    const href = "/settings/sending-policy";
    if (s.paused_at)
      return [
        {
          key: "sending_paused",
          rule: "sending_paused",
          severity: "critical",
          title: "Marketing sending is paused",
          detail: `${s.pause_reason ?? "Bounces or complaints passed the limit."} Campaigns stop until VEYRA's team reviews and resumes sending.`,
          action: { label: "See sending health", href },
        },
      ];
    const items: AttentionItem[] = [];
    if (s.sent_24h >= s.daily_limit)
      items.push({
        key: "daily_limit_reached",
        rule: "daily_limit_reached",
        severity: "info",
        title: "Today's sending limit is reached",
        detail: `Your organization can send ${s.daily_limit.toLocaleString("en")} marketing emails in 24 hours for now. Campaigns carry on by themselves as the limit frees up; it rises after a week of sending with few bounces and complaints.`,
        action: { label: "See sending limits", href },
      });
    const problems = [];
    if (s.bounce_rate !== null && s.bounce_rate >= s.warn.bounce_rate)
      problems.push(`hard bounces at ${percent(s.bounce_rate)} (pause at ${percent(s.limits.bounce_rate)})`);
    if (s.complaint_rate !== null && s.complaint_rate >= s.warn.complaint_rate)
      problems.push(
        `complaints at ${percent(s.complaint_rate)} (pause at ${percent(s.limits.complaint_rate)})`,
      );
    if (problems.length === 0) return items;
    return [
      ...items,
      {
        key: "reputation_warning",
        rule: "reputation_warning",
        severity: "warning",
        title: "Sending health needs a look",
        detail: `Over the last ${s.window_days} days: ${problems.join(" and ")}. Clean the audience before the next campaign.`,
        action: { label: "See sending health", href },
      },
    ];
  }

  private async domains(tx: Tx): Promise<AttentionItem[]> {
    const rows = await tx.selectFrom("sending_domains").select(["id", "domain", "status"]).execute();
    const href = "/settings/sending-domains";
    if (rows.length === 0)
      return [
        {
          key: "no_sending_domain",
          rule: "no_sending_domain",
          severity: "info",
          title: "Add a sending domain",
          detail: "Campaigns need a verified domain to send from.",
          action: { label: "Add a domain", href },
        },
      ];
    return rows
      .filter((d) => d.status !== "verified")
      .map((d) => ({
        key: `domain_unverified:${d.id}`,
        rule: "domain_unverified" as const,
        severity: d.status === "failed" ? ("warning" as const) : ("info" as const),
        title: `${d.domain} is not verified`,
        detail:
          d.status === "failed"
            ? "Its DNS records were not found or do not match. Emails cannot be sent from it."
            : "Add its DNS records, then check again. Emails cannot be sent from it until then.",
        action: { label: "Check DNS records", href: `${href}/${d.id}` },
      }));
  }

  private async campaigns(tx: Tx, ctx: TenantContext): Promise<AttentionItem[]> {
    const now = this.clock.now();
    const rows = await scopeToBrands(
      tx
        .selectFrom("campaigns")
        .select([
          "id",
          "name",
          "status",
          "status_reason",
          "approval_status",
          "submitted_by",
          "created_by",
          "scheduled_at",
          "content_version",
          "tested_version",
          "updated_at",
        ])
        .where("archived_at", "is", null)
        .where((eb) =>
          eb.or([
            eb("status", "in", ["in_review", "failed", "paused"]),
            eb.and([eb("status", "=", "draft"), eb("approval_status", "=", "rejected")]),
            eb.and([eb("status", "=", "scheduled"), eb("scheduled_at", "<", new Date(now.getTime() + DAY))]),
          ]),
        )
        .orderBy("updated_at", "desc")
        .limit(200),
      "campaigns",
      ctx.brands,
    ).execute();

    const recent = (d: Date) => now.getTime() - d.getTime() < 30 * DAY;
    const items: AttentionItem[] = [];
    const add = (
      rule: AttentionItem["rule"],
      list: typeof rows,
      make: (c: (typeof rows)[number]) => Omit<AttentionItem, "key" | "rule">,
    ) => {
      for (const c of list.slice(0, MAX_PER_RULE)) items.push({ key: `${rule}:${c.id}`, rule, ...make(c) });
    };

    add(
      "campaign_failed",
      rows.filter((c) => c.status === "failed" && recent(c.updated_at)),
      (c) => ({
        severity: "critical",
        title: `${c.name} failed`,
        detail: c.status_reason ?? "Sending stopped after an error.",
        action: { label: "Open campaign", href: `/campaigns/${c.id}` },
      }),
    );
    add(
      "campaign_paused",
      rows.filter((c) => c.status === "paused"),
      (c) => ({
        severity: "warning",
        title: `${c.name} is paused`,
        detail: c.status_reason ?? "No more emails go out until it is resumed or cancelled.",
        action: { label: "Open campaign", href: `/campaigns/${c.id}` },
      }),
    );
    if (can(ctx, "campaigns.approve"))
      add(
        "approval_waiting",
        rows.filter(
          (c) => c.status === "in_review" && c.approval_status === "pending" && c.submitted_by !== ctx.userId,
        ),
        (c) => ({
          severity: "warning",
          title: `${c.name} is waiting for your review`,
          detail: "It cannot be launched until someone approves it.",
          action: { label: "Review", href: `/campaigns/${c.id}` },
        }),
      );
    if (ctx.userId)
      add(
        "campaign_rejected",
        rows.filter(
          (c) =>
            c.status === "draft" &&
            c.approval_status === "rejected" &&
            (c.submitted_by === ctx.userId || c.created_by === ctx.userId),
        ),
        (c) => ({
          severity: "info",
          title: `Changes were asked for on ${c.name}`,
          detail: "Read the review comments, change the campaign and submit it again.",
          action: { label: "Open campaign", href: `/campaigns/${c.id}` },
        }),
      );
    add(
      "campaign_untested",
      rows.filter((c) => c.status === "scheduled" && c.tested_version !== c.content_version),
      (c) => ({
        severity: "warning",
        title: `${c.name} goes out within 24 hours without a test of its latest content`,
        detail: "Send a test to check how it looks before it goes out.",
        action: { label: "Open campaign", href: `/campaigns/${c.id}` },
      }),
    );
    return items;
  }

  /** Journeys where contacts stopped on a failed step in the last 24 hours (JRN-08). */
  private async journeys(tx: Tx, ctx: TenantContext): Promise<AttentionItem[]> {
    const since = new Date(this.clock.now().getTime() - DAY);
    const rows = await scopeToBrands(
      tx
        .selectFrom("journey_runs")
        .innerJoin("journeys", "journeys.id", "journey_runs.journey_id")
        .select(["journeys.id", "journeys.name", (eb) => eb.fn.countAll<string>().as("n")])
        .where("journey_runs.status", "=", "failed")
        .where("journey_runs.ended_at", ">=", since)
        .groupBy(["journeys.id", "journeys.name"])
        .orderBy("n", "desc")
        .limit(MAX_PER_RULE),
      "journeys",
      ctx.brands,
      { shared: false },
    ).execute();
    return rows.map((j) => {
      const n = Number(j.n);
      return {
        key: `journey_failing:${j.id}`,
        rule: "journey_failing" as const,
        severity: "warning" as const,
        title: `${j.name}: ${n} contact${n === 1 ? "" : "s"} stopped on a failed step`,
        detail: "In the last 24 hours. See why in each contact's steps, fix the cause and retry them.",
        action: { label: "See failed contacts", href: `/journeys/${j.id}?tab=contacts&status=failed` },
      };
    });
  }

  private async imports(tx: Tx): Promise<AttentionItem[]> {
    const since = new Date(this.clock.now().getTime() - 7 * DAY);
    const rows = await tx
      .selectFrom("imports")
      .select(["id", "filename", "error"])
      .where("status", "=", "failed")
      .where("created_at", ">=", since)
      .orderBy("created_at", "desc")
      .limit(MAX_PER_RULE)
      .execute();
    return rows.map((i) => ({
      key: `import_failed:${i.id}`,
      rule: "import_failed" as const,
      severity: "warning" as const,
      title: `The import of ${i.filename} failed`,
      detail: i.error ?? "No contacts were changed by the rows that did not run.",
      action: { label: "Open import", href: `/audience/imports/${i.id}` },
    }));
  }

  private async webhooks(tx: Tx): Promise<AttentionItem[]> {
    const since = new Date(this.clock.now().getTime() - DAY);
    const rows = await tx
      .selectFrom("webhook_endpoints")
      .select(["id", "url", "status", "consecutive_failures", "last_failure_at", "last_success_at"])
      .where((eb) =>
        eb.or([
          eb.and([eb("status", "=", "disabled"), eb("consecutive_failures", ">", 0)]),
          eb.and([
            eb("status", "=", "active"),
            eb("last_failure_at", ">=", since),
            eb.or([eb("last_success_at", "is", null), eb("last_success_at", "<", eb.ref("last_failure_at"))]),
          ]),
        ]),
      )
      .orderBy("last_failure_at", "desc")
      .limit(MAX_PER_RULE)
      .execute();
    return rows.map((w) =>
      w.status === "disabled"
        ? {
            key: `webhook_disabled:${w.id}`,
            rule: "webhook_disabled" as const,
            severity: "warning" as const,
            title: "A webhook endpoint was switched off",
            detail: `${w.url} accepted nothing for 72 hours. Fix it, then enable it again.`,
            action: { label: "Open webhooks", href: "/settings/webhooks" },
          }
        : {
            key: `webhook_failing:${w.id}`,
            rule: "webhook_failing" as const,
            severity: "info" as const,
            title: "A webhook endpoint is failing",
            detail: `Deliveries to ${w.url} are failing and being retried.`,
            action: { label: "See deliveries", href: "/settings/webhooks" },
          },
    );
  }

  // ------------------------------------------------------------------ KPIs (HOME-02)

  async kpis(ctx: TenantContext, days: Period): Promise<{ days: Period; from: Date; to: Date; kpis: Kpi[] }> {
    const to = this.clock.now();
    const from = new Date(to.getTime() - days * DAY);
    const before = new Date(from.getTime() - days * DAY);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const kpis: Kpi[] = [];
      const kpi = (key: KpiKey, value: number | null, previous: number | null, available = true): Kpi => ({
        key,
        ...KPI_DEFINITIONS[key],
        value,
        previous,
        available,
      });

      if (can(ctx, "contacts.read")) {
        const c = await tx
          .selectFrom("contacts")
          .select([
            sql<string>`count(*)`.as("total"),
            sql<string>`count(*) FILTER (WHERE created_at >= ${from})`.as("new"),
            sql<string>`count(*) FILTER (WHERE created_at >= ${before} AND created_at < ${from})`.as(
              "new_before",
            ),
          ])
          .executeTakeFirstOrThrow();
        kpis.push(
          kpi("audience", Number(c.total), null),
          kpi("new_contacts", Number(c.new), Number(c.new_before)),
          kpi("marketable", await this.ports.marketable(tx, ctx.orgId), null),
        );
      }

      if (can(ctx, "analytics.read")) {
        const m = await scopeToBrands(
          tx
            .selectFrom("messages")
            .select([
              sql<string>`count(*) FILTER (WHERE created_at >= ${from} AND status NOT IN ('queued', 'rejected', 'failed'))`.as(
                "sent",
              ),
              sql<string>`count(*) FILTER (WHERE created_at >= ${from} AND status IN ('delivered', 'complained'))`.as(
                "delivered",
              ),
              sql<string>`count(*) FILTER (WHERE created_at >= ${from} AND first_clicked_at IS NOT NULL)`.as(
                "clicked",
              ),
              sql<string>`count(*) FILTER (WHERE created_at < ${from} AND status NOT IN ('queued', 'rejected', 'failed'))`.as(
                "sent_before",
              ),
              sql<string>`count(*) FILTER (WHERE created_at < ${from} AND status IN ('delivered', 'complained'))`.as(
                "delivered_before",
              ),
              sql<string>`count(*) FILTER (WHERE created_at < ${from} AND first_clicked_at IS NOT NULL)`.as(
                "clicked_before",
              ),
            ])
            .where("category", "=", "marketing")
            .where("created_at", ">=", before)
            .where("created_at", "<=", to),
          "messages",
          ctx.brands,
        ).executeTakeFirstOrThrow();
        const n = (k: keyof typeof m) => Number(m[k]);
        kpis.push(
          kpi("sent", n("sent"), n("sent_before")),
          kpi(
            "delivery_rate",
            rate(n("delivered"), n("sent")),
            rate(n("delivered_before"), n("sent_before")),
          ),
          kpi(
            "click_rate",
            rate(n("clicked"), n("delivered")),
            rate(n("clicked_before"), n("delivered_before")),
          ),
          kpi("conversions", null, null, false),
          kpi("leads", null, null, false),
        );
      }
      return { days, from, to, kpis };
    });
  }

  // ------------------------------------------------------------------ upcoming (HOME-03)

  async upcoming(ctx: TenantContext) {
    if (!can(ctx, "campaigns.read")) return { scheduled: [], in_review: [] };
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const base = () =>
        scopeToBrands(
          tx
            .selectFrom("campaigns")
            .innerJoin("brands", "brands.id", "campaigns.brand_id")
            .select([
              "campaigns.id",
              "campaigns.name",
              "campaigns.status",
              "campaigns.scheduled_at",
              "campaigns.send_time",
              "campaigns.recipient_count",
              "campaigns.brand_id",
              "brands.name as brand_name",
              "campaigns.updated_at",
            ])
            .where("campaigns.archived_at", "is", null),
          "campaigns",
          ctx.brands,
        );
      const scheduled = await base()
        .where("campaigns.status", "=", "scheduled")
        .orderBy("campaigns.scheduled_at", "asc")
        .limit(10)
        .execute();
      const inReview = await base()
        .where("campaigns.status", "=", "in_review")
        .orderBy("campaigns.updated_at", "asc")
        .limit(10)
        .execute();
      return { scheduled, in_review: inReview };
    });
  }
}
