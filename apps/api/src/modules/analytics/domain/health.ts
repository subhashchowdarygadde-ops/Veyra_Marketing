/**
 * Marketing health (Phase 7, ANL-04). Pure: each sign of a healthy program, measured over the last
 * 30 days, rated against thresholds that mailbox providers and common practice use, with what to do.
 * Signs without enough data are shown but left out of the score.
 */
export type HealthStatus = "good" | "watch" | "poor" | "not_enough_data";

export interface HealthInputs {
  sent: number;
  delivered: number;
  bouncedHard: number;
  complained: number;
  unsubscribed: number;
  engaged: number;
  contactsWithEmail: number;
  marketable: number;
  domainsVerified: number;
  domainsFailing: number;
}

export interface HealthSign {
  key: "bounces" | "complaints" | "unsubscribes" | "engagement" | "permission" | "authentication";
  label: string;
  /** A rate between 0 and 1, or a count for authentication. */
  value: number | null;
  status: HealthStatus;
  target: string;
  advice: string;
}

/** Fewer emails than this in 30 days say too little about rates. */
export const MIN_SENT = 100;
const POINTS: Record<Exclude<HealthStatus, "not_enough_data">, number> = { good: 100, watch: 60, poor: 20 };

const rate = (n: number, d: number) => (d > 0 ? n / d : null);
/** Lower is better: good below `good`, watch below `watch`. */
const lower = (v: number | null, good: number, watch: number): HealthStatus =>
  v === null ? "not_enough_data" : v < good ? "good" : v < watch ? "watch" : "poor";
/** Higher is better. */
const higher = (v: number | null, good: number, watch: number): HealthStatus =>
  v === null ? "not_enough_data" : v >= good ? "good" : v >= watch ? "watch" : "poor";

export function healthSigns(i: HealthInputs): HealthSign[] {
  const enough = i.sent >= MIN_SENT;
  const bounce = enough ? rate(i.bouncedHard, i.sent) : null;
  const complaint = enough ? rate(i.complained, Math.max(i.delivered, 1)) : null;
  const unsub = enough ? rate(i.unsubscribed, Math.max(i.delivered, 1)) : null;
  const engaged = enough ? rate(i.engaged, Math.max(i.delivered, 1)) : null;
  const permission = i.contactsWithEmail >= 50 ? rate(i.marketable, i.contactsWithEmail) : null;
  return [
    {
      key: "bounces",
      label: "Hard bounces",
      value: bounce,
      status: lower(bounce, 0.02, 0.05),
      target: "Below 2% of emails sent",
      advice:
        "Import only addresses people gave you, and remove old lists. Bounced addresses are suppressed for you.",
    },
    {
      key: "complaints",
      label: "Spam complaints",
      value: complaint,
      status: lower(complaint, 0.001, 0.003),
      target: "Below 0.1% of delivered emails",
      advice: "Send only to people who opted in, say who you are, and make unsubscribing easy.",
    },
    {
      key: "unsubscribes",
      label: "Unsubscribes",
      value: unsub,
      status: lower(unsub, 0.005, 0.01),
      target: "Below 0.5% of delivered emails",
      advice: "Send less often or to narrower segments, and match what people signed up for.",
    },
    {
      key: "engagement",
      label: "Engaged recipients",
      value: engaged,
      status: higher(engaged, 0.15, 0.05),
      target: "At least 15% of delivered emails opened or clicked",
      advice: "Test subject lines, send at better times and stop sending to people who never engage.",
    },
    {
      key: "permission",
      label: "Contacts you may email",
      value: permission,
      status: higher(permission, 0.6, 0.3),
      target: "At least 60% of contacts with an email address",
      advice:
        "Ask for consent on your forms and in a re-permission campaign; only opted-in contacts get marketing.",
    },
    {
      key: "authentication",
      label: "Verified sending domains",
      value: i.domainsVerified,
      status:
        i.domainsVerified === 0 && i.domainsFailing === 0
          ? "not_enough_data"
          : i.domainsFailing > 0
            ? "poor"
            : "good",
      target: "Every sending domain verified (DKIM and return path)",
      advice: "Publish the DNS records shown under Settings › Sending, then check again.",
    },
  ];
}

/** 0–100 from the signs with enough data; null when none has. */
export function healthScore(signs: readonly HealthSign[]): number | null {
  const rated = signs.filter((s) => s.status !== "not_enough_data");
  if (rated.length === 0) return null;
  return Math.round(
    rated.reduce((sum, s) => sum + POINTS[s.status as keyof typeof POINTS], 0) / rated.length,
  );
}
