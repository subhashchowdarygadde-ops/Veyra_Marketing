import { sql } from "kysely";
import { EVENT_SOURCE, type EventEnvelope } from "@veyra-marketing/contracts";
import { audit } from "../../../shared/audit.js";
import type { Clock } from "../../../shared/clock.js";
import {
  requireAllBrands,
  requirePermission,
  systemContext,
  type TenantContext,
} from "../../../shared/context.js";
import type { SecretBox } from "../../../shared/crypto.js";
import { withTenant, withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, conflict, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueJob } from "../../../shared/jobs.js";
import { decodeCursor, encodeCursor } from "../../../shared/pagination.js";
import {
  EVENT_TYPES,
  LIMITS,
  RETRY_WINDOW_MS,
  checkUrl,
  newSecret,
  nextAttempt,
  signature,
  wants,
} from "../domain/webhooks.js";
import type { WebhookSender } from "../infrastructure/webhook-sender.js";

export const WEBHOOK_FANOUT_TASK = "integrations:fan_out";
export const WEBHOOK_DELIVER_TASK = "integrations:deliver";
export const WEBHOOKS_MAINTENANCE_TASK = "integrations:maintenance";

const CONSUMER = "webhooks";
/** Events older than this when the fan-out first sees them are not delivered. */
const FANOUT_LOOKBACK_MS = 24 * 3_600_000;

export interface EndpointInput {
  url: string;
  description?: string | null;
  event_types: string[];
}

const ENDPOINT_COLUMNS = [
  "id",
  "url",
  "description",
  "event_types",
  "secret_hint",
  "status",
  "consecutive_failures",
  "last_success_at",
  "last_failure_at",
  "created_at",
  "updated_at",
  "version",
] as const;

const DELIVERY_COLUMNS = [
  "id",
  "endpoint_id",
  "event_id",
  "event_type",
  "status",
  "attempts",
  "next_attempt_at",
  "last_status",
  "last_error",
  "last_response",
  "last_duration_ms",
  "delivered_at",
  "created_at",
] as const;

/**
 * Outbound webhooks (INT-03): endpoints with their own signing secret, the fan-out of outbox events
 * to the endpoints that subscribed to them, signed delivery with retries for 72 hours, the delivery
 * log, replay and test deliveries. Webhooks carry every brand's events, so managing them needs
 * `developers.manage` and access to all brands.
 */
