import { sql } from "kysely";
import type { Clock } from "../../../shared/clock.js";
import { requirePermission, systemContext, type TenantContext } from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import type { MessageStatus } from "../../../shared/db-schema.js";
import { AppError, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueJob } from "../../../shared/jobs.js";
import { nextStatus, parseSesEvent, type DeliveryEvent, type DeliveryEventType } from "../domain/delivery.js";
import type { SendingMode } from "../domain/domains.js";
import { isSnsUrl, parseSnsMessage, type SnsVerifier } from "../infrastructure/sns.js";
import type { PolicyService } from "./policy-service.js";
import { scheduleRollup } from "./rollup-service.js";

export const WEBHOOK_PROCESS_TASK = "messaging:process_webhook";

/** Hard suppression on behalf of the provider (consent module). */
export type SuppressPort = (
  tx: Tx,
  ctx: TenantContext,
  address: string,
  reason: "hard_bounce" | "complaint",
  sourceRef: string,
) => Promise<boolean>;

export interface DeliverySettings {
  mode: SendingMode;
  /** The SNS topic of the SES configuration set's event destination; other topics are refused. */
  sesEventsTopicArn?: string;
}

/**
 * Delivery events (MSG-03, MSG-04): provider webhooks are verified, stored as received, and
 * processed by a job. Each event updates its message's status (never to "delivered" without a
 * delivery event), hard bounces and complaints suppress the address at once, and the 7-day counts
 * can pause marketing sending (MSG-06). In capture mode members can simulate these events on
 * emails in the test inbox, through the same processing.
 */
