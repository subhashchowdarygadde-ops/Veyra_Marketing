import { randomBytes } from "node:crypto";
import { sql } from "kysely";
import { audit } from "../../../shared/audit.js";
import { requirePermission, type TenantContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, conflict, notFound, validation, type ErrorDetail } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import type { Clock } from "../../../shared/clock.js";
import { checkEventName, checkProperties } from "../domain/events.js";

/** What the snippet records for a page view. */
export const PAGE_VIEW_EVENT = "web.page_viewed";
const MAX_SITES = 50;
const MAX_BATCH = 20;
const ORIGIN = /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/;
const ANON_ID = /^[A-Za-z0-9_-]{16,64}$/;

export type ConsentMode = "opt_in" | "opt_out";

export interface SiteInput {
  name: string;
  allowed_origins: string[];
  consent_mode?: ConsentMode;
}

export type BrowserEvent =
  | { type: "page_view"; url: string; title?: string; referrer?: string }
  | { type: "event"; name: string; properties?: Record<string, unknown> };

export interface CollectInput {
  anonymous_id: string;
  /** "granted" when the site's consent banner said yes (needed for opt-in sites). */
  consent?: "granted";
  events: BrowserEvent[];
}

/** Lower case scheme and host, no path or trailing slash: how browsers send Origin. */
export function normalizeOrigin(o: string): string | null {
  try {
    const u = new URL(o.trim());
    const s = `${u.protocol}//${u.host}`.toLowerCase();
    return ORIGIN.test(s) ? s : null;
  } catch {
    return null;
  }
}

const COLUMNS = [
  "id",
  "name",
  "public_key",
  "allowed_origins",
  "consent_mode",
  "status",
  "event_count",
  "last_event_at",
  "created_at",
  "updated_at",
] as const;

/**
 * Browser tracking (tracking module, 5b): the customer's websites, each with a public snippet key,
 * the origins allowed to use it and a consent mode, and the public collect endpoint the snippet
 * posts to. Visitors stay anonymous (a random id the snippet keeps in a first-party cookie) until a
 * VEYRA form on the site says who they are.
 */
