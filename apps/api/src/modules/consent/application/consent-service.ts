import { sql } from "kysely";
import { audit } from "../../../shared/audit.js";
import { canAccessBrand, requirePermission, type TenantContext } from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import type { Channel, ConsentBasis, ConsentSource, ConsentStatus } from "../../../shared/db-schema.js";
import { notFound, validation } from "../../../shared/errors.js";
import { identifierHash } from "../../../shared/identifiers.js";
import type { Clock } from "../../../shared/clock.js";
import { newId } from "../../../shared/ids.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import { CHANNELS, channelState, type ChannelState } from "../domain/marketability.js";

export interface ConsentChange {
  channel: Channel;
  /** null = the channel as a whole (all marketing on it). */
  topic_id?: string | null;
  status: ConsentStatus;
  basis?: ConsentBasis | null;
  source: ConsentSource;
  source_ref?: string | null;
  /** Proof: consent wording shown, form version, note from the person who recorded it... */
  evidence?: Record<string, unknown>;
  occurred_at?: Date;
}

/** The addresses of a contact, as the consent module needs them. */
interface ContactAddresses {
  id: string;
  primary_email: string | null;
  primary_phone: string | null;
}

export type ConsentSummary = Record<Channel, ChannelState>;

const UNSUBSCRIBE_VIA: Partial<
  Record<ConsentSource, "link" | "one_click" | "preference_centre" | "api" | "manual">
> = {
  unsubscribe_link: "link",
  preference_centre: "preference_centre",
  api: "api",
  manual: "manual",
};

/**
 * Consent ledger and current subscription state (consent module). Every change appends a ledger row
 * (the proof) and updates contact_subscriptions (the state that sending reads) in one transaction.
 */
