import { sql, type Selectable } from "kysely";
import type { ConsentSnapshot } from "../../consent/index.js";
import { audit } from "../../../shared/audit.js";
import type { Clock } from "../../../shared/clock.js";
import { requirePermission, type TenantContext } from "../../../shared/context.js";
import { withTenant, withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import type { ContactIdentifiersTable, ContactsTable } from "../../../shared/db-schema.js";
import { AppError, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import type { ActivityPort, ConsentPort } from "./ports.js";

/** How long a merge can be undone; the snapshot (personal data) is cleared afterwards. */
export const UNDO_DAYS = 30;
const MAX_MERGED = 10;

/** Fields a survivor takes from a merged contact when it has no value of its own. */
const FILL_FIELDS = [
  "first_name",
  "last_name",
  "company_name",
  "job_title",
  "country",
  "region",
  "city",
  "locale",
  "time_zone",
  "audience_type",
] as const;

const PRIMARY_COLUMN = {
  email: "primary_email",
  phone: "primary_phone",
  external_id: "external_id",
} as const;

type Contact = Selectable<ContactsTable>;
type Identifier = Selectable<ContactIdentifiersTable>;
type Membership = { id: string; source: string; added_at: Date | string };

interface MergedSnapshot {
  contact: Contact;
  identifiers: Identifier[];
  tags: Membership[];
  lists: Membership[];
}

interface Snapshot {
  survivor: { contact: Contact; identifiers: Identifier[] };
  merged: MergedSnapshot[];
  /** Memberships the survivor gained from the merge (removed again on undo). */
  added_tags: string[];
  added_lists: string[];
  consent: ConsentSnapshot;
  /** State of the survivor right after the merge: undo is refused once it has changed. */
  survivor_version_after: number;
  survivor_records_after: number;
}

/**
 * Merging duplicate contacts (audience module). The survivor keeps its own values and fills blanks
 * from the others; identifiers, tags, lists and consent move to it, with the most restrictive consent
 * winning. A snapshot allows undo for 30 days, as long as the survivor has not changed since.
 */
export class MergeService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly consent: ConsentPort,
    private readonly activity: ActivityPort,
  ) {}

  async merge(ctx: TenantContext, survivorId: string, input: { contact_ids: string[] }) {
    requirePermission(ctx, "contacts.merge");
    const mergedIds = [...new Set(input.contact_ids)].filter((id) => id !== survivorId);
    if (!mergedIds.length || mergedIds.length > MAX_MERGED)
      throw validation(`Choose 1 to ${MAX_MERGED} other contacts to merge`, [
        { field: "contact_ids", code: "invalid", message: "Pick the duplicates of this contact" },
      ]);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const all = [survivorId, ...mergedIds];
      // Locks every contact involved (in a fixed order, so two merges cannot deadlock).
      const rows = await tx
        .selectFrom("contacts")
        .selectAll()
        .where("id", "in", all)
        .orderBy("id")
        .forUpdate()
        .execute();
      const survivor = rows.find((r) => r.id === survivorId);
      if (!survivor || rows.length !== all.length) throw notFound("Contact");
      const merged = mergedIds.map((id) => rows.find((r) => r.id === id)!);

      const identifiers = await tx
        .selectFrom("contact_identifiers")
        .selectAll()
        .where("contact_id", "in", all)
        .execute();
      const tags = await tx
        .selectFrom("contact_tags")
        .select(["contact_id", "tag_id as id", "source", "added_at"])
        .where("contact_id", "in", all)
        .execute();
      const lists = await tx
        .selectFrom("list_memberships")
        .select(["contact_id", "list_id as id", "source", "added_at"])
        .where("contact_id", "in", all)
        .execute();
      const consentBefore = await this.consent.snapshot(tx, all);
      const of = <T extends { contact_id: string }>(xs: T[], id: string) =>
        xs.filter((x) => x.contact_id === id);
      const strip = (m: { id: string; source: string; added_at: Date }) => ({
        id: m.id,
        source: m.source,
        added_at: m.added_at,
      });

      // Tags and lists: the survivor gets every membership it does not have yet.
      const survivorTags = new Set(of(tags, survivorId).map((t) => t.id));
      const survivorLists = new Set(of(lists, survivorId).map((l) => l.id));
      const addedTags = [
        ...new Set(
          tags.filter((t) => t.contact_id !== survivorId && !survivorTags.has(t.id)).map((t) => t.id),
        ),
      ];
      const addedLists = [
        ...new Set(
          lists.filter((l) => l.contact_id !== survivorId && !survivorLists.has(l.id)).map((l) => l.id),
        ),
      ];
      if (addedTags.length)
        await tx
          .insertInto("contact_tags")
          .values(
            addedTags.map((tag_id) => ({
              organization_id: ctx.orgId,
              contact_id: survivorId,
              tag_id,
              source: "manual" as const,
            })),
          )
          .execute();
      if (addedLists.length)
        await tx
          .insertInto("list_memberships")
          .values(
            addedLists.map((list_id) => ({
              organization_id: ctx.orgId,
              list_id,
              contact_id: survivorId,
              source: "manual" as const,
            })),
          )
          .execute();

      // Consent moves before the merged contacts are deleted (deleting them would drop their state).
      await this.consent.mergeInto(tx, ctx.orgId, mergedIds, survivorId, consentBefore);
      // Activity (timeline events, anonymous visitors) stays with the survivor, also after an undo.
      await this.activity.mergeInto(tx, mergedIds, survivorId);

      // Identifiers: the merged contacts' identifiers become the survivor's. A primary the survivor
      // lacks is taken over as primary; the rest are kept as secondary identifiers for matching.
      const moved = identifiers.filter((i) => i.contact_id !== survivorId);
      await tx.deleteFrom("contact_identifiers").where("contact_id", "in", mergedIds).execute();
      await tx.deleteFrom("contacts").where("id", "in", mergedIds).execute();
      const fill: Record<string, unknown> = {};
      for (const f of FILL_FIELDS)
        if (survivor[f] === null) {
          const v = merged.find((m) => m[f] !== null)?.[f];
          if (v !== undefined) fill[f] = v;
        }
      const promoted = new Set<string>();
      for (const type of ["email", "phone", "external_id"] as const)
        if (survivor[PRIMARY_COLUMN[type]] === null) {
          const first = moved.find((i) => i.type === type && i.is_primary);
          if (first) {
            fill[PRIMARY_COLUMN[type]] = first.value_normalised;
            promoted.add(first.id);
          }
        }
      if (moved.length)
        await tx
          .insertInto("contact_identifiers")
          .values(
            moved.map((i) => ({
              id: newId(),
              organization_id: ctx.orgId,
              contact_id: survivorId,
              type: i.type,
              value_normalised: i.value_normalised,
              is_primary: promoted.has(i.id),
              verified_at: i.verified_at,
            })),
          )
          .execute();
      // Custom fields: the survivor's values win; keys it lacks come from the merged contacts.
      const attributes = Object.assign(
        {},
        ...[...merged].reverse().map((m) => m.attributes),
        survivor.attributes,
      );
      const lastActivity = [survivor, ...merged]
        .map((c) => c.last_activity_at)
        .filter((d): d is Date => d !== null)
        .sort((a, b) => b.getTime() - a.getTime())[0];
      const updated = await tx
        .updateTable("contacts")
        .set({
          ...fill,
          attributes: JSON.stringify(attributes),
          last_activity_at: lastActivity ?? null,
          version: sql`version + 1`,
        } as never)
        .where("id", "=", survivorId)
        .returning("version")
        .executeTakeFirstOrThrow();

      const snapshot: Snapshot = {
        survivor: { contact: survivor, identifiers: of(identifiers, survivorId) },
        merged: merged.map((m) => ({
          contact: m,
          identifiers: of(identifiers, m.id),
          tags: of(tags, m.id).map(strip),
          lists: of(lists, m.id).map(strip),
        })),
        added_tags: addedTags,
        added_lists: addedLists,
        consent: consentBefore,
        survivor_version_after: updated.version,
        survivor_records_after: await this.consent.recordCount(tx, survivorId),
      };
      const mergeId = newId();
      await tx
        .insertInto("contact_merges")
        .values({
          id: mergeId,
          organization_id: ctx.orgId,
          survivor_id: survivorId,
          merged_ids: mergedIds,
          snapshot: JSON.stringify(snapshot),
          undo_until: new Date(this.clock.now().getTime() + UNDO_DAYS * 86_400_000),
          created_by: ctx.userId,
        })
        .execute();
      await audit(tx, ctx, {
        action: "contact.merged",
        subjectType: "contact",
        subjectId: survivorId,
        changes: { merged_ids: mergedIds, filled_fields: Object.keys(fill), merge_id: mergeId },
      });
      await enqueueEvent(tx, ctx, {
        type: "contact.merged",
        subjectType: "contact",
        subjectId: survivorId,
        data: { contact_id: survivorId, merged_ids: mergedIds },
      });
      return { merge_id: mergeId, contact_id: survivorId, merged_ids: mergedIds };
    });
  }

  /** Merges of a contact (it was the survivor), newest first. */
  async history(ctx: TenantContext, contactId: string) {
    requirePermission(ctx, "contacts.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const exists = await tx
        .selectFrom("contacts")
        .select("id")
        .where("id", "=", contactId)
        .executeTakeFirst();
      if (!exists) throw notFound("Contact");
      const rows = await tx
        .selectFrom("contact_merges")
        .select(["id", "survivor_id", "merged_ids", "undo_until", "undone_at", "created_by", "created_at"])
        .select((eb) => eb("snapshot", "is not", null).as("has_snapshot"))
        .where("survivor_id", "=", contactId)
        .orderBy("created_at", "desc")
        .limit(50)
        .execute();
      const now = this.clock.now();
      return rows.map(({ has_snapshot, ...r }) => ({
        ...r,
        can_undo: Boolean(has_snapshot) && !r.undone_at && r.undo_until > now,
      }));
    });
  }

  /** Restores the merged contacts with their ids, identifiers, tags, lists and consent. */
  async undo(ctx: TenantContext, mergeId: string) {
    requirePermission(ctx, "contacts.merge");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const m = await tx
        .selectFrom("contact_merges")
        .selectAll()
        .where("id", "=", mergeId)
        .forUpdate()
        .executeTakeFirst();
      if (!m) throw notFound("Merge");
      if (m.undone_at) throw new AppError("invalid_state_transition", "This merge was already undone");
      if (!m.snapshot || m.undo_until <= this.clock.now())
        throw new AppError("invalid_state_transition", `Merges can be undone for ${UNDO_DAYS} days only`);
      const snap = m.snapshot as unknown as Snapshot;
      const survivor = await tx
        .selectFrom("contacts")
        .select(["version"])
        .where("id", "=", m.survivor_id)
        .forUpdate()
        .executeTakeFirst();
      if (!survivor) throw notFound("Contact");
      if (
        survivor.version !== snap.survivor_version_after ||
        (await this.consent.recordCount(tx, m.survivor_id)) !== snap.survivor_records_after
      )
        throw new AppError(
          "invalid_state_transition",
          "The contact changed after the merge, so the merge can no longer be undone",
        );

      // Survivor: back to its own values and identifiers; memberships it gained are removed.
      const s = snap.survivor.contact;
      await tx.deleteFrom("contact_identifiers").where("contact_id", "=", m.survivor_id).execute();
      await tx
        .updateTable("contacts")
        .set({
          ...Object.fromEntries(
            [...FILL_FIELDS, "primary_email", "primary_phone", "external_id"].map((f) => [
              f,
              s[f as keyof Contact],
            ]),
          ),
          attributes: JSON.stringify(s.attributes),
          last_activity_at: s.last_activity_at,
          version: sql`version + 1`,
        } as never)
        .where("id", "=", m.survivor_id)
        .execute();
      await this.insertIdentifiers(tx, snap.survivor.identifiers);
      if (snap.added_tags.length)
        await tx
          .deleteFrom("contact_tags")
          .where("contact_id", "=", m.survivor_id)
          .where("tag_id", "in", snap.added_tags)
          .execute();
      if (snap.added_lists.length)
        await tx
          .deleteFrom("list_memberships")
          .where("contact_id", "=", m.survivor_id)
          .where("list_id", "in", snap.added_lists)
          .execute();

      // Merged contacts come back with their ids, so links elsewhere point at them again.
      for (const mc of snap.merged) {
        const { organization_id: _o, attributes, ...rest } = mc.contact;
        await tx
          .insertInto("contacts")
          .values({ ...rest, organization_id: ctx.orgId, attributes: JSON.stringify(attributes) } as never)
          .execute();
        await this.insertIdentifiers(tx, mc.identifiers);
        const tagIds = mc.tags.map((t) => t.id);
        const existingTags = tagIds.length
          ? new Set(
              (await tx.selectFrom("tags").select("id").where("id", "in", tagIds).execute()).map((t) => t.id),
            )
          : new Set<string>();
        const restoreTags = mc.tags.filter((t) => existingTags.has(t.id));
        if (restoreTags.length)
          await tx
            .insertInto("contact_tags")
            .values(
              restoreTags.map((t) => ({
                organization_id: ctx.orgId,
                contact_id: mc.contact.id,
                tag_id: t.id,
                source: t.source,
                added_at: new Date(t.added_at),
              })) as never,
            )
            .execute();
        const listIds = mc.lists.map((l) => l.id);
        const existingLists = listIds.length
          ? new Set(
              (await tx.selectFrom("lists").select("id").where("id", "in", listIds).execute()).map(
                (l) => l.id,
              ),
            )
          : new Set<string>();
        const restoreLists = mc.lists.filter((l) => existingLists.has(l.id));
        if (restoreLists.length)
          await tx
            .insertInto("list_memberships")
            .values(
              restoreLists.map((l) => ({
                organization_id: ctx.orgId,
                list_id: l.id,
                contact_id: mc.contact.id,
                source: l.source,
                added_at: new Date(l.added_at),
              })) as never,
            )
            .execute();
      }
      await this.consent.restore(tx, ctx.orgId, snap.consent);
      await tx
        .updateTable("contact_merges")
        .set({ undone_at: this.clock.now(), snapshot: null })
        .where("id", "=", mergeId)
        .execute();
      const restored = snap.merged.map((x) => x.contact.id);
      await audit(tx, ctx, {
        action: "contact.merge_undone",
        subjectType: "contact",
        subjectId: m.survivor_id,
        changes: { merge_id: mergeId, restored_ids: restored },
      });
      await enqueueEvent(tx, ctx, {
        type: "contact.merge_undone",
        subjectType: "contact",
        subjectId: m.survivor_id,
        data: { contact_id: m.survivor_id, restored_ids: restored },
      });
      return { contact_id: m.survivor_id, restored_ids: restored };
    });
  }

  /** Clears snapshots past their undo window, across organizations (hourly maintenance). */
  async clearExpiredSnapshots(): Promise<number> {
    const { rows } = await withoutTenant(this.db, (tx) =>
      sql<{ n: number }>`SELECT app_clear_merge_snapshots(${this.clock.now()}) AS n`.execute(tx),
    );
    return rows[0]?.n ?? 0;
  }

  private async insertIdentifiers(tx: Tx, rows: Identifier[]) {
    if (!rows.length) return;
    await tx
      .insertInto("contact_identifiers")
      .values(
        rows.map((i) => ({
          id: i.id,
          organization_id: i.organization_id,
          contact_id: i.contact_id,
          type: i.type,
          value_normalised: i.value_normalised,
          is_primary: i.is_primary,
          verified_at: i.verified_at ? new Date(i.verified_at) : null,
          created_at: new Date(i.created_at),
        })),
      )
      .execute();
  }
}