export class SiteService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  async list(ctx: TenantContext) {
    requirePermission(ctx, "developers.manage");
    return withTenant(this.db, ctx.orgId, (tx) =>
      tx.selectFrom("tracking_sites").select(COLUMNS).orderBy("created_at").execute(),
    );
  }

  async create(ctx: TenantContext, input: SiteInput) {
    requirePermission(ctx, "developers.manage");
    const origins = this.origins(input.allowed_origins);
    const id = newId();
    await this.unique(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const { n } = await tx
          .selectFrom("tracking_sites")
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .executeTakeFirstOrThrow();
        if (Number(n) >= MAX_SITES)
          throw new AppError("limit_exceeded", `An organization can have ${MAX_SITES} tracked sites`);
        await tx
          .insertInto("tracking_sites")
          .values({
            id,
            organization_id: ctx.orgId,
            name: input.name.trim(),
            public_key: `vms_${randomBytes(18).toString("base64url")}`,
            allowed_origins: origins,
            consent_mode: input.consent_mode ?? "opt_in",
            created_by: ctx.userId,
          })
          .execute();
        await audit(tx, ctx, {
          action: "tracking_site.created",
          subjectType: "tracking_site",
          subjectId: id,
          changes: {
            name: input.name,
            allowed_origins: origins,
            consent_mode: input.consent_mode ?? "opt_in",
          },
        });
      }),
    );
    return this.get(ctx, id);
  }

  async get(ctx: TenantContext, id: string) {
    requirePermission(ctx, "developers.manage");
    return withTenant(this.db, ctx.orgId, (tx) => this.find(tx, id));
  }

  async update(
    ctx: TenantContext,
    id: string,
    input: Partial<SiteInput> & { status?: "active" | "disabled" },
  ) {
    requirePermission(ctx, "developers.manage");
    const origins = input.allowed_origins ? this.origins(input.allowed_origins) : undefined;
    await this.unique(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        await this.find(tx, id);
        await tx
          .updateTable("tracking_sites")
          .set({
            ...(input.name !== undefined ? { name: input.name.trim() } : {}),
            ...(origins ? { allowed_origins: origins } : {}),
            ...(input.consent_mode ? { consent_mode: input.consent_mode } : {}),
            ...(input.status ? { status: input.status } : {}),
          })
          .where("id", "=", id)
          .execute();
        await audit(tx, ctx, {
          action: "tracking_site.updated",
          subjectType: "tracking_site",
          subjectId: id,
          changes: { ...input, ...(origins ? { allowed_origins: origins } : {}) },
        });
      }),
    );
    return this.get(ctx, id);
  }

  async remove(ctx: TenantContext, id: string) {
    requirePermission(ctx, "developers.manage");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const s = await this.find(tx, id);
      await tx.deleteFrom("tracking_sites").where("id", "=", id).execute();
      await audit(tx, ctx, {
        action: "tracking_site.deleted",
        subjectType: "tracking_site",
        subjectId: id,
        changes: { name: s.name },
      });
    });
  }

  // ------------------------------------------------------------------ public

  /** The site for a snippet key, if it may be used from this origin; null otherwise. */
  async siteFor(key: string, origin: string | undefined) {
    if (!/^vms_[A-Za-z0-9_-]{20,40}$/.test(key) || !origin) return null;
    const site = await withoutTenant(
      this.db,
      async (tx) =>
        (
          await sql<{
            id: string;
            organization_id: string;
            allowed_origins: string[];
            consent_mode: ConsentMode;
            status: string;
          }>`SELECT * FROM app_find_tracking_site(${key})`.execute(tx)
        ).rows[0],
    );
    if (!site || site.status !== "active") return null;
    const o = normalizeOrigin(origin);
    return o && site.allowed_origins.includes(o) ? site : null;
  }

  /**
   * Records a batch of browser events for an anonymous visitor (public, by snippet key). Opt-in
   * sites need the consent flag. Page views are recorded as web.page_viewed with the path, title
   * and referring site; custom events follow the tracking API's rules. Events of a visitor already
   * linked to a contact go on that contact's timeline.
   */
  async collect(key: string, origin: string | undefined, input: CollectInput) {
    const site = await this.siteFor(key, origin);
    if (!site) throw new AppError("forbidden", "This site cannot send events with this key");
    if (site.consent_mode === "opt_in" && input.consent !== "granted")
      throw new AppError("forbidden", "This site records events only after the visitor consents");
    if (!ANON_ID.test(input.anonymous_id))
      throw validation("Check the events", [
        { field: "anonymous_id", code: "invalid", message: "Invalid visitor id" },
      ]);
    if (input.events.length === 0 || input.events.length > MAX_BATCH)
      throw validation("Check the events", [
        { field: "events", code: "invalid", message: `Send 1 to ${MAX_BATCH} events` },
      ]);
    const errors: ErrorDetail[] = [];
    const now = this.clock.now();
    const rows = input.events.map((e, i) => {
      const path = `events.${i}`;
      if (e.type === "page_view") {
        let props: Record<string, unknown> = {};
        try {
          const u = new URL(e.url);
          if (normalizeOrigin(u.origin) !== normalizeOrigin(origin!))
            errors.push({ field: `${path}.url`, code: "invalid", message: "The page must be on the site" });
          const utm = Object.fromEntries(
            ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"]
              .filter((k) => u.searchParams.get(k))
              .map((k) => [k, u.searchParams.get(k)!.slice(0, 200)]),
          );
          let referrer: string | null = null;
          try {
            const r = e.referrer ? new URL(e.referrer) : null;
            referrer =
              r && normalizeOrigin(r.origin) !== normalizeOrigin(origin!) ? r.host.slice(0, 200) : null;
          } catch {
            referrer = null;
          }
          // The path only: query strings can carry personal data (emails, tokens) and are not kept.
          props = {
            path: u.pathname.slice(0, 500),
            ...(e.title ? { title: e.title.slice(0, 200) } : {}),
            ...(referrer ? { referrer } : {}),
            ...utm,
          };
        } catch {
          errors.push({ field: `${path}.url`, code: "invalid", message: "Invalid page address" });
        }
        return { type: PAGE_VIEW_EVENT, props };
      }
      checkEventName(e.name, `${path}.name`, errors);
      checkProperties(e.properties ?? {}, `${path}.properties`, errors);
      return { type: e.name, props: e.properties ?? {} };
    });
    if (errors.length) throw validation("Check the events", errors);

    await withTenant(this.db, site.organization_id, async (tx) => {
      const profile = await tx
        .insertInto("anonymous_profiles")
        .values({
          organization_id: site.organization_id,
          anonymous_id: input.anonymous_id,
          first_seen_at: now,
          last_seen_at: now,
        })
        .onConflict((oc) =>
          oc.columns(["organization_id", "anonymous_id"]).doUpdateSet({ last_seen_at: now }),
        )
        .returning("contact_id")
        .executeTakeFirstOrThrow();
      for (const r of rows)
        await tx
          .insertInto("contact_events")
          .values({
            id: newId(),
            organization_id: site.organization_id,
            contact_id: profile.contact_id,
            anonymous_id: input.anonymous_id,
            type: r.type,
            source: "browser",
            properties: JSON.stringify(r.props),
            occurred_at: now,
          })
          .execute();
      const counts = new Map<string, number>();
      for (const r of rows) counts.set(r.type, (counts.get(r.type) ?? 0) + 1);
      const known = await tx.selectFrom("event_definitions").select("name").execute();
      const fresh = [...counts.keys()].filter((n) => !known.some((k) => k.name === n));
      if (fresh.length && known.length + fresh.length > 500)
        throw new AppError("limit_exceeded", "This organization tracks too many event names");
      for (const [name, n] of counts)
        await tx
          .insertInto("event_definitions")
          .values({
            organization_id: site.organization_id,
            name,
            source: "browser",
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
      await tx
        .updateTable("tracking_sites")
        .set({ event_count: sql`event_count + ${rows.length}`, last_event_at: now })
        .where("id", "=", site.id)
        .execute();
    });
    return { recorded: rows.length };
  }

  /**
   * Links a visitor to the contact a form submission found or created, and gives the contact the
   * visitor's earlier events (forms module, through a port). Unknown or other ids are ignored.
   */
  async linkVisitor(tx: Tx, orgId: string, anonymousId: string, contactId: string) {
    if (!ANON_ID.test(anonymousId)) return;
    const now = this.clock.now();
    await tx
      .insertInto("anonymous_profiles")
      .values({
        organization_id: orgId,
        anonymous_id: anonymousId,
        contact_id: contactId,
        linked_at: now,
        first_seen_at: now,
        last_seen_at: now,
      })
      .onConflict((oc) =>
        oc
          .columns(["organization_id", "anonymous_id"])
          .doUpdateSet({ contact_id: contactId, linked_at: now, last_seen_at: now }),
      )
      .execute();
    await tx
      .updateTable("contact_events")
      .set({ contact_id: contactId })
      .where("anonymous_id", "=", anonymousId)
      .where("contact_id", "is", null)
      .execute();
  }

  // ------------------------------------------------------------------ helpers

  private origins(list: string[]): string[] {
    const out: string[] = [];
    const errors: ErrorDetail[] = [];
    for (const [i, o] of list.entries()) {
      const n = normalizeOrigin(o);
      if (!n)
        errors.push({
          field: `allowed_origins.${i}`,
          code: "invalid",
          message: "Use a site address like https://www.example.com (no path)",
        });
      else if (!out.includes(n)) out.push(n);
    }
    if (!list.length)
      errors.push({ field: "allowed_origins", code: "required", message: "Add at least one site address" });
    if (out.length > 20)
      errors.push({ field: "allowed_origins", code: "too_many", message: "At most 20 addresses" });
    if (errors.length) throw validation("Check the highlighted fields", errors);
    return out;
  }

  private async find(tx: Tx, id: string) {
    const s = await tx.selectFrom("tracking_sites").select(COLUMNS).where("id", "=", id).executeTakeFirst();
    if (!s) throw notFound("Site");
    return s;
  }

  private async unique<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict("A site with this name already exists", [
          { field: "name", code: "taken", message: "Choose another name" },
        ]);
      throw err;
    }
  }
}