export class ConsentService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  // ------------------------------------------------------------------ public API (HTTP)

  /** Records a change made by a person in the app or an API client. */
  async record(ctx: TenantContext, contactId: string, change: ConsentChange) {
    // Anyone who may edit contacts may honour an opt-out; recording an opt-in claims that the person
    // agreed, which is a compliance statement.
    requirePermission(ctx, change.status === "opted_in" ? "compliance.manage" : "contacts.write");
    if (change.source !== "manual" && change.source !== "api")
      throw validation("Check the highlighted fields", [
        { field: "source", code: "invalid", message: "Only manual or api changes can be recorded here" },
      ]);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const contact = await this.contact(tx, contactId);
      await this.recordInTx(tx, ctx, contact, change);
      return this.stateInTx(tx, ctx, contactId);
    });
  }

  /** Current state per channel and topic, plus the ledger (newest first). */
  async history(ctx: TenantContext, contactId: string, limit = 100) {
    requirePermission(ctx, "contacts.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await this.contact(tx, contactId);
      const state = await this.stateInTx(tx, ctx, contactId);
      const records = await tx
        .selectFrom("consent_records")
        .leftJoin("subscription_topics", "subscription_topics.id", "consent_records.topic_id")
        .select([
          "consent_records.id",
          "consent_records.channel",
          "consent_records.topic_id",
          "subscription_topics.name as topic_name",
          "subscription_topics.brand_id as topic_brand_id",
          "consent_records.status",
          "consent_records.basis",
          "consent_records.source",
          "consent_records.source_ref",
          "consent_records.evidence",
          "consent_records.actor_type",
          "consent_records.actor_id",
          "consent_records.occurred_at",
        ])
        .where("consent_records.contact_id", "=", contactId)
        .orderBy("consent_records.occurred_at", "desc")
        .orderBy("consent_records.id", "desc")
        .limit(limit)
        .execute();
      return {
        ...state,
        records: records
          .filter((r) => canAccessBrand(ctx, r.topic_brand_id ?? null))
          .map(({ topic_brand_id: _b, ...r }) => r),
      };
    });
  }

  // ------------------------------------------------------------------ module API (other modules)

  /**
   * Appends to the ledger and updates the current state, in the caller's transaction. Used by the
   * audience module (imports, API upserts) and later by forms and the preference centre.
   */
  async recordInTx(tx: Tx, ctx: TenantContext, contact: ContactAddresses, change: ConsentChange) {
    const topicId = change.topic_id ?? null;
    if (change.status === "opted_in" && !change.basis)
      throw validation("Check the highlighted fields", [
        { field: "basis", code: "required", message: "Say on what basis the contact may be messaged" },
      ]);
    if (topicId) {
      const topic = await tx
        .selectFrom("subscription_topics")
        .select(["channel", "brand_id", "archived_at"])
        .where("id", "=", topicId)
        .executeTakeFirst();
      // A topic of a brand the caller cannot see is reported like one that does not exist.
      if (!topic || !canAccessBrand(ctx, topic.brand_id)) throw notFound("Subscription topic");
      if (topic.channel !== change.channel)
        throw validation("Check the highlighted fields", [
          { field: "topic_id", code: "invalid", message: `This topic is for ${topic.channel}` },
        ]);
      if (topic.archived_at && change.status === "opted_in")
        throw validation("This topic is archived", [
          { field: "topic_id", code: "archived", message: "Restore the topic first" },
        ]);
    }

    const current = await this.currentRow(tx, contact.id, change.channel, topicId);
    const basis = change.status === "opted_in" ? (change.basis ?? null) : null;
    // A repeated, identical change adds nothing to the proof.
    if (current && current.status === change.status && current.basis === basis) return { changed: false };

    const address = change.channel === "email" ? contact.primary_email : contact.primary_phone;
    const recordId = newId();
    const at = change.occurred_at ?? this.clock.now();
    await tx
      .insertInto("consent_records")
      .values({
        id: recordId,
        organization_id: ctx.orgId,
        contact_id: contact.id,
        channel: change.channel,
        topic_id: topicId,
        status: change.status,
        basis,
        source: change.source,
        source_ref: change.source_ref ?? null,
        evidence: JSON.stringify(change.evidence ?? {}),
        identifier_hash: address ? identifierHash(ctx.orgId, change.channel, address.toLowerCase()) : null,
        actor_type: ctx.actor.type,
        actor_id: ctx.actor.id,
        occurred_at: at,
      })
      .execute();
    if (current)
      await tx
        .updateTable("contact_subscriptions")
        .set({ status: change.status, basis, record_id: recordId, updated_at: at })
        .where("id", "=", current.id)
        .execute();
    else
      await tx
        .insertInto("contact_subscriptions")
        .values({
          id: newId(),
          organization_id: ctx.orgId,
          contact_id: contact.id,
          channel: change.channel,
          topic_id: topicId,
          status: change.status,
          basis,
          record_id: recordId,
          updated_at: at,
        })
        .execute();

    await audit(tx, ctx, {
      action: "contact.consent_changed",
      subjectType: "contact",
      subjectId: contact.id,
      changes: {
        channel: change.channel,
        topic_id: topicId,
        status: change.status,
        basis,
        source: change.source,
      },
    });
    await enqueueEvent(tx, ctx, {
      type: "contact.consent_changed",
      subjectType: "contact",
      subjectId: contact.id,
      data: {
        contact_id: contact.id,
        channel: change.channel,
        topic_id: topicId,
        status: change.status,
        basis,
        source: change.source,
      },
    });
    if (!topicId && change.status === "opted_out" && UNSUBSCRIBE_VIA[change.source])
      await enqueueEvent(tx, ctx, {
        type: "contact.unsubscribed",
        subjectType: "contact",
        subjectId: contact.id,
        data: { contact_id: contact.id, channel: change.channel, via: UNSUBSCRIBE_VIA[change.source]! },
      });

    // Opting in to a channel also subscribes to the brand topics marked "default for new contacts",
    // unless the contact already decided about them.
    if (!topicId && change.status === "opted_in") {
      const defaults = await tx
        .selectFrom("subscription_topics")
        .select(["id"])
        .where("channel", "=", change.channel)
        .where("default_for_new", "=", true)
        .where("archived_at", "is", null)
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom("contact_subscriptions")
                .select(sql`1`.as("x"))
                .whereRef("contact_subscriptions.topic_id", "=", "subscription_topics.id")
                .where("contact_subscriptions.contact_id", "=", contact.id),
            ),
          ),
        )
        .execute();
      for (const t of defaults)
        await this.recordInTx(tx, { ...ctx, brands: { all: true } }, contact, {
          ...change,
          topic_id: t.id,
          evidence: { ...(change.evidence ?? {}), via_channel_opt_in: recordId },
        });
    }
    return { changed: true };
  }

  /** Marketing state per channel for many contacts at once (contact lists, eligibility). */
  async summaries(tx: Tx, orgId: string, contacts: ContactAddresses[]): Promise<Map<string, ConsentSummary>> {
    const result = new Map<string, ConsentSummary>();
    if (contacts.length === 0) return result;
    const ids = contacts.map((c) => c.id);
    const subs = await tx
      .selectFrom("contact_subscriptions")
      .select(["contact_id", "channel", "status", "basis"])
      .where("contact_id", "in", ids)
      .where("topic_id", "is", null)
      .execute();
    // Suppressions are matched by hash: key "<channel>:<hex hash>" -> contact.
    const byHash = new Map<string, string>();
    for (const c of contacts)
      for (const channel of CHANNELS) {
        const address = channel === "email" ? c.primary_email : c.primary_phone;
        if (address)
          byHash.set(
            `${channel}:${identifierHash(orgId, channel, address.toLowerCase()).toString("hex")}`,
            c.id,
          );
      }
    const suppressed = new Set<string>();
    if (byHash.size > 0) {
      const rows = await tx
        .selectFrom("suppressions")
        .select(["identifier_hash", "channel"])
        .where(
          "identifier_hash",
          "in",
          [...byHash.keys()].map((k) => Buffer.from(k.split(":")[1]!, "hex")),
        )
        .where((eb) => eb.or([eb("expires_at", "is", null), eb("expires_at", ">", this.clock.now())]))
        .execute();
      for (const r of rows) {
        const contactId = byHash.get(`${r.channel}:${r.identifier_hash.toString("hex")}`);
        if (contactId) suppressed.add(`${contactId}:${r.channel}`);
      }
    }
    for (const c of contacts) {
      const summary = {} as ConsentSummary;
      for (const channel of CHANNELS) {
        const sub = subs.find((s) => s.contact_id === c.id && s.channel === channel);
        summary[channel] = channelState({
          status: sub?.status ?? null,
          basis: sub?.basis ?? null,
          reachable: Boolean(channel === "email" ? c.primary_email : c.primary_phone),
          suppressed: suppressed.has(`${c.id}:${channel}`),
        });
      }
      result.set(c.id, summary);
    }
    return result;
  }

  /** Number of contacts that may receive email marketing now (plan meter "marketable_contacts"). */
  async countMarketable(tx: Tx, orgId: string): Promise<number> {
    const row = await tx
      .selectFrom("contact_subscriptions as s")
      .innerJoin("contacts as c", "c.id", "s.contact_id")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("s.channel", "=", "email")
      .where("s.topic_id", "is", null)
      .where("s.status", "=", "opted_in")
      .where("c.primary_email", "is not", null)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom("suppressions as x")
              .select(sql`1`.as("x"))
              .where("x.channel", "=", "email")
              .where(
                "x.identifier_hash",
                "=",
                sql<Buffer>`sha256(convert_to(${orgId}::text || ':email:' || lower(c.primary_email::text), 'UTF8'))`,
              )
              .where((eb) =>
                eb.or([eb("x.expires_at", "is", null), eb("x.expires_at", ">", this.clock.now())]),
              ),
          ),
        ),
      )
      .executeTakeFirstOrThrow();
    return Number(row.n);
  }

  // ------------------------------------------------------------------ internals

  private async contact(tx: Tx, contactId: string): Promise<ContactAddresses> {
    const c = await tx
      .selectFrom("contacts")
      .select(["id", "primary_email", "primary_phone"])
      .where("id", "=", contactId)
      .executeTakeFirst();
    if (!c) throw notFound("Contact");
    return c;
  }

  private currentRow(tx: Tx, contactId: string, channel: Channel, topicId: string | null) {
    let q = tx
      .selectFrom("contact_subscriptions")
      .select(["id", "status", "basis"])
      .where("contact_id", "=", contactId)
      .where("channel", "=", channel);
    q = topicId ? q.where("topic_id", "=", topicId) : q.where("topic_id", "is", null);
    return q.executeTakeFirst();
  }

  private async stateInTx(tx: Tx, ctx: TenantContext, contactId: string) {
    const contact = await this.contact(tx, contactId);
    const channels = (await this.summaries(tx, ctx.orgId, [contact])).get(contactId)!;
    const topics = await tx
      .selectFrom("subscription_topics as t")
      .leftJoin("contact_subscriptions as s", (j) =>
        j.onRef("s.topic_id", "=", "t.id").on("s.contact_id", "=", contactId),
      )
      .select([
        "t.id",
        "t.name",
        "t.brand_id",
        "t.channel",
        "t.archived_at",
        "s.status",
        "s.basis",
        "s.updated_at",
      ])
      .where((eb) => eb.or([eb("t.archived_at", "is", null), eb("s.id", "is not", null)]))
      .orderBy("t.name")
      .execute();
    return {
      channels,
      topics: topics
        .filter((t) => canAccessBrand(ctx, t.brand_id))
        .map((t) => ({
          topic_id: t.id,
          name: t.name,
          brand_id: t.brand_id,
          channel: t.channel,
          archived: t.archived_at !== null,
          status: t.status ?? "not_set",
          basis: t.basis,
          updated_at: t.updated_at,
        })),
    };
  }
}
