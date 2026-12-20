import { sql } from "kysely";
import type { ContactInput, ContactService } from "../../audience/index.js";
import type { Clock } from "../../../shared/clock.js";
import { requirePermission, type TenantContext } from "../../../shared/context.js";
import { withTenant, withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, notFound, validation, type ErrorDetail } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueEvents } from "../../../shared/outbox.js";
import { decodeCursor, encodeCursor } from "../../../shared/pagination.js";
import { LIMITS, checkEventName, checkOccurredAt, checkProperties, timelineEntry } from "../domain/events.js";

/** Projects other modules' domain events onto contact timelines (apps/worker, every minute). */
export const TIMELINE_PROJECT_TASK = "tracking:project_timeline";
/** Hourly: creates the coming months' event partitions and drops months past retention. */
export const TRACKING_MAINTENANCE_TASK = "tracking:maintenance";

const CONSUMER = "timeline";
const PROJECT_LOOKBACK_DAYS = 7;
const RETENTION_MONTHS = 13;

export interface ContactRef {
  contact_id?: string;
  email?: string;
  phone?: string;
  external_id?: string;
}

export interface TrackInput {
  event: string;
  contact?: ContactRef;
  anonymous_id?: string;
  properties?: Record<string, unknown>;
  occurred_at?: Date;
  /** Client key that makes a retried event count once. */
  event_id?: string;
}

export interface IdentifyInput {
  anonymous_id?: string;
  contact: Omit<ContactRef, "contact_id">;
  /** Profile fields to set on the contact (as POST /contacts/upsert). */
  traits?: Omit<ContactInput, "email" | "phone" | "external_id">;
}

/**
 * Tracking (tracking module): the track and identify API, anonymous visitors, the contact timeline,
 * and the projection of other modules' domain events onto it. Contacts are found and created through
 * the audience module's ContactService, never by writing its tables.
 */
