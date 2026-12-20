import type { MessageStatus } from "../../../shared/db-schema.js";

/**
 * Delivery events, eligibility and reputation rules of the messaging pipeline (MSG-03 to MSG-06).
 * Pure functions: no I/O.
 */

export type DeliveryEventType =
  "delivered" | "deferred" | "bounced_soft" | "bounced_hard" | "complained" | "rejected";

/** A provider's event in VEYRA's terms. Provider payload types never leave the adapters. */
export interface DeliveryEvent {
  providerMessageId: string;
  type: DeliveryEventType;
  occurredAt: Date;
  /** Short, non-personal detail: bounce type and sub-type, complaint type, diagnostic code. */
  detail: Record<string, string>;
}

/** The parts of an SES event that are read (all optional: the payload is not trusted to be complete). */
interface SesEventPayload {
  eventType?: string;
  notificationType?: string;
  mail?: { messageId?: unknown; timestamp?: unknown };
  delivery?: { timestamp?: unknown };
  deliveryDelay?: { timestamp?: unknown; delayType?: unknown };
  bounce?: {
    bounceType?: unknown;
    bounceSubType?: unknown;
    timestamp?: unknown;
    bouncedRecipients?: { diagnosticCode?: unknown }[];
  };
  complaint?: { timestamp?: unknown; complaintFeedbackType?: unknown };
  reject?: { reason?: unknown };
}

/**
 * Amazon SES event (from the configuration set's SNS destination) to delivery events. "Send",
 * "Open", "Click" and "Rendering Failure" are not delivery states here (tracking is our own, 3c).
 */
export function parseSesEvent(raw: unknown): DeliveryEvent[] {
  if (!raw || typeof raw !== "object") return [];
  const e = raw as SesEventPayload;
  const kind = e.eventType ?? e.notificationType;
  const id = e.mail?.messageId;
  if (!kind || typeof id !== "string") return [];
  const at = (v: unknown) => {
    const d = typeof v === "string" ? new Date(v) : new Date(NaN);
    return Number.isNaN(d.getTime()) ? new Date() : d;
  };
  switch (kind) {
    case "Delivery":
      return [
        { providerMessageId: id, type: "delivered", occurredAt: at(e.delivery?.timestamp), detail: {} },
      ];
    case "DeliveryDelay":
      return [
        {
          providerMessageId: id,
          type: "deferred",
          occurredAt: at(e.deliveryDelay?.timestamp),
          detail: { delay_type: String(e.deliveryDelay?.delayType ?? "") },
        },
      ];
    case "Bounce": {
      const permanent = e.bounce?.bounceType === "Permanent";
      return [
        {
          providerMessageId: id,
          type: permanent ? "bounced_hard" : "bounced_soft",
          occurredAt: at(e.bounce?.timestamp),
          detail: {
            bounce_type: String(e.bounce?.bounceType ?? ""),
            bounce_sub_type: String(e.bounce?.bounceSubType ?? ""),
            diagnostic: String(e.bounce?.bouncedRecipients?.[0]?.diagnosticCode ?? "").slice(0, 200),
          },
        },
      ];
    }
    case "Complaint":
      return [
        {
          providerMessageId: id,
          type: "complained",
          occurredAt: at(e.complaint?.timestamp),
          detail: { feedback_type: String(e.complaint?.complaintFeedbackType ?? "") },
        },
      ];
    case "Reject":
      return [
        {
          providerMessageId: id,
          type: "rejected",
          occurredAt: at(e.mail?.timestamp),
          detail: { reason: String(e.reject?.reason ?? "") },
        },
      ];
    default:
      return [];
  }
}

/**
 * The message's status after an event. "Delivered" comes only from a delivery event (MSG-03); a
 * final outcome (hard bounce, complaint, rejection) is never replaced by a weaker one, but a
 * complaint after delivery is recorded as the status.
 */
const RANK: Record<MessageStatus, number> = {
  queued: 0,
  accepted: 1,
  deferred: 2,
  bounced_soft: 3,
  delivered: 4,
  failed: 5,
  rejected: 5,
  bounced_hard: 6,
  complained: 7,
};

export function nextStatus(current: MessageStatus, event: DeliveryEventType): MessageStatus {
  return RANK[event] >= RANK[current] ? event : current;
}

export interface QuietHours {
  start: string; // "HH:MM" or "HH:MM:SS"
  end: string;
}

const minutes = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return h! * 60 + m!;
};

