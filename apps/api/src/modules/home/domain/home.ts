/**
 * Home v1 (HOME-01 to HOME-03): what needs attention, the KPI strip and what is coming up. Everything
 * here is computed from real data on request; nothing is stored.
 */

export type Severity = "critical" | "warning" | "info";

export interface AttentionItem {
  /** Stable key of the rule and its subject, e.g. `campaign_failed:{id}`. */
  key: string;
  rule: AttentionRule;
  severity: Severity;
  title: string;
  detail: string;
  action: { label: string; href: string };
}

export type AttentionRule =
  | "sending_paused"
  | "reputation_warning"
  | "daily_limit_reached"
  | "no_sending_domain"
  | "domain_unverified"
  | "approval_waiting"
  | "campaign_rejected"
  | "campaign_failed"
  | "campaign_paused"
  | "campaign_untested"
  | "import_failed"
  | "webhook_disabled"
  | "webhook_failing"
  | "journey_failing";

const ORDER: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };

/** Most severe first; within a severity, in the order the rules produced them. */
export function sortAttention(items: AttentionItem[]): AttentionItem[] {
  return items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => ORDER[a.item.severity] - ORDER[b.item.severity] || a.i - b.i)
    .map((x) => x.item);
}

/** Periods the KPI strip offers, in days. */
export const PERIODS = [7, 30, 90] as const;
export type Period = (typeof PERIODS)[number];

export type KpiKey =
  | "audience"
  | "new_contacts"
  | "marketable"
  | "sent"
  | "delivery_rate"
  | "click_rate"
  | "conversions"
  | "leads";

export interface Kpi {
  key: KpiKey;
  label: string;
  /** null when it cannot be computed (nothing to divide by) or is not available yet. */
  value: number | null;
  /** The same number for the period before, when it has one. */
  previous: number | null;
  format: "count" | "rate";
  definition: string;
  /** false when the feature that produces it is not built yet (the number is not shown as zero). */
  available: boolean;
}

export const KPI_DEFINITIONS: Record<KpiKey, { label: string; format: Kpi["format"]; definition: string }> = {
  audience: { label: "Audience", format: "count", definition: "Contacts in the organization now." },
  new_contacts: {
    label: "New contacts",
    format: "count",
    definition: "Contacts created in the period, by any path (form, import, API, by hand).",
  },
  marketable: {
    label: "Marketable contacts",
    format: "count",
    definition: "Contacts that may receive email marketing now: opted in to email and not suppressed.",
  },
  sent: {
    label: "Sends",
    format: "count",
    definition: "Campaign and journey emails created in the period that the provider accepted.",
  },
  delivery_rate: {
    label: "Delivery rate",
    format: "rate",
    definition:
      "Delivered ÷ sent, for those emails. Delivered only counts delivery reports from the provider.",
  },
  click_rate: {
    label: "Click rate",
    format: "rate",
    definition:
      "Recipients who clicked at least once ÷ delivered. Clicks that look like link scanners are not counted.",
  },
  conversions: {
    label: "Conversions",
    format: "count",
    definition: "Conversions need goals, which arrive with journeys and web tracking.",
  },
  leads: {
    label: "Leads",
    format: "count",
    definition: "Leads passed to VEYRA Sales arrive with the Sales connection.",
  },
};

export function rate(numerator: number, denominator: number): number | null {
  return denominator > 0 ? numerator / denominator : null;
}

export function percent(r: number): string {
  return `${(Math.round(r * 1000) / 10).toLocaleString("en")}%`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
}
