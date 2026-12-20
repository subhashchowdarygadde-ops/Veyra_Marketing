import { sql } from "kysely";
import { scopeToBrands } from "../../../shared/brand-scope.js";
import type { Clock } from "../../../shared/clock.js";
import { can, requirePermission, type TenantContext } from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import { validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { normaliseEmail, normaliseExternalId } from "../../../shared/identifiers.js";
import { decodeCursor, encodeCursor } from "../../../shared/pagination.js";
import { ATTRIBUTION_WINDOW_DAYS, attribute } from "../domain/attribution.js";

export interface ConversionInput {
  source: string;
  external_id: string;
  name: string;
  value?: number | null;
  currency?: string | null;
  occurred_at?: Date;
  contact?: { id?: string; email?: string; external_id?: string };
}

const COLUMNS = [
  "id",
  "contact_id",
  "brand_id",
  "name",
  "value",
  "currency",
  "occurred_at",
  "source",
  "external_id",
  "first_touch_type",
  "first_touch_id",
  "last_touch_type",
  "last_touch_id",
  "created_at",
] as const;
const DAY = 86_400_000;

/** A campaign or journey credited with conversions, with their value per currency. */
export interface Credited {
  source_type: string;
  id: string;
  name: string;
  conversions: number;
  values: { currency: string; value: string }[];
}

/**
 * Conversions (ANL-05; integration flow S5): outcomes another system reports through the API, such as
 * a deal won in VEYRA Sales or an order in a shop, matched to a contact and credited to the
 * campaign or journey emails the contact clicked first and last in the 30 days before. Recording the
 * same `source` and `external_id` again returns the first record (safe to retry).
 */
export class ConversionService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  async record(
    ctx: TenantContext,
    input: ConversionInput,
  ): Promise<{ conversion: unknown; created: boolean }> {
    requirePermission(ctx, "conversions.write");
    const now = this.clock.now();
    const occurredAt = input.occurred_at ?? now;
    if (occurredAt.getTime() > now.getTime() + 5 * 60_000 || occurredAt.getTime() < now.getTime() - 365 * DAY)
      throw validation("Check the time", [
        {
          field: "occurred_at",
          code: "invalid",
          message: "Use a time within the last year, not in the future",
        },
      ]);
    if ((input.value == null) !== (input.currency == null))
      throw validation("Check the value", [
        { field: "currency", code: "invalid", message: "Give a value and its currency together" },
      ]);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const existing = await tx
        .selectFrom("conversions")
        .select(COLUMNS)
        .where("source", "=", input.source)
        .where("external_id", "=", input.external_id)
        .executeTakeFirst();
      if (existing) return { conversion: forCaller(ctx, view(existing)), created: false };

      const contactId = await this.findContact(tx, input.contact);
      const touches = contactId
        ? await tx
            .selectFrom("messages")
            .select(["source_type", "source_id", "brand_id", "first_clicked_at"])
            .where("contact_id", "=", contactId)
            .where("category", "=", "marketing")
            .where("source_type", "in", ["campaign", "journey"])
            .where("source_id", "is not", null)
            .where("first_clicked_at", ">=", new Date(occurredAt.getTime() - ATTRIBUTION_WINDOW_DAYS * DAY))
            .where("first_clicked_at", "<=", occurredAt)
            .execute()
        : [];
      const { first, last } = attribute(
        touches.map((t) => ({
          sourceType: t.source_type as "campaign" | "journey",
          sourceId: t.source_id!,
          clickedAt: t.first_clicked_at!,
        })),
        occurredAt,
      );
      const lastBrand = last
        ? (touches.find(
            (t) =>
              t.source_id === last.sourceId && t.first_clicked_at!.getTime() === last.clickedAt.getTime(),
          )?.brand_id ?? null)
        : null;
      const row = {
        id: newId(),
        organization_id: ctx.orgId,
        contact_id: contactId,
        brand_id: lastBrand,
        name: input.name,
        value: input.value ?? null,
        currency: input.currency ?? null,
        occurred_at: occurredAt,
        source: input.source,
        external_id: input.external_id,
        first_touch_type: first?.sourceType ?? null,
        first_touch_id: first?.sourceId ?? null,
        last_touch_type: last?.sourceType ?? null,
        last_touch_id: last?.sourceId ?? null,
        recorded_by_api_key: ctx.actor.type === "api_key" ? ctx.actor.id : null,
      };
      // A concurrent retry with the same key loses the race quietly and returns the winner.
      const inserted = await tx
        .insertInto("conversions")
        .values(row)
        .onConflict((oc) => oc.columns(["organization_id", "source", "external_id"]).doNothing())
        .returning(COLUMNS)
        .executeTakeFirst();
      if (inserted) return { conversion: forCaller(ctx, view(inserted)), created: true };
      const winner = await tx
        .selectFrom("conversions")
        .select(COLUMNS)
        .where("source", "=", input.source)
        .where("external_id", "=", input.external_id)
        .executeTakeFirstOrThrow();
      return { conversion: forCaller(ctx, view(winner)), created: false };
    });
  }

  async list(ctx: TenantContext, q: { cursor?: string; limit: number }) {
    requirePermission(ctx, "analytics.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let query = scopeToBrands(tx.selectFrom("conversions").select(COLUMNS), "conversions", ctx.brands);
      const cursor = decodeCursor(q.cursor);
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
        items: items.map(view),
        next_cursor:
          rows.length > q.limit && last
            ? encodeCursor({ t: last.occurred_at.toISOString(), id: last.id })
            : null,
      };
    });
  }

  /** Conversions and value in the period, and the campaigns and journeys credited (both models). */
  async revenue(ctx: TenantContext, days: 7 | 30 | 90) {
    requirePermission(ctx, "analytics.read");
    const to = this.clock.now();
    const from = new Date(to.getTime() - days * DAY);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const base = () =>
        scopeToBrands(tx.selectFrom("conversions"), "conversions", ctx.brands)
          .where("occurred_at", ">=", from)
          .where("occurred_at", "<=", to);
      const totals = await base()
        .select([
          sql<string>`count(*)`.as("conversions"),
          sql<string>`count(*) FILTER (WHERE last_touch_id IS NOT NULL)`.as("attributed"),
        ])
        .executeTakeFirstOrThrow();
      const values = await base()
        .select(["currency", sql<string>`sum(value)`.as("value")])
        .where("currency", "is not", null)
        .groupBy("currency")
        .orderBy("currency")
        .execute();
      const credited = async (model: "first" | "last") => {
        const type = `${model}_touch_type` as const;
        const id = `${model}_touch_id` as const;
        const rows = await base()
          .select([
            sql<"campaign" | "journey">`${sql.ref(type)}`.as("source_type"),
            sql<string>`${sql.ref(id)}`.as("source_id"),
            "currency",
            sql<string>`count(*)`.as("conversions"),
            sql<string>`coalesce(sum(value), 0)`.as("value"),
          ])
          .where(id, "is not", null)
          .groupBy([type, id, "currency"])
          .execute();
        const campaigns = rows.filter((r) => r.source_type === "campaign").map((r) => r.source_id);
        const journeys = rows.filter((r) => r.source_type === "journey").map((r) => r.source_id);
        const names = [
          ...(campaigns.length
            ? await tx.selectFrom("campaigns").select(["id", "name"]).where("id", "in", campaigns).execute()
            : []),
          ...(journeys.length
            ? await tx.selectFrom("journeys").select(["id", "name"]).where("id", "in", journeys).execute()
            : []),
        ];
        const bySource = new Map<string, Credited>();
        for (const r of rows) {
          const key = `${r.source_type}:${r.source_id}`;
          const entry: Credited = bySource.get(key) ?? {
            source_type: r.source_type,
            id: r.source_id,
            name: names.find((n) => n.id === r.source_id)?.name ?? "Deleted",
            conversions: 0,
            values: [],
          };
          entry.conversions += Number(r.conversions);
          if (r.currency) entry.values.push({ currency: r.currency, value: Number(r.value).toFixed(2) });
          bySource.set(key, entry);
        }
        return [...bySource.values()].sort((a, b) => b.conversions - a.conversions).slice(0, 25);
      };
      return {
        period: { days, from, to },
        window_days: ATTRIBUTION_WINDOW_DAYS,
        conversions: Number(totals.conversions),
        attributed: Number(totals.attributed),
        values: values.map((v) => ({ currency: v.currency!, value: Number(v.value).toFixed(2) })),
        last_touch: await credited("last"),
        first_touch: await credited("first"),
      };
    });
  }

  private async findContact(tx: Tx, c: ConversionInput["contact"]): Promise<string | null> {
    if (!c) return null;
    if (c.id) {
      const found = await tx.selectFrom("contacts").select("id").where("id", "=", c.id).executeTakeFirst();
      if (found) return found.id;
    }
    const lookups: { type: "email" | "external_id"; value: string | null }[] = [
      { type: "email", value: c.email ? normaliseEmail(c.email) : null },
      { type: "external_id", value: c.external_id ? normaliseExternalId(c.external_id) : null },
    ];
    for (const l of lookups) {
      if (!l.value) continue;
      const found = await tx
        .selectFrom("contact_identifiers")
        .select("contact_id")
        .where("type", "=", l.type)
        .where("value_normalised", "=", l.value)
        .executeTakeFirst();
      if (found) return found.contact_id;
    }
    return null;
  }
}

