import { sql } from "kysely";
import { audit } from "../../../shared/audit.js";
import type { Clock } from "../../../shared/clock.js";
import {
  requireAllBrands,
  requirePermission,
  systemContext,
  type TenantContext,
} from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import { validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { REPUTATION, pauseReason, quietUntil, type ReputationCounts } from "../domain/delivery.js";

export interface PolicyInput {
  frequency_cap_count: number | null;
  frequency_cap_days: number;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  /** Marketing emails an hour, at most (100 to 1,000,000); null: no limit. Left out: unchanged. */
  max_per_hour?: number | null;
}

export interface SendingStatus {
  paused_at: Date | null;
  pause_reason: string | null;
  window_days: number;
  accepted: number;
  bounce_rate: number | null;
  complaint_rate: number | null;
  warn: { bounce_rate: number; complaint_rate: number };
  limits: { bounce_rate: number; complaint_rate: number };
}

export type Eligibility =
  { ok: true } | { ok: false; reject: "sending_paused" | "frequency_cap" } | { ok: false; deferUntil: Date };

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const hhmm = (t: string | null) => (t ? t.slice(0, 5) : null);

/**
 * The organization's sending policy (MSG-05, MSG-06): frequency cap and quiet hours for marketing
 * messages, and the automatic pause when bounces or complaints pass the limits. Transactional and
 * test messages are not capped, delayed or paused; hard suppression applies to every message.
 */
export class PolicyService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  async get(ctx: TenantContext) {
    requirePermission(ctx, "content.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const p = await this.load(tx, ctx.orgId);
      const counts = await this.counts(tx);
      return {
        frequency_cap_count: p.frequency_cap_count,
        frequency_cap_days: p.frequency_cap_days,
        quiet_hours_start: hhmm(p.quiet_hours_start),
        quiet_hours_end: hhmm(p.quiet_hours_end),
        max_per_hour: p.max_per_hour,
        paused_at: p.paused_at,
        pause_reason: p.pause_reason,
        reputation: {
          window_days: REPUTATION.windowDays,
          ...counts,
          bounce_rate: counts.accepted ? counts.bounced_hard / counts.accepted : 0,
          complaint_rate: counts.accepted ? counts.complained / counts.accepted : 0,
          limits: { bounce_rate: REPUTATION.maxBounceRate, complaint_rate: REPUTATION.maxComplaintRate },
        },
      };
    });
  }

  async update(ctx: TenantContext, input: PolicyInput) {
    requirePermission(ctx, "channels.manage");
    requireAllBrands(ctx);
    const errors = [];
    if ((input.quiet_hours_start === null) !== (input.quiet_hours_end === null))
      errors.push({ field: "quiet_hours_end", code: "required", message: "Set both times, or neither" });
    for (const k of ["quiet_hours_start", "quiet_hours_end"] as const)
      if (input[k] !== null && !TIME.test(input[k]!))
        errors.push({ field: k, code: "invalid", message: "Use a time like 21:00" });
    if (
      input.max_per_hour !== undefined &&
      input.max_per_hour !== null &&
      (!Number.isInteger(input.max_per_hour) || input.max_per_hour < 100 || input.max_per_hour > 1_000_000)
    )
      errors.push({ field: "max_per_hour", code: "invalid", message: "Use a number from 100 to 1,000,000" });
    if (input.quiet_hours_start && input.quiet_hours_start === input.quiet_hours_end)
      errors.push({ field: "quiet_hours_end", code: "invalid", message: "Start and end must differ" });
    if (errors.length) throw validation("Check the highlighted fields", errors);
    await withTenant(this.db, ctx.orgId, async (tx) => {
      await this.load(tx, ctx.orgId);
      await tx
        .updateTable("sending_policies")
        .set({ ...input, updated_by: ctx.userId })
        .where("organization_id", "=", ctx.orgId)
        .execute();
      await audit(tx, ctx, {
        action: "sending_policy.updated",
        subjectType: "organization",
        subjectId: ctx.orgId,
        changes: { ...input },
      });
    });
    return this.get(ctx);
  }

  /** Whether a marketing message may go now. Called by the pipeline, in the message's transaction. */
  async eligibility(
    tx: Tx,
    orgId: string,
    m: { id: string; contact_id: string | null; created_at: Date },
  ): Promise<Eligibility> {
    const p = await this.load(tx, orgId);
    if (p.paused_at) return { ok: false, reject: "sending_paused" };
    if (p.frequency_cap_count && m.contact_id) {
      const since = new Date(this.clock.now().getTime() - p.frequency_cap_days * 86_400_000);
      const { n } = await tx
        .selectFrom("messages")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .where("contact_id", "=", m.contact_id)
        .where("category", "=", "marketing")
        .where("id", "<>", m.id)
        .where("status", "in", ["accepted", "delivered", "deferred", "bounced_soft", "complained"])
        .where("status_at", ">=", since)
        .executeTakeFirstOrThrow();
      if (Number(n) >= p.frequency_cap_count) return { ok: false, reject: "frequency_cap" };
    }
    if (p.quiet_hours_start && p.quiet_hours_end) {
      const zone = await tx
        .selectFrom("organizations")
        .leftJoin("contacts", (j) =>
          j.on("contacts.id", "=", m.contact_id ?? "00000000-0000-0000-0000-000000000000"),
        )
        .select(["organizations.time_zone as org_tz", "contacts.time_zone as contact_tz"])
        .where("organizations.id", "=", orgId)
        .executeTakeFirst();
      const until = quietUntil(this.clock.now(), zone?.contact_tz || zone?.org_tz || "UTC", {
        start: p.quiet_hours_start,
        end: p.quiet_hours_end,
      });
      if (until) return { ok: false, deferUntil: until };
    }
    return { ok: true };
  }

  /**
   * How many more marketing emails the organization may queue in the rolling hour (campaign
   * dispatch), or null when it has no hourly limit.
   */
  async hourlyAllowance(tx: Tx, orgId: string): Promise<number | null> {
    const p = await this.load(tx, orgId);
    if (!p.max_per_hour) return null;
    const since = new Date(this.clock.now().getTime() - 3_600_000);
    const { n } = await tx
      .selectFrom("messages")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("organization_id", "=", orgId)
      .where("category", "=", "marketing")
      .where("created_at", ">=", since)
      .executeTakeFirstOrThrow();
    return Math.max(0, p.max_per_hour - Number(n));
  }

  /** Why marketing sending is paused for the organization, or null (campaign readiness and dispatch). */
  async pausedReason(tx: Tx, orgId: string): Promise<string | null> {
    const p = await this.load(tx, orgId);
    return p.paused_at ? (p.pause_reason ?? "Sending is paused") : null;
  }

  /**
   * Contacts that already reached the frequency cap (campaign audiences, CMP-03): the same count as
   * eligibility() uses when each message is sent.
   */
  async cappedContacts(tx: Tx, orgId: string, contactIds: string[]): Promise<Set<string>> {
    const p = await this.load(tx, orgId);
    if (!p.frequency_cap_count || contactIds.length === 0) return new Set();
    const since = new Date(this.clock.now().getTime() - p.frequency_cap_days * 86_400_000);
    const rows = await tx
      .selectFrom("messages")
      .select("contact_id")
      .where("contact_id", "in", contactIds)
      .where("category", "=", "marketing")
      .where("status", "in", ["accepted", "delivered", "deferred", "bounced_soft", "complained"])
      .where("status_at", ">=", since)
      .groupBy("contact_id")
      .having((eb) => eb.fn.countAll(), ">=", p.frequency_cap_count)
      .execute();
    return new Set(rows.map((r) => r.contact_id!));
  }

  /** Counts a message accepted by the provider, or a delivery outcome, for today. */
  async count(tx: Tx, orgId: string, what: keyof ReputationCounts) {
    const day = this.clock.now().toISOString().slice(0, 10);
    await tx
      .insertInto("send_reputation_daily")
      .values({ organization_id: orgId, day, [what]: 1 })
      .onConflict((oc) =>
        oc
          .columns(["organization_id", "day"])
          .doUpdateSet((eb) => ({ [what]: eb(`send_reputation_daily.${what}`, "+", 1) })),
      )
      .execute();
  }

  /** After a hard bounce or complaint: pauses marketing sending when the 7-day rates pass the limits. */
  async evaluate(tx: Tx, orgId: string): Promise<string | null> {
    const p = await this.load(tx, orgId);
    if (p.paused_at) return null;
    const reason = pauseReason(await this.counts(tx));
    if (!reason) return null;
    await tx
      .updateTable("sending_policies")
      .set({ paused_at: this.clock.now(), pause_reason: reason })
      .where("organization_id", "=", orgId)
      .execute();
    await audit(tx, systemContext(orgId, newId()), {
      action: "sending.paused",
      subjectType: "organization",
      subjectId: orgId,
      changes: { reason },
    });
    return reason;
  }

  /** Operators only (scripts/resume-sending.ts), after reviewing the cause with the customer. */
  async resume(orgId: string, note: string) {
    await withTenant(this.db, orgId, async (tx) => {
      const p = await this.load(tx, orgId);
      await tx
        .updateTable("sending_policies")
        .set({ paused_at: null, pause_reason: null })
        .where("organization_id", "=", orgId)
        .execute();
      await audit(tx, systemContext(orgId, newId()), {
        action: "sending.resumed",
        subjectType: "organization",
        subjectId: orgId,
        changes: { previous_reason: p.pause_reason, note },
      });
    });
  }

  /**
   * The organization's sending health for Home (inside the caller's transaction): the automatic
   * pause, and bounce and complaint rates over the reputation window with their warning and pause
   * limits. Rates are null until enough emails were accepted to judge them.
   */
  async statusInTx(tx: Tx, orgId: string): Promise<SendingStatus> {
    const p = await this.load(tx, orgId);
    const c = await this.counts(tx);
    const judged = c.accepted >= REPUTATION.minAccepted;
    return {
      paused_at: p.paused_at,
      pause_reason: p.pause_reason,
      window_days: REPUTATION.windowDays,
      accepted: c.accepted,
      bounce_rate: judged ? c.bounced_hard / c.accepted : null,
      complaint_rate: judged ? c.complained / c.accepted : null,
      warn: { bounce_rate: REPUTATION.warnBounceRate, complaint_rate: REPUTATION.warnComplaintRate },
      limits: { bounce_rate: REPUTATION.maxBounceRate, complaint_rate: REPUTATION.maxComplaintRate },
    };
  }

  private async counts(tx: Tx): Promise<ReputationCounts> {
    const since = new Date(this.clock.now().getTime() - (REPUTATION.windowDays - 1) * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const r = await tx
      .selectFrom("send_reputation_daily")
      .select([
        sql<string>`coalesce(sum(accepted), 0)`.as("accepted"),
        sql<string>`coalesce(sum(delivered), 0)`.as("delivered"),
        sql<string>`coalesce(sum(bounced_hard), 0)`.as("bounced_hard"),
        sql<string>`coalesce(sum(complained), 0)`.as("complained"),
      ])
      .where("day", ">=", since)
      .executeTakeFirstOrThrow();
    return {
      accepted: Number(r.accepted),
      delivered: Number(r.delivered),
      bounced_hard: Number(r.bounced_hard),
      complained: Number(r.complained),
    };
  }

  private async load(tx: Tx, orgId: string) {
    await tx
      .insertInto("sending_policies")
      .values({ organization_id: orgId, frequency_cap_count: 3 })
      .onConflict((oc) => oc.column("organization_id").doNothing())
      .execute();
    return tx
      .selectFrom("sending_policies")
      .selectAll()
      .where("organization_id", "=", orgId)
      .executeTakeFirstOrThrow();
  }
}