export class WebhookService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly box: SecretBox,
    private readonly send: WebhookSender,
    private readonly opts: { allowHttp: boolean },
  ) {}

  // ------------------------------------------------------------------ endpoints

  async list(ctx: TenantContext) {
    this.authorize(ctx);
    return withTenant(this.db, ctx.orgId, (tx) =>
      tx.selectFrom("webhook_endpoints").select(ENDPOINT_COLUMNS).orderBy("created_at").execute(),
    );
  }

  async get(ctx: TenantContext, id: string) {
    this.authorize(ctx);
    return withTenant(this.db, ctx.orgId, (tx) => this.find(tx, id));
  }

  /** A new endpoint. The signing secret is returned this once. */
  async create(ctx: TenantContext, input: EndpointInput) {
    this.authorize(ctx);
    const clean = this.check(input);
    const secret = newSecret();
    const id = newId();
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const { n } = await tx
        .selectFrom("webhook_endpoints")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .executeTakeFirstOrThrow();
      if (Number(n) >= LIMITS.endpoints)
        throw new AppError(
          "limit_exceeded",
          `An organization can have ${LIMITS.endpoints} webhook endpoints`,
        );
      await tx
        .insertInto("webhook_endpoints")
        .values({
          id,
          organization_id: ctx.orgId,
          ...clean,
          secret_sealed: this.box.seal(secret),
          secret_hint: secret.slice(-4),
          created_by: ctx.userId,
        })
        .execute();
      await audit(tx, ctx, {
        action: "webhook_endpoint.created",
        subjectType: "webhook_endpoint",
        subjectId: id,
        changes: { url: clean.url, event_types: clean.event_types },
      });
    });
    return { ...(await this.get(ctx, id)), secret };
  }

  async update(
    ctx: TenantContext,
    id: string,
    input: Partial<EndpointInput> & { status?: "active" | "disabled"; version?: number },
  ) {
    this.authorize(ctx);
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const e = await this.find(tx, id, true);
      if (input.version !== undefined && input.version !== e.version)
        throw conflict("Someone else changed this endpoint. Reload to see their changes.");
      const clean = this.check({
        url: input.url ?? e.url,
        description: input.description === undefined ? e.description : input.description,
        event_types: input.event_types ?? e.event_types,
      });
      await tx
        .updateTable("webhook_endpoints")
        .set({
          ...clean,
          ...(input.status ? { status: input.status } : {}),
          ...(input.status === "active" ? { consecutive_failures: 0 } : {}),
          version: e.version + 1,
        })
        .where("id", "=", id)
        .execute();
      await audit(tx, ctx, {
        action: "webhook_endpoint.updated",
        subjectType: "webhook_endpoint",
        subjectId: id,
        changes: { ...clean, ...(input.status ? { status: input.status } : {}) },
      });
    });
    return this.get(ctx, id);
  }

  async remove(ctx: TenantContext, id: string) {
    this.authorize(ctx);
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const e = await this.find(tx, id, true);
      await tx.deleteFrom("webhook_endpoints").where("id", "=", id).execute();
      await audit(tx, ctx, {
        action: "webhook_endpoint.deleted",
        subjectType: "webhook_endpoint",
        subjectId: id,
        changes: { url: e.url },
      });
    });
  }

  /** A new signing secret, returned this once; the old one stops working at once. */
  async rotateSecret(ctx: TenantContext, id: string) {
    this.authorize(ctx);
    const secret = newSecret();
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const e = await this.find(tx, id, true);
      await tx
        .updateTable("webhook_endpoints")
        .set({ secret_sealed: this.box.seal(secret), secret_hint: secret.slice(-4), version: e.version + 1 })
        .where("id", "=", id)
        .execute();
      await audit(tx, ctx, {
        action: "webhook_endpoint.secret_rotated",
        subjectType: "webhook_endpoint",
        subjectId: id,
      });
    });
    return { ...(await this.get(ctx, id)), secret };
  }

  /** Sends a `webhook.test` event to the endpoint now (it appears in the delivery log). */
  async test(ctx: TenantContext, id: string) {
    this.authorize(ctx);
    const deliveryId = newId();
    await withTenant(this.db, ctx.orgId, async (tx) => {
      await this.find(tx, id);
      const now = this.clock.now();
      const body: EventEnvelope<{ message: string }> = {
        event_id: deliveryId,
        event_type: "webhook.test",
        event_version: 1,
        source: EVENT_SOURCE,
        org_id: ctx.orgId,
        occurred_at: now.toISOString(),
        actor: { type: ctx.actor.type, id: ctx.actor.id },
        subject: { type: "webhook_endpoint", id },
        correlation_id: ctx.requestId,
        data: { message: "A test from VEYRA Marketing. Your endpoint received it." },
      };
      await tx
        .insertInto("webhook_deliveries")
        .values({
          id: deliveryId,
          organization_id: ctx.orgId,
          endpoint_id: id,
          event_id: null,
          event_type: "webhook.test",
          test_body: JSON.stringify(body),
        })
        .execute();
    });
    await this.deliver(ctx.orgId, deliveryId);
    return this.getDelivery(ctx, deliveryId);
  }

  // ------------------------------------------------------------------ delivery log

  async deliveries(
    ctx: TenantContext,
    endpointId: string,
    q: { status?: "pending" | "retrying" | "succeeded" | "failed"; cursor?: string; limit: number },
  ) {
    this.authorize(ctx);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await this.find(tx, endpointId);
      let query = tx
        .selectFrom("webhook_deliveries")
        .select(DELIVERY_COLUMNS)
        .where("endpoint_id", "=", endpointId);
      if (q.status) query = query.where("status", "=", q.status);
      const c = decodeCursor(q.cursor);
      if (c)
        query = query.where((eb) =>
          eb.or([
            eb("created_at", "<", new Date(c.t)),
            eb.and([eb("created_at", "=", new Date(c.t)), eb("id", "<", c.id)]),
          ]),
        );
      const rows = await query
        .orderBy("created_at", "desc")
        .orderBy("id", "desc")
        .limit(q.limit + 1)
        .execute();
      const more = rows.length > q.limit;
      const data = rows.slice(0, q.limit);
      const last = data[data.length - 1];
      return {
        data,
        next_cursor: more && last ? encodeCursor({ t: last.created_at.toISOString(), id: last.id }) : null,
      };
    });
  }

  async getDelivery(ctx: TenantContext, id: string) {
    this.authorize(ctx);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const d = await tx
        .selectFrom("webhook_deliveries")
        .select(DELIVERY_COLUMNS)
        .where("id", "=", id)
        .executeTakeFirst();
      if (!d) throw notFound("Delivery");
      return { ...d, body: JSON.parse(await this.body(tx, id)) as unknown };
    });
  }

  /** Sends a delivery again now (any status), with a fresh 72-hour retry window. */
  async replay(ctx: TenantContext, id: string) {
    this.authorize(ctx);
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const d = await tx
        .selectFrom("webhook_deliveries")
        .select(["id", "endpoint_id"])
        .where("id", "=", id)
        .forUpdate()
        .executeTakeFirst();
      if (!d) throw notFound("Delivery");
      await tx
        .updateTable("webhook_deliveries")
        .set({ status: "pending", attempts: 0, next_attempt_at: null, created_at: this.clock.now() })
        .where("id", "=", id)
        .execute();
      await audit(tx, ctx, {
        action: "webhook_delivery.replayed",
        subjectType: "webhook_endpoint",
        subjectId: d.endpoint_id,
        changes: { delivery_id: id },
      });
    });
    await this.deliver(ctx.orgId, id);
    return this.getDelivery(ctx, id);
  }

  // ------------------------------------------------------------------ worker

  /**
   * Every minute: outbox events the webhooks consumer has not seen become deliveries for the active
   * endpoints that want them (only events after the endpoint was created), each with its own job.
   * Every event is marked as consumed in the same transaction, so a retry never duplicates one.
   */
  async fanOut(limit = 2000): Promise<number> {
    const since = new Date(this.clock.now().getTime() - FANOUT_LOOKBACK_MS);
    const pending = await withoutTenant(
      this.db,
      async (tx) =>
        (
          await sql<{
            id: string;
            organization_id: string;
            event_type: string;
            occurred_at: Date;
          }>`SELECT id, organization_id, event_type, occurred_at FROM app_outbox_pending(${CONSUMER}, ${since}, ${limit})`.execute(
            tx,
          )
        ).rows,
    );
    const byOrg = new Map<string, typeof pending>();
    for (const e of pending) byOrg.set(e.organization_id, [...(byOrg.get(e.organization_id) ?? []), e]);
    let created = 0;
    for (const [orgId, events] of byOrg)
      await withTenant(this.db, orgId, async (tx) => {
        const endpoints = await tx
          .selectFrom("webhook_endpoints")
          .select(["id", "event_types", "created_at"])
          .where("status", "=", "active")
          .execute();
        for (const e of events)
          for (const ep of endpoints) {
            if (!wants(ep.event_types, e.event_type) || e.occurred_at < ep.created_at) continue;
            const id = newId();
            const inserted = await tx
              .insertInto("webhook_deliveries")
              .values({
                id,
                organization_id: orgId,
                endpoint_id: ep.id,
                event_id: e.id,
                event_type: e.event_type,
              })
              .onConflict((oc) =>
                oc.columns(["endpoint_id", "event_id"]).where("event_id", "is not", null).doNothing(),
              )
              .returning("id")
              .executeTakeFirst();
            if (!inserted) continue;
            await this.schedule(tx, orgId, id);
            created++;
          }
        await tx
          .insertInto("outbox_consumptions")
          .values(events.map((e) => ({ organization_id: orgId, event_id: e.id, consumer: CONSUMER })))
          .onConflict((oc) => oc.doNothing())
          .execute();
      });
    return created;
  }

  /**
   * One attempt at a delivery (worker job, and test and replay). A 2xx answer succeeds; anything
   * else is retried with back-off (1, 5, 15 minutes, 1, 3, 6, then every 12 hours) until 72 hours
   * after the event, then the delivery has failed.
   */
  async deliver(orgId: string, id: string): Promise<string> {
    const prepared = await withTenant(this.db, orgId, async (tx) => {
      const d = await tx
        .selectFrom("webhook_deliveries")
        .innerJoin("webhook_endpoints", "webhook_endpoints.id", "webhook_deliveries.endpoint_id")
        .select([
          "webhook_deliveries.id",
          "webhook_deliveries.status",
          "webhook_deliveries.attempts",
          "webhook_deliveries.created_at",
          "webhook_deliveries.event_id",
          "webhook_endpoints.id as endpoint_id",
          "webhook_endpoints.url",
          "webhook_endpoints.status as endpoint_status",
          "webhook_endpoints.secret_sealed",
        ])
        .where("webhook_deliveries.id", "=", id)
        .executeTakeFirst();
      if (!d) return null;
      if (d.status === "succeeded" || d.status === "failed") return null;
      if (d.endpoint_status !== "active") return { skip: "endpoint disabled" } as const;
      return { d, body: await this.body(tx, id) };
    });
    if (!prepared) return "skipped";
    if ("skip" in prepared) return `skipped (${prepared.skip})`;
    const { d, body } = prepared;

    const now = this.clock.now();
    const timestamp = Math.floor(now.getTime() / 1000);
    const secret = this.box.open(d.secret_sealed);
    const eventType = (JSON.parse(body) as { event_type: string }).event_type;
    const res = await this.send(d.url, body, {
      "content-type": "application/json",
      "user-agent": "VEYRA-Marketing-Webhooks/1.0",
      "veyra-webhook-id": d.id,
      "veyra-event-id": d.event_id ?? d.id,
      "veyra-event-type": eventType,
      "veyra-timestamp": String(timestamp),
      "veyra-signature": signature(secret, timestamp, body),
    });
    const ok = res.status !== null && res.status >= 200 && res.status < 300;
    const attempts = d.attempts + 1;
    const after = this.clock.now();
    const retryAt = ok ? null : nextAttempt(d.created_at, attempts, after);
    const status = ok ? "succeeded" : retryAt ? "retrying" : "failed";
    await withTenant(this.db, orgId, async (tx) => {
      await tx
        .updateTable("webhook_deliveries")
        .set({
          status,
          attempts,
          next_attempt_at: retryAt,
          last_status: res.status,
          last_error: res.error ?? (ok ? null : `Answered ${res.status}`),
          last_response: res.body || null,
          last_duration_ms: res.durationMs,
          ...(ok ? { delivered_at: after } : {}),
        })
        .where("id", "=", d.id)
        .execute();
      if (ok)
        await tx
          .updateTable("webhook_endpoints")
          .set({ consecutive_failures: 0, last_success_at: after })
          .where("id", "=", d.endpoint_id)
          .execute();
      else if (status === "failed") {
        // A delivery fails for good only after 72 hours of retries. If nothing reached the endpoint in
        // that time either, it is switched off (with an audit entry) until someone enables it again.
        const since = new Date(after.getTime() - RETRY_WINDOW_MS);
        const ep = await tx
          .updateTable("webhook_endpoints")
          .set((eb) => ({
            consecutive_failures: eb("consecutive_failures", "+", 1),
            last_failure_at: after,
            status: sql<"active" | "disabled">`CASE WHEN last_success_at IS NULL OR last_success_at < ${since}
              THEN 'disabled' ELSE status END`,
          }))
          .where("id", "=", d.endpoint_id)
          .returning(["status"])
          .executeTakeFirst();
        if (ep?.status === "disabled")
          await audit(tx, systemContext(orgId, `webhook-delivery:${d.id}`), {
            action: "webhook_endpoint.auto_disabled",
            subjectType: "webhook_endpoint",
            subjectId: d.endpoint_id,
            changes: { reason: "no successful delivery for 72 hours" },
          });
      } else
        await tx
          .updateTable("webhook_endpoints")
          .set({ last_failure_at: after })
          .where("id", "=", d.endpoint_id)
          .execute();
      if (retryAt) await this.schedule(tx, orgId, d.id, retryAt);
    });
    return ok ? `succeeded (${res.status})` : `${status} (${res.error ?? res.status})`;
  }

  /** Hourly: the delivery log keeps 30 days. */
  async maintain(): Promise<number> {
    return withoutTenant(this.db, async (tx) => {
      const r = await sql<{ n: number }>`SELECT app_webhook_deliveries_cleanup() AS n`.execute(tx);
      return Number(r.rows[0]?.n ?? 0);
    });
  }

  // ------------------------------------------------------------------ helpers

  /** The JSON body of a delivery: the event in the ecosystem envelope (Event Standards v0.2). */
  private async body(tx: Tx, deliveryId: string): Promise<string> {
    const d = await tx
      .selectFrom("webhook_deliveries")
      .select(["event_id", "test_body"])
      .where("id", "=", deliveryId)
      .executeTakeFirstOrThrow();
    if (!d.event_id) return JSON.stringify(d.test_body);
    const e = await tx
      .selectFrom("outbox_events")
      .selectAll()
      .where("id", "=", d.event_id)
      .executeTakeFirstOrThrow();
    const envelope: EventEnvelope = {
      event_id: e.id,
      event_type: e.event_type,
      event_version: e.event_version,
      source: EVENT_SOURCE,
      org_id: e.organization_id,
      occurred_at: e.occurred_at.toISOString(),
      actor: { type: e.actor_type, id: e.actor_id },
      subject: { type: e.subject_type, id: e.subject_id },
      correlation_id: e.correlation_id,
      data: e.payload,
    };
    return JSON.stringify(envelope);
  }

  private async schedule(tx: Tx, orgId: string, id: string, runAt?: Date) {
    await enqueueJob(
      tx,
      WEBHOOK_DELIVER_TASK,
      { organization_id: orgId, delivery_id: id },
      { jobKey: `webhook-delivery:${id}`, maxAttempts: 3, ...(runAt ? { runAt } : {}) },
    );
  }

  private check(input: EndpointInput) {
    const errors = [];
    const url = input.url.trim();
    const bad = checkUrl(url, { allowHttp: this.opts.allowHttp });
    if (bad) errors.push({ field: "url", code: "invalid", message: bad });
    const types = [...new Set(input.event_types)];
    if (types.length === 0)
      errors.push({ field: "event_types", code: "required", message: "Choose at least one event" });
    const unknown = types.filter((t) => t !== "*" && !EVENT_TYPES.includes(t));
    if (unknown.length)
      errors.push({
        field: "event_types",
        code: "invalid",
        message: `Unknown events: ${unknown.slice(0, 5).join(", ")}`,
      });
    if (errors.length) throw validation("Check the highlighted fields", errors);
    return {
      url,
      description: input.description?.trim() || null,
      event_types: types.includes("*") ? ["*"] : types.sort(),
    };
  }

  private async find(tx: Tx, id: string, forUpdate = false) {
    let q = tx.selectFrom("webhook_endpoints").select(ENDPOINT_COLUMNS).where("id", "=", id);
    if (forUpdate) q = q.forUpdate();
    const e = await q.executeTakeFirst();
    if (!e) throw notFound("Webhook endpoint");
    return e;
  }

  private authorize(ctx: TenantContext) {
    requirePermission(ctx, "developers.manage");
    requireAllBrands(ctx);
  }
}
