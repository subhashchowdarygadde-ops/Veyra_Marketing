import { sql } from "kysely";
import { audit } from "../../../shared/audit.js";
import type { Clock } from "../../../shared/clock.js";
import { requirePermission, type TenantContext } from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import { notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueJob } from "../../../shared/jobs.js";
import { decodeCursor, encodeCursor } from "../../../shared/pagination.js";
import { isAllowListed, type SendingMode } from "../domain/domains.js";
import type { PolicyService } from "./policy-service.js";
import { scheduleRollup } from "./rollup-service.js";
import type { EngagementService, TrackingOptions } from "./engagement-service.js";
import type { EmailProvider } from "./providers.js";
import type { SenderService } from "./sender-service.js";

export const MESSAGE_SEND_TASK = "messaging:send";
export const MESSAGING_MAINTENANCE_TASK = "messaging:maintenance";

const MAX_TEST_RECIPIENTS = 5;
const MAX_PREPARED_TEST_RECIPIENTS = 10;

/** A rendered email to queue (queueInTx). */
export interface QueuedEmail {
  brand_id: string | null;
  category: "marketing" | "transactional" | "test";
  source_type: "test" | "campaign" | "journey";
  source_id: string | null;
  contact_id: string | null;
  to: string;
  sender: { id: string; from_name: string; from_email: string; reply_to: string | null };
  subject: string;
  html: string;
  text: string;
  /** Extra headers, such as List-Unsubscribe. */
  headers: Record<string, string>;
  idempotency_key: string;
  created_by: string | null;
  /** Click and open tracking (campaigns and journeys only; needs source_id). */
  tracking?: TrackingOptions;
}

/** A template rendered for a test send (content module, with sample values). */
export interface TestContent {
  brand_id: string;
  name: string;
  subject: string | null;
  html: string | null;
  text: string | null;
  issues: { path: string; message: string }[];
}

/** Ports onto other modules, wired in app.ts. */
export interface MessagingPorts {
  renderTest(ctx: TenantContext, templateId: string): Promise<TestContent>;
  /** Email addresses of the organization's active members. */
  memberEmails(ctx: TenantContext): Promise<string[]>;
  /** Hard suppression (consent module). */
  isSuppressed(tx: Tx, orgId: string, address: string): Promise<boolean>;
}

export interface SendingPolicy {
  mode: SendingMode;
  allowlist: readonly string[];
}

const MESSAGE_COLUMNS = [
  "id",
  "brand_id",
  "channel",
  "category",
  "source_type",
  "source_id",
  "to_address",
  "sender_identity_id",
  "subject",
  "provider",
  "status",
  "status_reason",
  "status_at",
  "created_at",
] as const;

function fromHeader(name: string, email: string): string {
  return `"${name.replace(/["\\]/g, "")}" <${email}>`;
}

/**
 * The messaging pipeline (ADR-0007), first part: messages are created with their rendered content
 * and an idempotency key, and the worker hands them to the provider. Before that, every message is
 * checked against hard suppression and the sending mode: in capture mode emails go to the test
 * inbox, in allowlist mode only listed addresses are sent to. Marketing messages also respect the
 * automatic pause, the frequency cap and quiet hours (PolicyService); consent is checked when
 * campaigns choose recipients (3c). Delivery events are applied by DeliveryService.
 */
