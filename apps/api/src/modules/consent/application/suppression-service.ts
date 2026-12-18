import { audit } from "../../../shared/audit.js";
import type { Clock } from "../../../shared/clock.js";
import { requirePermission, type TenantContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db, type Tx } from "../../../shared/db.js";
import type { Channel, SuppressionReason } from "../../../shared/db-schema.js";
import { conflict, notFound, validation } from "../../../shared/errors.js";
import {
  channelIdentifier,
  identifierHash,
  identifierHint,
  requireIdentifier,
} from "../../../shared/identifiers.js";
import { newId } from "../../../shared/ids.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import { decodeCursor, encodeCursor } from "../../../shared/pagination.js";

export interface SuppressionInput {
  channel: Channel;
  /** Email address for email, phone number (E.164) for SMS and WhatsApp. */
  identifier: string;
  reason: SuppressionReason;
  note?: string | null;
  source_ref?: string | null;
  expires_at?: Date | null;
}

/** Reasons a person may add or remove by hand. Bounces and complaints come from providers (Phase 3). */
const MANUAL_REASONS: readonly SuppressionReason[] = ["manual", "legal", "imported"];

const COLUMNS = [
  "id",
  "channel",
  "identifier_hint",
  "contact_id",
  "reason",
  "note",
  "source_ref",
  "expires_at",
  "created_by",
  "created_at",
] as const;

/**
 * Suppression list: addresses that are never messaged on a channel, whatever the consent says.
 * Stored as a per-organization hash of the normalised address plus a masked hint, so the list keeps
 * protecting a person after their contact is erased.
 */
export class SuppressionService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  async list(
    ctx: TenantContext,
    q: { limit: number; cursor?: string; channel?: Channel; contact_id?: string },
  ) {
    requirePermission(ctx, "contacts.read");
    const cursor = decodeCursor(q.cursor);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let query = tx.selectFrom("suppressions").select(COLUMNS);
      if (q.channel) query = query.where("channel", "=", q.channel);
      if (q.contact_id) query = query.where("contact_id", "=", q.contact_id);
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
      const items = rows.slice(0, q.limit);
      const last = items[items.length - 1];
      return {
        items,
        next_cursor:
          rows.length > q.limit && last
            ? encodeCursor({ t: last.created_at.toISOString(), id: last.id })
            : null,
      };
    });
  }

  /** Whether an address is suppressed (by hand or by a provider). */
  async check(ctx: TenantContext, channel: Channel, identifier: string) {
    requirePermission(ctx, "contacts.read");
    const normalised = requireIdentifier(channelIdentifier(channel), identifier, "identifier");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const row = await this.active(tx, ctx.orgId, channel, normalised);
      return { suppressed: Boolean(row), suppression: row ?? null };
    });
  }

  async create(ctx: TenantContext, input: SuppressionInput) {
    requirePermission(ctx, "compliance.manage");
    if (!MANUAL_REASONS.includes(input.reason))
      throw validation("Check the highlighted fields", [
        {
          field: "reason",
          code: "invalid",
          message: "Bounces and complaints are added by the sending provider",
        },
      ]);
    const id = newId();
    try {
      await withTenant(this.db, ctx.orgId, (tx) => this.addInTx(tx, ctx, { ...input, id }));
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict("This address is already suppressed on this channel", [
          { field: "identifier", code: "duplicate", message: "Already suppressed" },
        ]);
      throw err;
    }
    return withTenant(this.db, ctx.orgId, async (tx) =>
      tx.selectFrom("suppressions").select(COLUMNS).where("id", "=", id).executeTakeFirstOrThrow(),
    );
  }

  /**
   * Adds a suppression in the caller's transaction (imports, provider events in Phase 3). Links the
   * contact that currently uses the address, if any.
   */
  async addInTx(tx: Tx, ctx: TenantContext, input: SuppressionInput & { id?: string }) {
    const normalised = requireIdentifier(channelIdentifier(input.channel), input.identifier, "identifier");
    const contact = await tx
      .selectFrom("contact_identifiers")
      .select(["contact_id"])
      .where("type", "=", channelIdentifier(input.channel))
      .where("value_normalised", "=", normalised)
      .executeTakeFirst();
    const id = input.id ?? newId();
    const hash = identifierHash(ctx.orgId, input.channel, normalised);
    // An expired suppression gives way to the new one.
    await tx
      .deleteFrom("suppressions")
      .where("channel", "=", input.channel)
      .where("identifier_hash", "=", hash)
      .where("expires_at", "<=", this.clock.now())
      .execute();
    await tx
      .insertInto("suppressions")
      .values({
        id,
        organization_id: ctx.orgId,
        channel: input.channel,
        identifier_hash: hash,
        identifier_hint: identifierHint(input.channel, normalised),
        contact_id: contact?.contact_id ?? null,
        reason: input.reason,
        note: input.note ?? null,
        source_ref: input.source_ref ?? null,
        expires_at: input.expires_at ?? null,
        created_by: ctx.actor.id,
      })
      .execute();
    await audit(tx, ctx, {
      action: "suppression.created",
      subjectType: "suppression",
      subjectId: id,
      changes: { channel: input.channel, reason: input.reason, contact_id: contact?.contact_id ?? null },
    });
    if (contact)
      await enqueueEvent(tx, ctx, {
        type: "contact.suppressed",
        subjectType: "contact",
        subjectId: contact.contact_id,
        data: { contact_id: contact.contact_id, channel: input.channel, reason: input.reason },
      });
    return id;
  }

  /** Removing a provider suppression (bounce, complaint) is allowed but always audited. */
  async remove(ctx: TenantContext, id: string) {
    requirePermission(ctx, "compliance.manage");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const row = await tx
        .selectFrom("suppressions")
        .select(["channel", "reason", "contact_id"])
        .where("id", "=", id)
        .executeTakeFirst();
      if (!row) throw notFound("Suppression");
      await tx.deleteFrom("suppressions").where("id", "=", id).execute();
      await audit(tx, ctx, {
        action: "suppression.removed",
        subjectType: "suppression",
        subjectId: id,
        changes: { channel: row.channel, reason: row.reason, contact_id: row.contact_id },
      });
    });
  }

  /**
   * A provider reported a hard bounce or complaint (messaging module): suppresses the email address
   * unless it already is. Returns whether a suppression was added.
   */
  async suppressInTx(
    tx: Tx,
    ctx: TenantContext,
    address: string,
    reason: "hard_bounce" | "complaint",
    sourceRef: string,
  ): Promise<boolean> {
    if (await this.isSuppressedInTx(tx, ctx.orgId, "email", address)) return false;
    await this.addInTx(tx, ctx, { channel: "email", identifier: address, reason, source_ref: sourceRef });
    return true;
  }

  /** Whether an address is suppressed, in the caller's transaction (the messaging pipeline). */
  async isSuppressedInTx(tx: Tx, orgId: string, channel: Channel, identifier: string): Promise<boolean> {
    const normalised = requireIdentifier(channelIdentifier(channel), identifier, "identifier");
    return Boolean(await this.active(tx, orgId, channel, normalised));
  }

  private active(tx: Tx, orgId: string, channel: Channel, normalised: string) {
    return tx
      .selectFrom("suppressions")
      .select(COLUMNS)
      .where("channel", "=", channel)
      .where("identifier_hash", "=", identifierHash(orgId, channel, normalised))
      .where((eb) => eb.or([eb("expires_at", "is", null), eb("expires_at", ">", this.clock.now())]))
      .executeTakeFirst();
  }
}