/**
 * What the recording system may learn from the answer (security review 2026-12b, F-6): a key that can
 * only record conversions must not be able to test whether an email address is a contact, so the
 * contact needs contacts.read and the credited campaigns and brand need analytics.read.
 */
function forCaller(ctx: TenantContext, v: ReturnType<typeof view>) {
  const { contact_id, brand_id, first_touch, last_touch, ...rest } = v;
  return {
    ...rest,
    ...(can(ctx, "contacts.read") ? { contact_id } : {}),
    ...(can(ctx, "analytics.read") ? { brand_id, first_touch, last_touch } : {}),
  };
}

function view(r: {
  id: string;
  contact_id: string | null;
  brand_id: string | null;
  name: string;
  value: string | null;
  currency: string | null;
  occurred_at: Date;
  source: string;
  external_id: string;
  first_touch_type: string | null;
  first_touch_id: string | null;
  last_touch_type: string | null;
  last_touch_id: string | null;
  created_at: Date;
}) {
  return {
    id: r.id,
    contact_id: r.contact_id,
    brand_id: r.brand_id,
    name: r.name,
    value: r.value === null ? null : Number(r.value).toFixed(2),
    currency: r.currency,
    occurred_at: r.occurred_at,
    source: r.source,
    external_id: r.external_id,
    first_touch: r.first_touch_id ? { type: r.first_touch_type, id: r.first_touch_id } : null,
    last_touch: r.last_touch_id ? { type: r.last_touch_type, id: r.last_touch_id } : null,
    created_at: r.created_at,
  };
}