export class MessagingService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly provider: EmailProvider,
    private readonly policy: SendingPolicy,
    private readonly senders: SenderService,
    private readonly ports: MessagingPorts,
    private readonly policies: PolicyService,
    private readonly engagement: EngagementService | null = null,
  ) {}

  status() {
    return {
      mode: this.policy.mode,
      provider: this.provider.name,
      allowlist_size: this.policy.allowlist.length,
    };
  }

  /**
   * Sends a template to members of the organization (at most 5), with sample personalisation and
   * "[Test]" before the subject. Test emails never go to contacts or other addresses.
   */
  async sendTest(
    ctx: TenantContext,
    input: { template_id: string; sender_identity_id: string; to: string[] },
  ) {
    requirePermission(ctx, "content.write");
    const to = [...new Set(input.to.map((a) => a.trim().toLowerCase()))];
    if (to.length === 0 || to.length > MAX_TEST_RECIPIENTS)
      throw validation("Check the highlighted fields", [
        { field: "to", code: "invalid", message: `Send to 1 to ${MAX_TEST_RECIPIENTS} addresses` },
      ]);
    // The template first: one the caller cannot see answers 404 whatever else is wrong.
    const content = await this.ports.renderTest(ctx, input.template_id);
    const members = new Set((await this.ports.memberEmails(ctx)).map((e) => e.toLowerCase()));
    const outside = to.filter((a) => !members.has(a));
    if (outside.length)
      throw validation("Check the highlighted fields", [
        {
          field: "to",
          code: "not_member",
          message: `Test emails go only to members of your organization: ${outside.join(", ")}`,
        },
      ]);
    if (content.issues.length || !content.html || content.text === null || content.subject === null)
      throw validation(
        "Fix the issues in this template before sending a test",
        content.issues.map((i) => ({ field: i.path, code: "issue", message: i.message })),
      );
    const subject = `[Test] ${content.subject || content.name}`;

    const ids = await withTenant(this.db, ctx.orgId, async (tx) => {
      const sender = await this.senders.findUsable(tx, ctx, input.sender_identity_id, content.brand_id);
      const created: { id: string; to_address: string }[] = [];
      const batch = newId();
      for (const address of to) {
        const id = newId();
        await tx
          .insertInto("messages")
          .values({
            id,
            organization_id: ctx.orgId,
            brand_id: content.brand_id,
            category: "test",
            source_type: "test",
            source_id: input.template_id,
            to_address: address,
            sender_identity_id: sender.id,
            subject,
            idempotency_key: `test:${batch}:${address}`,
            created_by: ctx.userId,
          })
          .execute();
        await tx
          .insertInto("message_payloads")
          .values({
            message_id: id,
            organization_id: ctx.orgId,
            from_header: fromHeader(sender.from_name, sender.from_email),
            reply_to: sender.reply_to,
            subject,
            html: content.html!,
            text: content.text!,
            headers: JSON.stringify({ "X-Veyra-Message-Id": id }),
          })
          .execute();
        await this.event(tx, ctx.orgId, id, "queued");
        await enqueueJob(
          tx,
          MESSAGE_SEND_TASK,
          { organization_id: ctx.orgId, message_id: id },
          { jobKey: `message:${id}`, maxAttempts: 8 },
        );
        created.push({ id, to_address: address });
      }
      await audit(tx, ctx, {
        action: "email_template.test_sent",
        subjectType: "email_template",
        subjectId: input.template_id,
        brandId: content.brand_id,
        changes: { to, sender_identity_id: sender.id },
      });
      return created;
    });
    return { mode: this.policy.mode, messages: ids.map((m) => ({ ...m, status: "queued" as const })) };
  }

  /**
   * Queues one rendered email in the caller's transaction (campaigns, later journeys). The
   * idempotency key makes a retried batch queue each message once: an existing message is returned.
   */
  async queueInTx(tx: Tx, orgId: string, m: QueuedEmail): Promise<{ id: string; created: boolean }> {
    const id = newId();
    const inserted = await tx
      .insertInto("messages")
      .values({
        id,
        organization_id: orgId,
        brand_id: m.brand_id,
        category: m.category,
        source_type: m.source_type,
        source_id: m.source_id,
        contact_id: m.contact_id,
        to_address: m.to,
        sender_identity_id: m.sender.id,
        subject: m.subject,
        idempotency_key: m.idempotency_key,
        created_by: m.created_by,
      })
      .onConflict((oc) => oc.columns(["organization_id", "idempotency_key"]).doNothing())
      .returning("id")
      .executeTakeFirst();
    if (!inserted) {
      const existing = await tx
        .selectFrom("messages")
        .select("id")
        .where("idempotency_key", "=", m.idempotency_key)
        .executeTakeFirstOrThrow();
      return { id: existing.id, created: false };
    }
    let html = m.html;
    if (m.tracking && this.engagement && m.source_id && m.source_type !== "test")
      html = await this.engagement.instrument(
        tx,
        orgId,
        id,
        { type: m.source_type, id: m.source_id },
        html,
        m.tracking,
      );
    await tx
      .insertInto("message_payloads")
      .values({
        message_id: id,
        organization_id: orgId,
        from_header: fromHeader(m.sender.from_name, m.sender.from_email),
        reply_to: m.sender.reply_to,
        subject: m.subject,
        html,
        text: m.text,
        headers: JSON.stringify({ ...m.headers, "X-Veyra-Message-Id": id }),
      })
      .execute();
    await this.event(tx, orgId, id, "queued");
    await enqueueJob(
      tx,
      MESSAGE_SEND_TASK,
      { organization_id: orgId, message_id: id },
      { jobKey: `message:${id}`, maxAttempts: 8 },
    );
    return { id, created: true };
  }

  /**
   * Test sends of content rendered by the caller (campaigns, CMP-07): up to 10 addresses, inside or
   * outside the organization. Suppression still applies when each message is sent.
   */
  async sendPreparedTest(
    ctx: TenantContext,
    input: {
      brand_id: string;
      source_id: string;
      sender_identity_id: string;
      to: string[];
      content: { subject: string; html: string; text: string; headers?: Record<string, string> };
    },
  ) {
    const to = [...new Set(input.to.map((a) => a.trim().toLowerCase()))];
    const errors = [];
    if (to.length === 0 || to.length > MAX_PREPARED_TEST_RECIPIENTS)
      errors.push({
        field: "to",
        code: "invalid",
        message: `Send to 1 to ${MAX_PREPARED_TEST_RECIPIENTS} addresses`,
      });
    const bad = to.filter((a) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a) || a.length > 254);
    if (bad.length)
      errors.push({ field: "to", code: "invalid", message: `Not an email address: ${bad.join(", ")}` });
    if (errors.length) throw validation("Check the highlighted fields", errors);
    const subject = `[Test] ${input.content.subject}`;
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const sender = await this.senders.findUsable(tx, ctx, input.sender_identity_id, input.brand_id);
      const batch = newId();
      const messages = [];
      for (const address of to) {
        const { id } = await this.queueInTx(tx, ctx.orgId, {
          brand_id: input.brand_id,
          category: "test",
          source_type: "test",
          source_id: input.source_id,
          contact_id: null,
          to: address,
          sender,
          subject,
          html: input.content.html,
          text: input.content.text,
          headers: input.content.headers ?? {},
          idempotency_key: `test:${batch}:${address}`,
          created_by: ctx.userId,
        });
        messages.push({ id, to_address: address, status: "queued" as const });
      }
      return { mode: this.policy.mode, messages };
    });
  }

  /**
   * Worker: sends one queued message.  /**
   * Worker: sends one queued message. Returns what happened. Throws when the provider asks to retry
   * (the job is retried with back-off); on the last attempt the message is marked failed instead.
   */
  async deliver(orgId: string, messageId: string, lastAttempt: boolean): Promise<string> {
    return withTenant(this.db, orgId, async (tx) => {
      const m = await tx
        .selectFrom("messages")
        .innerJoin("message_payloads", "message_payloads.message_id", "messages.id")
        .select([
          "messages.id",
          "messages.status",
          "messages.category",
          "messages.contact_id",
          "messages.created_at",
          "messages.to_address",
          "message_payloads.from_header",
          "message_payloads.reply_to",
          "message_payloads.subject",
          "message_payloads.html",
          "message_payloads.text",
          "message_payloads.headers",
        ])
        .where("messages.id", "=", messageId)
        .forUpdate()
        .executeTakeFirst();
      if (!m || m.status !== "queued") return "skipped";

      if (await this.ports.isSuppressed(tx, orgId, m.to_address))
        return this.finish(tx, orgId, m.id, "rejected", "suppressed");
      if (this.policy.mode === "allowlist" && !isAllowListed(m.to_address, this.policy.allowlist))
        return this.finish(tx, orgId, m.id, "rejected", "not_on_allowlist");
      // Marketing only: the automatic pause, the frequency cap and quiet hours (MSG-05, MSG-06).
      if (m.category === "marketing") {
        const e = await this.policies.eligibility(tx, orgId, m);
        if (!e.ok && "reject" in e) return this.finish(tx, orgId, m.id, "rejected", e.reject);
        if (!e.ok) {
          await this.event(tx, orgId, m.id, "deferred", {
            reason: "quiet_hours",
            until: e.deferUntil.toISOString(),
          });
          await enqueueJob(
            tx,
            MESSAGE_SEND_TASK,
            { organization_id: orgId, message_id: m.id },
            { jobKey: `message:${m.id}:${e.deferUntil.getTime()}`, runAt: e.deferUntil, maxAttempts: 8 },
          );
          return `deferred until ${e.deferUntil.toISOString()} (quiet hours)`;
        }
      }

      const result = await this.provider.send(tx, {
        organizationId: orgId,
        messageId: m.id,
        from: m.from_header,
        to: m.to_address,
        replyTo: m.reply_to,
        subject: m.subject,
        html: m.html,
        text: m.text,
        headers: m.headers,
      });
      if (result.status === "accepted") {
        await tx
          .updateTable("messages")
          .set({ provider: this.provider.name, provider_message_id: result.providerMessageId })
          .where("id", "=", m.id)
          .execute();
        await this.policies.count(tx, orgId, "accepted");
        return this.finish(tx, orgId, m.id, "accepted", null);
      }
      if (result.status === "rejected") return this.finish(tx, orgId, m.id, "rejected", result.reason);
      if (lastAttempt) return this.finish(tx, orgId, m.id, "failed", result.reason);
      throw new Error(`Provider asked to retry: ${result.reason}`);
    });
  }

  /** Message log, newest first. */
  async listMessages(
    ctx: TenantContext,
    q: { source_type?: "test" | "campaign" | "journey"; source_id?: string; cursor?: string; limit: number },
  ) {
    requirePermission(ctx, "channels.manage");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let query = tx.selectFrom("messages").select(MESSAGE_COLUMNS);
      if (q.source_type) query = query.where("source_type", "=", q.source_type);
      if (q.source_id) query = query.where("source_id", "=", q.source_id);
      const cursor = decodeCursor(q.cursor);
      if (cursor)
        query = query.where((eb) =>
          eb.or([
            eb("created_at", "<", new Date(cursor.t)),
            eb.and([eb("created_at", "=", new Date(cursor.t)), eb("id", "<", cursor.id)]),
          ]),
        );
      const rows = await query
        .orderBy("created_at", "desc")
        .orderBy("id", "desc")
        .limit(q.limit + 1)
        .execute();
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      return {
        data: page,
        next_cursor:
          rows.length > q.limit && last
            ? encodeCursor({ t: last.created_at.toISOString(), id: last.id })
            : null,
      };
    });
  }

  async getMessage(ctx: TenantContext, id: string) {
    requirePermission(ctx, "channels.manage");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const m = await tx
        .selectFrom("messages")
        .select(MESSAGE_COLUMNS)
        .where("id", "=", id)
        .executeTakeFirst();
      if (!m) throw notFound("Message");
      const events = await tx
        .selectFrom("message_events")
        .select(["type", "data", "occurred_at"])
        .where("message_id", "=", id)
        .orderBy("occurred_at")
        .execute();
      return { ...m, events };
    });
  }

  /** The capture provider's inbox: emails of the last 7 days, newest first. */
  async listCaptured(ctx: TenantContext, q: { cursor?: string; limit: number }) {
    requirePermission(ctx, "content.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let query = tx
        .selectFrom("captured_emails")
        .select(["id", "message_id", "from_header", "to_address", "subject", "captured_at"]);
      const cursor = decodeCursor(q.cursor);
      if (cursor)
        query = query.where((eb) =>
          eb.or([
            eb("captured_at", "<", new Date(cursor.t)),
            eb.and([eb("captured_at", "=", new Date(cursor.t)), eb("id", "<", cursor.id)]),
          ]),
        );
      const rows = await query
        .orderBy("captured_at", "desc")
        .orderBy("id", "desc")
        .limit(q.limit + 1)
        .execute();
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      return {
        data: page,
        next_cursor:
          rows.length > q.limit && last
            ? encodeCursor({ t: last.captured_at.toISOString(), id: last.id })
            : null,
      };
    });
  }

  async getCaptured(ctx: TenantContext, id: string) {
    requirePermission(ctx, "content.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const e = await tx.selectFrom("captured_emails").selectAll().where("id", "=", id).executeTakeFirst();
      if (!e) throw notFound("Captured email");
      const { organization_id: _org, ...rest } = e;
      return rest;
    });
  }

  /** Hourly: captured emails and stale payloads older than 7 days. */
  async maintain() {
    const { rows } = await sql<{
      captured: number;
      payloads: number;
    }>`SELECT * FROM app_messaging_cleanup()`.execute(this.db);
    return rows[0] ?? { captured: 0, payloads: 0 };
  }

  private async finish(
    tx: Tx,
    orgId: string,
    id: string,
    status: "accepted" | "rejected" | "failed",
    reason: string | null,
  ): Promise<string> {
    await tx
      .updateTable("messages")
      .set({ status, status_reason: reason, status_at: this.clock.now() })
      .where("id", "=", id)
      .execute();
    await this.event(tx, orgId, id, status, reason ? { reason } : {});
    await scheduleRollup(tx, id);
    // The content is not kept once the message has left (or will never leave).
    await tx.deleteFrom("message_payloads").where("message_id", "=", id).execute();
    return reason ? `${status} (${reason})` : status;
  }

  private async event(
    tx: Tx,
    orgId: string,
    messageId: string,
    type: "queued" | "accepted" | "rejected" | "failed" | "deferred",
    data: Record<string, unknown> = {},
  ) {
    await tx
      .insertInto("message_events")
      .values({
        id: newId(),
        organization_id: orgId,
        message_id: messageId,
        type,
        data: JSON.stringify(data),
        occurred_at: this.clock.now(),
      })
      .execute();
  }
}