export class TrackingService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly contacts: ContactService,
  ) {}

  // ------------------------------------------------------------------ tracking API

  /** Records up to 100 events in one transaction; all or none. Retries with the same event_id count once. */
  async track(ctx: TenantContext, events: TrackInput[]) {
    requirePermission(ctx, "events.track");
    const now = this.clock.now();
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const errors: ErrorDetail[] = [];
      const rows: {
        id: string;
        organization_id: string;
        contact_id: string | null;
        anonymous_id: string | null;
        type: string;
        source: "api";
        properties: string;
        dedupe_key: string | null;
        occurred_at: Date;
      }[] = [];
      for (const [i, e] of events.entries()) {
        const path = `events.${i}`;
        checkEventName(e.event, `${path}.event`, errors);
        checkProperties(e.properties ?? {}, `${path}.properties`, errors);
        const at = e.occurred_at ?? now;
        checkOccurredAt(at, now, `${path}.occurred_at`, errors);
        if (!e.contact && !e.anonymous_id) {
          errors.push({
            field: `${path}.contact`,
            code: "required",
            message: "Give a contact or an anonymous_id",
          });
          continue;
        }
        let contactId: string | null = null;
        if (e.contact) {
          contactId = await this.resolve(tx, e.contact, `${path}.contact`, errors);
          if (!contactId) continue;
        }
        if (e.anonymous_id) {
          const linked = await this.seen(tx, ctx.orgId, e.anonymous_id, at);
          contactId ??= linked;
        }
        rows.push({
          id: newId(),
          organization_id: ctx.orgId,
          contact_id: contactId,
          anonymous_id: e.anonymous_id ?? null,
          type: e.event,
          source: "api",
          properties: JSON.stringify(e.properties ?? {}),
          dedupe_key: e.event_id ?? null,
          occurred_at: at,
        });
      }
      if (errors.length) throw validation("Check the events", errors);
      await this.registerNames(
        tx,
        ctx.orgId,
        rows.map((r) => r.type),
        "api",
      );
      let recorded = 0;
      const tracked: {
        subjectId: string;
        data: { contact_id: string; event: string; contact_event_id: string };
      }[] = [];
      for (const r of rows) {
        const res = await sql<{ id: string }>`
          INSERT INTO contact_events (id, organization_id, contact_id, anonymous_id, type, source, properties, dedupe_key, occurred_at)
          VALUES (${r.id}, ${r.organization_id}, ${r.contact_id}, ${r.anonymous_id}, ${r.type}, ${r.source},
            ${r.properties}::jsonb, ${r.dedupe_key}, ${r.occurred_at})
          ON CONFLICT (organization_id, dedupe_key, occurred_at) WHERE dedupe_key IS NOT NULL DO NOTHING
          RETURNING id`.execute(tx);
        recorded += res.rows.length;
        // Journeys start and resume on events of known contacts (custom-event triggers and waits).
        if (res.rows.length && r.contact_id)
          tracked.push({
            subjectId: r.contact_id,
            data: { contact_id: r.contact_id, event: r.type, contact_event_id: r.id },
          });
      }
      if (tracked.length) await enqueueEvents(tx, ctx, "contact.event_tracked", "contact", tracked);
      const activity = new Map<string, Date>();
      for (const r of rows)
        if (r.contact_id && (!activity.has(r.contact_id) || activity.get(r.contact_id)! < r.occurred_at))
          activity.set(r.contact_id, r.occurred_at);
      await this.contacts.touchActivity(tx, activity);
      return { accepted: rows.length, recorded, duplicates: rows.length - recorded };
    });
  }

  /**
   * Says who a visitor is: finds or creates the contact by email, phone or external id (updating
   * the traits given), links the anonymous id to it and attributes its earlier events to the contact.
   */
  async identify(ctx: TenantContext, input: IdentifyInput) {
    requirePermission(ctx, "events.track");
    requirePermission(ctx, "contacts.write");
    const now = this.clock.now();
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { id, created } = await this.contacts.upsertInTx(
        tx,
        ctx,
        { ...input.traits, ...input.contact },
        { source: "api" },
      );
      let linked = 0;
      if (input.anonymous_id) {
        await tx
          .insertInto("anonymous_profiles")
          .values({
            organization_id: ctx.orgId,
            anonymous_id: input.anonymous_id,
            contact_id: id,
            linked_at: now,
            last_seen_at: now,
          })
          .onConflict((oc) =>
            oc
              .columns(["organization_id", "anonymous_id"])
              .doUpdateSet({ contact_id: id, linked_at: now, last_seen_at: now }),
          )
          .execute();
        const res = await tx
          .updateTable("contact_events")
          .set({ contact_id: id })
          .where("anonymous_id", "=", input.anonymous_id)
          .where("contact_id", "is", null)
          .executeTakeFirst();
        linked = Number(res.numUpdatedRows);
      }
      return { contact_id: id, created, events_linked: linked };
    });
  }

  // ------------------------------------------------------------------ timeline

  /** A contact's activity, newest first, optionally of some types only. */
  async timeline(
    ctx: TenantContext,
    contactId: string,
    q: { limit: number; cursor?: string; types?: string[]; source?: "api" | "outbox" | "browser" },
  ) {
    requirePermission(ctx, "contacts.read");
    const cursor = decodeCursor(q.cursor);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      if (!(await this.contacts.exists(tx, contactId))) throw notFound("Contact");
      let query = tx
        .selectFrom("contact_events")
        .select(["id", "type", "source", "source_module", "properties", "anonymous_id", "occurred_at"])
        .where("contact_id", "=", contactId);
      if (q.types?.length) query = query.where("type", "in", q.types);
      if (q.source) query = query.where("source", "=", q.source);
      if (cursor)
        query = query.where((eb) =>
          eb.or([
            eb("occurred_at", "<", new Date(cursor.t)),
            eb.and([eb("occurred_at", "=", new Date(cursor.t)), eb("id", "<", cursor.id)]),
          ]),
        );
      const rows = await query
        .orderBy("occurred_at", "desc")
        .orderBy("id", "desc")
        .limit(q.limit + 1)
        .execute();
      const items = rows.slice(0, q.limit);
      const last = items[items.length - 1];
      return {
        items,
        next_cursor:
          rows.length > q.limit && last
            ? encodeCursor({ t: last.occurred_at.toISOString(), id: last.id })
            : null,
      };
    });
  }

  /** Event names the organization has recorded, most recent first. */
  async eventNames(ctx: TenantContext) {
    requirePermission(ctx, "contacts.read");
    return withTenant(this.db, ctx.orgId, (tx) =>
      tx
        .selectFrom("event_definitions")
        .select(["name", "source", "event_count", "first_seen_at", "last_seen_at"])
        .orderBy("last_seen_at", "desc")
        .execute(),
    ).then((rows) => rows.map((r) => ({ ...r, event_count: Number(r.event_count) })));
  }

  // ------------------------------------------------------------------ worker

  /**
   * Copies other modules' domain events about one contact (created, consent changed, segment
   * entered, …) onto the timeline. At-least-once and idempotent: the outbox event id is the dedupe key,
   * and each event is marked as consumed in the same transaction.
   */
  async projectTimeline(limit = 2000): Promise<number> {
    const since = new Date(this.clock.now().getTime() - PROJECT_LOOKBACK_DAYS * 86_400_000);
    const pending = await withoutTenant(
      this.db,
      async (tx) =>
        (
          await sql<{
            id: string;
            organization_id: string;
            event_type: string;
            subject_type: string;
            subject_id: string;
            actor_type: string;
            payload: Record<string, unknown>;
            occurred_at: Date;
          }>`SELECT * FROM app_outbox_pending(${CONSUMER}, ${since}, ${limit})`.execute(tx)
        ).rows,
    );
    const byOrg = new Map<string, typeof pending>();
    for (const e of pending) byOrg.set(e.organization_id, [...(byOrg.get(e.organization_id) ?? []), e]);
    let projected = 0;
    for (const [orgId, events] of byOrg)
      await withTenant(this.db, orgId, async (tx) => {
        const names: string[] = [];
        for (const e of events) {
          const entry = timelineEntry(e);
          if (!entry) continue;
          // The contact may have been erased since; then nothing is recorded.
          const res = await sql`
            INSERT INTO contact_events (id, organization_id, contact_id, type, source, source_module, properties, dedupe_key, occurred_at)
            SELECT ${newId()}, ${orgId}, ${entry.contactId}, ${e.event_type}, 'outbox', ${e.event_type.split(".")[0]},
              ${JSON.stringify({ ...entry.properties, actor_type: e.actor_type })}::jsonb, ${e.id}, ${e.occurred_at}
            WHERE EXISTS (SELECT 1 FROM contacts WHERE id = ${entry.contactId})
              AND ${e.occurred_at}::timestamptz >= ${since}::timestamptz
            ON CONFLICT (organization_id, dedupe_key, occurred_at) WHERE dedupe_key IS NOT NULL DO NOTHING`.execute(
            tx,
          );
          if (Number(res.numAffectedRows ?? 0)) {
            projected++;
            names.push(e.event_type);
          }
        }
        await this.registerNames(tx, orgId, names, "outbox");
        await tx
          .insertInto("outbox_consumptions")
          .values(events.map((e) => ({ organization_id: orgId, event_id: e.id, consumer: CONSUMER })))
          .onConflict((oc) => oc.doNothing())
          .execute();
      });
    return projected;
  }

  /** Partitions for the coming months, and retention of old months. */
  async maintain(): Promise<{ created: number; dropped: number }> {
    return withoutTenant(this.db, async (tx) => {
      const created = await sql<{ n: number }>`SELECT app_ensure_contact_event_partitions(1, 3) AS n`.execute(
        tx,
      );
      const dropped = await sql<{
        n: number;
      }>`SELECT app_drop_old_contact_event_partitions(${RETENTION_MONTHS}) AS n`.execute(tx);
      return { created: created.rows[0]!.n, dropped: dropped.rows[0]!.n };
    });
  }

  // ------------------------------------------------------------------ ActivityPort (audience)

  async mergeInto(tx: Tx, fromIds: string[], toId: string) {
    if (!fromIds.length) return;
    await tx
      .updateTable("contact_events")
      .set({ contact_id: toId })
      .where("contact_id", "in", fromIds)
      .execute();
    await tx
      .updateTable("anonymous_profiles")
      .set({ contact_id: toId })
      .where("contact_id", "in", fromIds)
      .execute();
  }

  async dataSubjectRecords(tx: Tx, contactId: string) {
    const activity = await tx
      .selectFrom("contact_events")
      .select(["type", "source", "properties", "anonymous_id", "occurred_at"])
      .where("contact_id", "=", contactId)
      .orderBy("occurred_at", "desc")
      .limit(10_000)
      .execute();
    const anonymous_ids = await tx
      .selectFrom("anonymous_profiles")
      .select(["anonymous_id", "first_seen_at", "last_seen_at", "linked_at"])
      .where("contact_id", "=", contactId)
      .execute();
    return { activity, anonymous_ids };
  }

  // ------------------------------------------------------------------ internals

  private async resolve(
    tx: Tx,
    ref: ContactRef,
    path: string,
    errors: ErrorDetail[],
  ): Promise<string | null> {
    if (ref.contact_id) {
      if (await this.contacts.exists(tx, ref.contact_id)) return ref.contact_id;
      errors.push({ field: `${path}.contact_id`, code: "not_found", message: "No contact with this id" });
      return null;
    }
    if (!ref.email && !ref.phone && !ref.external_id) {
      errors.push({ field: path, code: "required", message: "Give contact_id, email, phone or external_id" });
      return null;
    }
    try {
      const id = await this.contacts.match(tx, ref);
      if (id) return id;
      errors.push({
        field: path,
        code: "not_found",
        message: "No contact has this identifier. Create it first, or call identify.",
      });
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      errors.push(
        ...(err.details.length
          ? err.details.map((d) => ({ ...d, field: `${path}.${d.field}` }))
          : [{ field: path, code: "invalid", message: err.message }]),
      );
    }
    return null;
  }

  /** Records that an anonymous visitor was seen; returns the contact it is linked to, if any. */
  private async seen(tx: Tx, orgId: string, anonymousId: string, at: Date): Promise<string | null> {
    const row = await tx
      .insertInto("anonymous_profiles")
      .values({ organization_id: orgId, anonymous_id: anonymousId, first_seen_at: at, last_seen_at: at })
      .onConflict((oc) =>
        oc.columns(["organization_id", "anonymous_id"]).doUpdateSet({
          last_seen_at: sql`greatest(anonymous_profiles.last_seen_at, excluded.last_seen_at)`,
          first_seen_at: sql`least(anonymous_profiles.first_seen_at, excluded.first_seen_at)`,
        }),
      )
      .returning("contact_id")
      .executeTakeFirstOrThrow();
    return row.contact_id;
  }

  private async registerNames(tx: Tx, orgId: string, names: string[], source: "api" | "outbox") {
    const counts = new Map<string, number>();
    for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
    if (!counts.size) return;
    if (source === "api") {
      const known = await tx.selectFrom("event_definitions").select("name").execute();
      const knownSet = new Set(known.map((k) => k.name));
      const fresh = [...counts.keys()].filter((n) => !knownSet.has(n));
      if (fresh.length && knownSet.size + fresh.length > LIMITS.eventNames)
        throw new AppError(
          "limit_exceeded",
          `An organization can track at most ${LIMITS.eventNames} event names`,
        );
    }
    const now = this.clock.now();
    for (const [name, n] of counts)
      await tx
        .insertInto("event_definitions")
        .values({
          organization_id: orgId,
          name,
          source,
          event_count: String(n),
          first_seen_at: now,
          last_seen_at: now,
        })
        .onConflict((oc) =>
          oc.columns(["organization_id", "name"]).doUpdateSet({
            event_count: sql`event_definitions.event_count + ${n}`,
            last_seen_at: now,
          }),
        )
        .execute();
  }
}