export class DeliveryService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly policies: PolicyService,
    private readonly suppress: SuppressPort,
    private readonly verifier: SnsVerifier,
    private readonly settings: DeliverySettings,
    private readonly confirmSubscription: (url: string) => Promise<void> = async (url) => {
      const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error(`Subscription confirmation failed (${res.status})`);
    },
  ) {}

  /** POST /public/webhooks/ses. Answers quickly; processing happens in the worker. */
  async receiveSes(body: string): Promise<"queued" | "confirmed" | "ignored"> {
    const m = parseSnsMessage(body);
    if (!m) throw validation("Not an SNS message");
    if (!this.settings.sesEventsTopicArn || m.TopicArn !== this.settings.sesEventsTopicArn)
      throw new AppError("forbidden", "Unknown topic");
    if (!(await this.verifier.verify(m, this.clock.now())))
      throw new AppError("forbidden", "Invalid signature");
    if (m.Type === "SubscriptionConfirmation") {
      if (!m.SubscribeURL || !isSnsUrl(m.SubscribeURL)) throw validation("Invalid subscription address");
      await this.confirmSubscription(m.SubscribeURL);
      return "confirmed";
    }
    if (m.Type !== "Notification") return "ignored";
    let event: unknown;
    try {
      event = JSON.parse(m.Message);
    } catch {
      return "ignored";
    }
    await this.store("ses", { sns_message_id: m.MessageId, event });
    return "queued";
  }

  /** Capture mode: what a provider would report for an email in the test inbox. */
  async simulate(ctx: TenantContext, capturedId: string, type: DeliveryEventType) {
    requirePermission(ctx, "channels.manage");
    if (this.settings.mode !== "capture")
      throw new AppError("invalid_state_transition", "Events can be simulated only in capture mode");
    const providerMessageId = await withTenant(this.db, ctx.orgId, async (tx) => {
      const c = await tx
        .selectFrom("captured_emails")
        .innerJoin("messages", "messages.id", "captured_emails.message_id")
        .select(["messages.provider_message_id"])
        .where("captured_emails.id", "=", capturedId)
        .executeTakeFirst();
      if (!c?.provider_message_id) throw notFound("Captured email");
      return c.provider_message_id;
    });
    const id = await this.store(
      "capture",
      { provider_message_id: providerMessageId, type, simulated_by: ctx.userId },
      false,
    );
    return { result: await this.process(id) };
  }

  /** Worker: applies a stored webhook. Returns what it did; safe to run again. */
  async process(webhookId: string): Promise<string> {
    const w = await this.db
      .selectFrom("inbound_webhooks")
      .select(["id", "provider", "body", "processed_at"])
      .where("id", "=", webhookId)
      .executeTakeFirst();
    if (!w) return "missing";
    if (w.processed_at) return "already processed";
    const body = w.body as { event?: unknown; provider_message_id?: unknown; type?: unknown };
    const events: DeliveryEvent[] =
      w.provider === "ses"
        ? parseSesEvent(body.event)
        : [
            {
              providerMessageId: String(body.provider_message_id),
              type: body.type as DeliveryEventType,
              occurredAt: this.clock.now(),
              detail: { simulated: "true" },
            },
          ];
    const results: string[] = [];
    for (const e of events) results.push(await this.apply(w.id, w.provider, e));
    const result = (results.join("; ") || "no delivery event").slice(0, 500);
    await this.db
      .updateTable("inbound_webhooks")
      .set({ processed_at: this.clock.now(), result })
      .where("id", "=", w.id)
      .execute();
    return result;
  }

  private async apply(webhookId: string, provider: string, e: DeliveryEvent): Promise<string> {
    const found = await sql<{
      id: string;
      organization_id: string;
    }>`SELECT * FROM app_find_message_by_provider_id(${provider}, ${e.providerMessageId})`.execute(this.db);
    const ref = found.rows[0];
    if (!ref) return `${e.type}: unknown message`;
    return withTenant(this.db, ref.organization_id, async (tx) => {
      const m = await tx
        .selectFrom("messages")
        .select(["id", "status", "to_address", "category"])
        .where("id", "=", ref.id)
        .forUpdate()
        .executeTakeFirstOrThrow();
      const inserted = await tx
        .insertInto("message_events")
        .values({
          id: newId(),
          organization_id: ref.organization_id,
          message_id: m.id,
          type: e.type,
          data: JSON.stringify(e.detail),
          occurred_at: e.occurredAt,
          dedupe_key: `${webhookId}:${e.type}`,
        })
        .onConflict((oc) =>
          oc.columns(["message_id", "dedupe_key"]).where("dedupe_key", "is not", null).doNothing(),
        )
        .returning("id")
        .executeTakeFirst();
      if (!inserted) return `${e.type}: duplicate`;
      await scheduleRollup(tx, m.id);
      const status: MessageStatus = nextStatus(m.status, e.type);
      if (status !== m.status)
        await tx
          .updateTable("messages")
          .set({
            status,
            status_at: e.occurredAt,
            status_reason: e.detail.bounce_sub_type || e.detail.feedback_type || null,
          })
          .where("id", "=", m.id)
          .execute();
      const ctx = systemContext(ref.organization_id, newId());
      if (e.type === "delivered") await this.policies.count(tx, ref.organization_id, "delivered");
      if (e.type === "bounced_hard" || e.type === "complained") {
        await this.policies.count(tx, ref.organization_id, e.type);
        await this.suppress(
          tx,
          ctx,
          m.to_address,
          e.type === "complained" ? "complaint" : "hard_bounce",
          `message:${m.id}`,
        );
        const paused = await this.policies.evaluate(tx, ref.organization_id);
        if (paused) return `${e.type}: suppressed; sending paused`;
        return `${e.type}: suppressed`;
      }
      return e.type;
    });
  }

  private async store(provider: "ses" | "capture", body: object, queue = true): Promise<string> {
    const id = newId();
    await this.db.transaction().execute(async (tx) => {
      await tx
        .insertInto("inbound_webhooks")
        .values({ id, provider, body: JSON.stringify(body) })
        .execute();
      if (queue)
        await enqueueJob(
          tx,
          WEBHOOK_PROCESS_TASK,
          { webhook_id: id },
          { jobKey: `webhook:${id}`, maxAttempts: 10 },
        );
    });
    return id;
  }
}