/** Minutes past midnight of `now` in a time zone. Unknown zones fall back to UTC. */
function localMinutes(now: Date, timeZone: string): number {
  let tz = timeZone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    tz = "UTC";
  }
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return h * 60 + m;
}

/**
 * When the quiet window ends, if `now` falls inside it in the given time zone; null otherwise. The
 * window may cross midnight (21:00 to 08:00).
 */
export function quietUntil(now: Date, timeZone: string, q: QuietHours): Date | null {
  const start = minutes(q.start);
  const end = minutes(q.end);
  if (start === end) return null;
  const local = localMinutes(now, timeZone);
  const inside = start < end ? local >= start && local < end : local >= start || local < end;
  if (!inside) return null;
  const wait = (end - local + 24 * 60) % (24 * 60);
  // To the start of the minute the window ends, plus a minute of spread.
  return new Date(Math.floor(now.getTime() / 60_000) * 60_000 + wait * 60_000 + 60_000);
}

/** Automatic pause thresholds over a rolling 7 days (ADR-0010; Gmail and Yahoo complaint limit). */
export const REPUTATION = {
  windowDays: 7,
  minAccepted: 100,
  maxBounceRate: 0.05,
  maxComplaintRate: 0.003,
  /** Home warns from these rates, well before the pause (SECURITY.md §4). */
  warnBounceRate: 0.02,
  warnComplaintRate: 0.001,
} as const;

export interface ReputationCounts {
  accepted: number;
  delivered: number;
  bounced_hard: number;
  complained: number;
}

/** A reason to pause, or null. Needs a minimum volume, so a handful of bad addresses cannot pause. */
export function pauseReason(c: ReputationCounts): string | null {
  if (c.accepted < REPUTATION.minAccepted) return null;
  const bounce = c.bounced_hard / c.accepted;
  const complaint = c.complained / c.accepted;
  const pct = (n: number) => `${(n * 100).toFixed(2)}%`;
  if (bounce > REPUTATION.maxBounceRate)
    return `Hard bounces ${pct(bounce)} of ${c.accepted} emails in 7 days (limit 5%)`;
  if (complaint > REPUTATION.maxComplaintRate)
    return `Complaints ${pct(complaint)} of ${c.accepted} emails in 7 days (limit 0.3%)`;
  return null;
}

/**
 * Send tiers (MSG-06, SECURITY.md §4): marketing emails in any 24 hours, by tier. New organizations
 * start at tier 0. Tiers up to AUTO_MAX_TIER are reached by themselves; the last one only by operators.
 */
export const SEND_TIERS = [500, 2_000, 10_000, 50_000, 200_000, 1_000_000] as const;
export const AUTO_MAX_TIER = 4;
/** A tier is held at least this long before it changes by itself. */
export const TIER_HOLD_DAYS = 3;

export interface TierInput {
  tier: number;
  /** Days since the tier last changed. */
  heldDays: number;
  paused: boolean;
  /** The reputation window (7 days). */
  counts: ReputationCounts;
}

export type TierDecision = { tier: number; reason: string } | null;

/**
 * The daily tier review. Down one tier when bounces or complaints reach the warning level (with enough
 * volume to judge); up one when the last 7 days had at least twice today's daily limit accepted, with
 * bounces and complaints well under the warnings. Never while paused (operators decide then), and at
 * most one change per TIER_HOLD_DAYS.
 */
export function reviewTier(t: TierInput): TierDecision {
  if (t.paused || t.heldDays < TIER_HOLD_DAYS) return null;
  const c = t.counts;
  const pct = (n: number) => `${(n * 100).toFixed(2)}%`;
  if (c.accepted >= REPUTATION.minAccepted) {
    const bounce = c.bounced_hard / c.accepted;
    const complaint = c.complained / c.accepted;
    if (bounce >= REPUTATION.warnBounceRate || complaint >= REPUTATION.warnComplaintRate) {
      if (t.tier === 0) return null;
      return {
        tier: t.tier - 1,
        reason: `Lowered: hard bounces ${pct(bounce)} and complaints ${pct(complaint)} in 7 days`,
      };
    }
    const limit = SEND_TIERS[t.tier] ?? SEND_TIERS[0];
    if (t.tier < AUTO_MAX_TIER && c.accepted >= 2 * limit)
      return {
        tier: t.tier + 1,
        reason: `Raised: ${c.accepted.toLocaleString("en")} emails in 7 days with hard bounces ${pct(bounce)} and complaints ${pct(complaint)}`,
      };
  }
  return null;
}
