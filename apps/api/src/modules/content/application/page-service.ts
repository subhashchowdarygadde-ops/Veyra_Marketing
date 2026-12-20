import { createHmac } from "node:crypto";
import { PageDocument, resolveBrandKit, starterPage } from "@veyra-marketing/content-model";
import { renderPage, validatePage, type PageOptions } from "@veyra-marketing/content-model/render";
import { sql } from "kysely";
import { audit } from "../../../shared/audit.js";
import { scopeToBrands } from "../../../shared/brand-scope.js";
import {
  assertBrandAccess,
  canAccessBrand,
  requirePermission,
  type TenantContext,
} from "../../../shared/context.js";
import { isUniqueViolation, withTenant, withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, conflict, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import type { EmailRendering } from "./rendering.js";

const MAX_PAGES = 500;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const IMAGE_TYPES = /^image\/(png|jpeg|gif|webp)$/;

export interface PageInput {
  name: string;
  brand_id: string;
  slug?: string;
  title?: string;
}

export interface PageUpdate {
  name?: string;
  slug?: string;
  title?: string;
  description?: string;
  og_image_file_id?: string | null;
  canonical_url?: string | null;
  noindex?: boolean;
  document?: PageDocument;
  version?: number;
  /** A verified custom domain of the organization, or null for the platform address. */
  domain_id?: string | null;
}

export interface PagesConfig {
  /** Public address of a page: the platform's pages address with the organization's slug. */
  pageUrl: (orgSlug: string, pageSlug: string) => string;
  /** Public address of a page on a verified custom domain. */
  domainUrl?: (host: string, pageSlug: string) => string;
  /** Secret for the daily visitor hashes of page analytics. */
  visitorKey: string;
}

export interface PageView {
  referrer?: string;
  utm_source?: string;
  ip: string | null;
  userAgent: string | null;
}

/** Browsers only: crawlers, link previews and tools are not visitors. */
const AUTOMATED =
  /bot\b|bot\/|crawler|spider|preview|scanner|python|curl|wget|go-http|java\/|okhttp|headless|lighthouse|facebookexternalhit|slackbot|whatsapp|libwww|httpclient/i;

const LIST_COLUMNS = [
  "landing_pages.id",
  "landing_pages.brand_id",
  "landing_pages.name",
  "landing_pages.slug",
  "landing_pages.status",
  "landing_pages.title",
  "landing_pages.issue_count",
  "landing_pages.has_changes",
  "landing_pages.published_at",
  "landing_pages.version",
  "landing_pages.created_at",
  "landing_pages.updated_at",
  "landing_pages.domain_id",
] as const;

/** A slug from a name: lower case letters, digits and hyphens. */
export function slugify(name: string): string {
  const s = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
  return s || "page";
}

/**
 * Landing pages (content module, LP-01). A page belongs to one brand and is built from the block
 * document. Saving never fails because of content problems; they are returned as issues and a page
 * with issues cannot be published. Publishing renders the page once and freezes it as a version;
 * visitors only ever see a published version.
 */
export class PageService {
  constructor(
    private readonly db: Db,
    private readonly rendering: EmailRendering,
    private readonly config: PagesConfig,
  ) {}

  async list(ctx: TenantContext, q: { brand_id?: string; include_archived?: boolean } = {}) {
    requirePermission(ctx, "forms.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const org = await this.orgSlug(tx);
      let query = scopeToBrands(
        tx.selectFrom("landing_pages").select(LIST_COLUMNS),
        "landing_pages",
        ctx.brands,
        { shared: false },
      );
      if (q.brand_id) query = query.where("landing_pages.brand_id", "=", q.brand_id);
      if (!q.include_archived) query = query.where("landing_pages.status", "<>", "archived");
      const rows = await query.orderBy("landing_pages.updated_at", "desc").limit(MAX_PAGES).execute();
      const url = await this.urls(tx, org);
      return rows.map((r) => ({ ...r, public_url: url(r.slug, r.domain_id) }));
    });
  }

  async get(ctx: TenantContext, id: string) {
    requirePermission(ctx, "forms.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const p = await this.find(tx, ctx, id);
      const document = PageDocument.parse(p.document);
      const { issues } = await this.check(tx, p.brand_id, document, p);
      const published = p.published_version_id
        ? await tx
            .selectFrom("landing_page_versions")
            .select(["number", "published_at"])
            .where("id", "=", p.published_version_id)
            .executeTakeFirst()
        : null;
      return {
        ...p,
        document,
        issues,
        public_url: (await this.urls(tx, await this.orgSlug(tx)))(p.slug, p.domain_id),
        published_version: published?.number ?? null,
      };
    });
  }

  async create(ctx: TenantContext, input: PageInput) {
    requirePermission(ctx, "forms.write");
    assertBrandAccess(ctx, input.brand_id, "Brand");
    const id = newId();
    const slug = input.slug ?? slugify(input.name);
    if (!SLUG.test(slug)) throw slugError();
    await this.unique(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const brand = await this.activeBrand(tx, input.brand_id);
        const { n } = await tx
          .selectFrom("landing_pages")
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .where("status", "<>", "archived")
          .executeTakeFirstOrThrow();
        if (Number(n) >= MAX_PAGES)
          throw new AppError("limit_exceeded", `An organization can have ${MAX_PAGES} landing pages`);
        const document = starterPage(resolveBrandKit(brand.kit));
        const title = (input.title ?? input.name).trim().slice(0, 70);
        const { issues } = await this.check(tx, input.brand_id, document, {
          title,
          description: "",
          og_image_file_id: null,
        });
        await tx
          .insertInto("landing_pages")
          .values({
            id,
            organization_id: ctx.orgId,
            brand_id: input.brand_id,
            name: input.name.trim(),
            slug,
            title,
            document: JSON.stringify(document),
            issue_count: issues.length,
            created_by: ctx.userId,
            updated_by: ctx.userId,
          })
          .execute();
        await audit(tx, ctx, {
          action: "landing_page.created",
          subjectType: "landing_page",
          subjectId: id,
          brandId: input.brand_id,
          changes: { name: input.name, slug },
        });
      }),
    );
    return this.get(ctx, id);
  }

  async update(ctx: TenantContext, id: string, input: PageUpdate) {
    requirePermission(ctx, "forms.write");
    if (input.slug !== undefined && !SLUG.test(input.slug)) throw slugError();
    await this.unique(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const p = await this.find(tx, ctx, id, true);
        if (p.status === "archived")
          throw new AppError("invalid_state_transition", "Restore the page before editing it");
        if (input.version !== undefined && input.version !== p.version)
          throw conflict("Someone else changed this page. Reload to see their changes.");
        const next = {
          title: input.title ?? p.title,
          description: input.description ?? p.description,
          og_image_file_id:
            input.og_image_file_id !== undefined ? input.og_image_file_id : p.og_image_file_id,
        };
        const document = input.document ?? PageDocument.parse(p.document);
        const { issues } = await this.check(tx, p.brand_id, document, next);
        // The address of a published page is what people have bookmarked and shared.
        const slugChanged = input.slug !== undefined && input.slug !== p.slug;
        if (input.domain_id) {
          const d = await tx
            .selectFrom("page_domains")
            .select("status")
            .where("id", "=", input.domain_id)
            .executeTakeFirst();
          if (d?.status !== "verified")
            throw validation("Check the address", [
              { field: "domain_id", code: "invalid", message: "Choose a verified domain" },
            ]);
        }
        await tx
          .updateTable("landing_pages")
          .set({
            ...(input.name !== undefined ? { name: input.name.trim() } : {}),
            ...(input.slug !== undefined ? { slug: input.slug } : {}),
            ...(input.canonical_url !== undefined ? { canonical_url: input.canonical_url } : {}),
            ...(input.noindex !== undefined ? { noindex: input.noindex } : {}),
            ...(input.domain_id !== undefined ? { domain_id: input.domain_id } : {}),
            title: next.title,
            description: next.description,
            og_image_file_id: next.og_image_file_id,
            document: JSON.stringify(document),
            issue_count: issues.length,
            has_changes: true,
            version: p.version + 1,
            updated_by: ctx.userId,
          })
          .where("id", "=", id)
          .execute();
        await audit(tx, ctx, {
          action: "landing_page.updated",
          subjectType: "landing_page",
          subjectId: id,
          brandId: p.brand_id,
          changes: {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(slugChanged ? { slug: input.slug } : {}),
            ...(input.domain_id !== undefined && input.domain_id !== p.domain_id
              ? { domain_id: input.domain_id }
              : {}),
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.document !== undefined ? { document: "changed" } : {}),
          },
        });
      }),
    );
    return this.get(ctx, id);
  }

  /** Renders the working copy and makes it what visitors see. Refused while the page has issues. */
  async publish(ctx: TenantContext, id: string) {
    requirePermission(ctx, "forms.write");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const p = await this.find(tx, ctx, id, true);
      if (p.status === "archived")
        throw new AppError("invalid_state_transition", "Restore the page before publishing it");
      await this.activeBrand(tx, p.brand_id);
      const document = PageDocument.parse(p.document);
      const { issues, opts, ogImageUrl } = await this.check(tx, p.brand_id, document, p);
      if (issues.length)
        throw new AppError(
          "validation_failed",
          `Fix ${issues.length === 1 ? "1 issue" : `${issues.length} issues`} before publishing`,
          issues.map((i) => ({ field: i.path, code: "invalid", message: i.message })),
        );
      const rendered = renderPage(document, opts);
      const { max } = await tx
        .selectFrom("landing_page_versions")
        .select((eb) => eb.fn.max<number | null>("number").as("max"))
        .where("page_id", "=", id)
        .executeTakeFirstOrThrow();
      const number = (max ?? 0) + 1;
      const versionId = newId();
      await tx
        .insertInto("landing_page_versions")
        .values({
          id: versionId,
          organization_id: ctx.orgId,
          page_id: id,
          number,
          document: JSON.stringify(document),
          title: p.title,
          description: p.description,
          og_image_url: ogImageUrl,
          canonical_url: p.canonical_url,
          noindex: p.noindex,
          html: rendered.html,
          form_keys: rendered.forms,
          published_by: ctx.userId,
        })
        .execute();
      await tx
        .updateTable("landing_pages")
        .set({
          status: "published",
          published_version_id: versionId,
          published_at: sql`now()`,
          has_changes: false,
          issue_count: 0,
        })
        .where("id", "=", id)
        .execute();
      await audit(tx, ctx, {
        action: "landing_page.published",
        subjectType: "landing_page",
        subjectId: id,
        brandId: p.brand_id,
        changes: { version: number },
      });
    });
    return this.get(ctx, id);
  }

  /** Takes the page offline; its versions stay, and publishing again brings it back. */
  async unpublish(ctx: TenantContext, id: string) {
    return this.transition(ctx, id, "unpublished", ["published"], "landing_page.unpublished");
  }

  async archive(ctx: TenantContext, id: string) {
    return this.transition(
      ctx,
      id,
      "archived",
      ["draft", "published", "unpublished"],
      "landing_page.archived",
    );
  }

  /** Brings an archived page back as unpublished (its address may have been taken in the meantime). */
  async restore(ctx: TenantContext, id: string) {
    return this.transition(ctx, id, "unpublished", ["archived"], "landing_page.restored");
  }

  async versions(ctx: TenantContext, id: string) {
    requirePermission(ctx, "forms.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const p = await this.find(tx, ctx, id);
      const rows = await tx
        .selectFrom("landing_page_versions")
        .leftJoin("users", "users.id", "landing_page_versions.published_by")
        .select([
          "landing_page_versions.id",
          "landing_page_versions.number",
          "landing_page_versions.title",
          "landing_page_versions.published_at",
          "users.name as published_by_name",
        ])
        .where("landing_page_versions.page_id", "=", id)
        .orderBy("landing_page_versions.number", "desc")
        .execute();
      return rows.map((r) => ({ ...r, live: r.id === p.published_version_id && p.status === "published" }));
    });
  }

  /** Copies a published version's content and search fields back into the working copy. */
  async restoreVersion(ctx: TenantContext, id: string, versionId: string) {
    requirePermission(ctx, "forms.write");
    const v = await withTenant(this.db, ctx.orgId, async (tx) => {
      await this.find(tx, ctx, id);
      const row = await tx
        .selectFrom("landing_page_versions")
        .select(["document", "title", "description", "canonical_url", "noindex", "number"])
        .where("id", "=", versionId)
        .where("page_id", "=", id)
        .executeTakeFirst();
      if (!row) throw notFound("Version");
      return row;
    });
    return this.update(ctx, id, {
      document: PageDocument.parse(v.document),
      title: v.title,
      description: v.description,
      canonical_url: v.canonical_url,
      noindex: v.noindex,
    });
  }

  /** Renders unsaved editor content as visitors would see it. Nothing is stored. */
  async preview(ctx: TenantContext, input: { brand_id: string; document: PageDocument }) {
    requirePermission(ctx, "forms.read");
    assertBrandAccess(ctx, input.brand_id, "Brand");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { issues, opts } = await this.check(tx, input.brand_id, input.document, {
        title: "-",
        description: "",
        og_image_file_id: null,
      });
      return { issues, html: renderPage(input.document, opts).html };
    });
  }

  /** What a visitor's browser gets for a live page (anonymous). */
  async publicPage(orgSlug: string, pageSlug: string) {
    if (!SLUG.test(pageSlug) || !/^[a-z0-9-]{1,48}$/.test(orgSlug)) throw pageNotFound();
    const found = await withoutTenant(
      this.db,
      async (tx) =>
        (
          await sql<{
            organization_id: string;
            page_id: string;
            version_id: string;
          }>`SELECT * FROM app_find_published_page(${orgSlug}, ${pageSlug})`.execute(tx)
        ).rows[0],
    );
    if (!found) throw pageNotFound();
    return this.liveVersion({ ...found, org_slug: orgSlug }, pageSlug);
  }

  /** The live page with this address on a verified custom domain (5c). */
  async publicPageOnHost(host: string, pageSlug: string) {
    const h = host.toLowerCase().replace(/:\d+$/, "");
    if (!SLUG.test(pageSlug) || h.length > 253) throw pageNotFound();
    const found = await withoutTenant(
      this.db,
      async (tx) =>
        (
          await sql<{
            organization_id: string;
            org_slug: string;
            page_id: string;
            version_id: string;
          }>`SELECT * FROM app_find_domain_page(${h}, ${pageSlug})`.execute(tx)
        ).rows[0],
    );
    if (!found) throw pageNotFound();
    return this.liveVersion(found, pageSlug);
  }

  private async liveVersion(
    found: { organization_id: string; org_slug: string; page_id: string; version_id: string },
    pageSlug: string,
  ) {
    return withTenant(this.db, found.organization_id, async (tx) => {
      const v = await tx
        .selectFrom("landing_page_versions")
        .innerJoin("landing_pages", "landing_pages.id", "landing_page_versions.page_id")
        .innerJoin("brands", "brands.id", "landing_pages.brand_id")
        .select([
          "landing_page_versions.title",
          "landing_page_versions.description",
          "landing_page_versions.og_image_url",
          "landing_page_versions.canonical_url",
          "landing_page_versions.noindex",
          "landing_page_versions.html",
          "landing_page_versions.form_keys",
          "landing_page_versions.published_at",
          "landing_pages.domain_id",
          "brands.name as brand_name",
          "brands.archived_at as brand_archived_at",
        ])
        .where("landing_page_versions.id", "=", found.version_id)
        .executeTakeFirst();
      if (!v || v.brand_archived_at) throw pageNotFound();
      const { brand_archived_at: _, form_keys, domain_id, ...rest } = v;
      const url = (await this.urls(tx, found.org_slug))(pageSlug, domain_id);
      return { id: found.page_id, org: found.org_slug, ...rest, forms: form_keys, url };
    });
  }

  /**
   * Counts a view of a live page (anonymous, cookieless): one view, one visitor per page and day by a
   * keyed hash of the day, page, address and browser that is never stored past the day, and the
   * source (UTM source, else the referring site, else "direct"). Automated agents are not counted.
   */
  async recordView(orgSlug: string, pageSlug: string, view: PageView): Promise<{ counted: boolean }> {
    if (!view.userAgent || AUTOMATED.test(view.userAgent)) return { counted: false };
    if (!SLUG.test(pageSlug) || !/^[a-z0-9-]{1,48}$/.test(orgSlug)) throw pageNotFound();
    const found = await withoutTenant(
      this.db,
      async (tx) =>
        (
          await sql<{
            organization_id: string;
            page_id: string;
          }>`SELECT organization_id, page_id FROM app_find_published_page(${orgSlug}, ${pageSlug})`.execute(
            tx,
          )
        ).rows[0],
    );
    if (!found) throw pageNotFound();
    await withTenant(this.db, found.organization_id, async (tx) => {
      const { day } = (
        await sql<{ day: string }>`
          SELECT (now() AT TIME ZONE o.time_zone)::date::text AS day FROM organizations o`.execute(tx)
      ).rows[0]!;
      const hash = createHmac("sha256", `${this.config.visitorKey}:${day}`)
        .update(`${found.page_id}|${view.ip ?? ""}|${view.userAgent}`)
        .digest()
        .subarray(0, 16);
      const fresh = await tx
        .insertInto("landing_page_visitors")
        .values({ organization_id: found.organization_id, page_id: found.page_id, day, visitor_hash: hash })
        .onConflict((oc) => oc.doNothing())
        .returning("page_id")
        .executeTakeFirst();
      const isNew = fresh !== undefined;
      await tx
        .insertInto("landing_page_stats_daily")
        .values({
          organization_id: found.organization_id,
          page_id: found.page_id,
          day,
          views: 1,
          visitors: isNew ? 1 : 0,
        })
        .onConflict((oc) =>
          oc.columns(["page_id", "day"]).doUpdateSet({
            views: sql`landing_page_stats_daily.views + 1`,
            visitors: sql`landing_page_stats_daily.visitors + ${isNew ? 1 : 0}`,
          }),
        )
        .execute();
      await tx
        .insertInto("landing_page_sources_daily")
        .values({
          organization_id: found.organization_id,
          page_id: found.page_id,
          day,
          source: sourceOf(view, this.config.pageUrl(orgSlug, pageSlug)),
          views: 1,
        })
        .onConflict((oc) =>
          oc
            .columns(["page_id", "day", "source"])
            .doUpdateSet({ views: sql`landing_page_sources_daily.views + 1` }),
        )
        .execute();
    });
    return { counted: true };
  }

  /**
   * Views, visitors, form submissions sent on the page and the conversion rate (submissions ÷
   * visitors) for the last 7, 30 or 90 days in the organization's time zone, by day, with the top
   * sources.
   */
  async report(ctx: TenantContext, id: string, days: 7 | 30 | 90) {
    requirePermission(ctx, "forms.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await this.find(tx, ctx, id);
      const { tz, from } = (
        await sql<{ tz: string; from: string }>`
          SELECT o.time_zone AS tz, ((now() AT TIME ZONE o.time_zone)::date - ${days - 1}::int)::text AS from
          FROM organizations o`.execute(tx)
      ).rows[0]!;
      const stats = await tx
        .selectFrom("landing_page_stats_daily")
        .select(["day", "views", "visitors"])
        .where("page_id", "=", id)
        .where("day", ">=", from)
        .execute();
      const subs = (
        await sql<{ day: string; n: string }>`
          SELECT (created_at AT TIME ZONE ${tz})::date::text AS day, count(*) AS n
          FROM form_submissions
          WHERE landing_page_id = ${id} AND status <> 'spam'
            AND (created_at AT TIME ZONE ${tz})::date >= ${from}::date
          GROUP BY 1`.execute(tx)
      ).rows;
      const sources = await tx
        .selectFrom("landing_page_sources_daily")
        .select(["source", (eb) => eb.fn.sum<string>("views").as("views")])
        .where("page_id", "=", id)
        .where("day", ">=", from)
        .groupBy("source")
        .orderBy("views", "desc")
        .limit(10)
        .execute();
      const byDay = new Map<string, { day: string; views: number; visitors: number; submissions: number }>();
      const start = new Date(`${from}T00:00:00Z`);
      for (let i = 0; i < days; i++) {
        const d = new Date(start.getTime() + i * 86_400_000).toISOString().slice(0, 10);
        byDay.set(d, { day: d, views: 0, visitors: 0, submissions: 0 });
      }
      for (const s of stats)
        Object.assign(byDay.get(String(s.day)) ?? {}, { views: s.views, visitors: s.visitors });
      for (const s of subs) {
        const row = byDay.get(s.day);
        if (row) row.submissions = Number(s.n);
      }
      const rows = [...byDay.values()];
      const total = rows.reduce(
        (a, r) => ({
          views: a.views + r.views,
          visitors: a.visitors + r.visitors,
          submissions: a.submissions + r.submissions,
        }),
        { views: 0, visitors: 0, submissions: 0 },
      );
      return {
        days,
        from,
        totals: {
          ...total,
          conversion_rate:
            total.visitors > 0 ? Math.round((total.submissions / total.visitors) * 10_000) / 10_000 : null,
        },
        by_day: rows,
        sources: sources.map((s) => ({ source: s.source, views: Number(s.views) })),
        definitions: {
          views: "Times the page was opened in a browser (crawlers and link previews are left out).",
          visitors:
            "Different visitors per day, counted without cookies: the same person on two days counts twice.",
          submissions: "Form submissions sent on this page, not counting spam.",
          conversion_rate: "Submissions divided by visitors.",
        },
      };
    });
  }

  // ------------------------------------------------------------------ helpers

  /** Issues of a working copy, and the render options and share image it would publish with. */
  private async check(
    tx: Tx,
    brandId: string,
    document: PageDocument,
    seo: { title: string; description: string; og_image_file_id: string | null },
  ) {
    const base = await this.rendering.options(tx, brandId, document);
    const forms = await tx
      .selectFrom("forms")
      .select(["id", "public_key"])
      .where("brand_id", "=", brandId)
      .where("status", "=", "published")
      .where("published_version", "is not", null)
      .execute();
    const keys = new Map(forms.map((f) => [f.id, f.public_key]));
    const opts: PageOptions = {
      brand: base.brand,
      assetUrl: base.assetUrl,
      formKey: (formId) => keys.get(formId) ?? null,
    };
    const issues = validatePage(document, seo, opts);
    let ogImageUrl: string | null = null;
    if (seo.og_image_file_id) {
      const f = await tx
        .selectFrom("files")
        .select(["brand_id", "status", "purpose", "mime_type"])
        .where("id", "=", seo.og_image_file_id)
        .executeTakeFirst();
      const usable =
        f &&
        (f.brand_id === null || f.brand_id === brandId) &&
        f.status === "uploaded" &&
        f.purpose === "asset" &&
        IMAGE_TYPES.test(f.mime_type);
      if (usable) ogImageUrl = this.rendering.imageUrl(seo.og_image_file_id);
      else issues.unshift({ path: "og_image_file_id", message: "The sharing image was not found" });
    }
    return { issues, opts, ogImageUrl };
  }

  private async transition(
    ctx: TenantContext,
    id: string,
    to: "unpublished" | "archived",
    from: string[],
    action: string,
  ) {
    requirePermission(ctx, "forms.write");
    await this.unique(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const p = await this.find(tx, ctx, id, true);
        if (!from.includes(p.status))
          throw new AppError("invalid_state_transition", `This page is ${p.status}`);
        await tx.updateTable("landing_pages").set({ status: to }).where("id", "=", id).execute();
        await audit(tx, ctx, { action, subjectType: "landing_page", subjectId: id, brandId: p.brand_id });
      }),
    );
    return this.get(ctx, id);
  }

  /** The public address of each page: on its verified custom domain, else the platform address. */
  private async urls(tx: Tx, orgSlug: string) {
    const domains = new Map(
      (
        await tx
          .selectFrom("page_domains")
          .select(["id", "hostname"])
          .where("status", "=", "verified")
          .execute()
      ).map((d) => [d.id, d.hostname]),
    );
    return (slug: string, domainId: string | null) => {
      const host = domainId ? domains.get(domainId) : undefined;
      return host && this.config.domainUrl
        ? this.config.domainUrl(host, slug)
        : this.config.pageUrl(orgSlug, slug);
    };
  }

  private async orgSlug(tx: Tx) {
    const o = await tx.selectFrom("organizations").select("slug").executeTakeFirstOrThrow();
    return o.slug;
  }

  private async find(tx: Tx, ctx: TenantContext, id: string, forUpdate = false) {
    let q = tx.selectFrom("landing_pages").selectAll().where("id", "=", id);
    if (forUpdate) q = q.forUpdate();
    const p = await q.executeTakeFirst();
    if (!p || !canAccessBrand(ctx, p.brand_id)) throw notFound("Landing page");
    return p;
  }

  private async activeBrand(tx: Tx, brandId: string) {
    const brand = await tx
      .selectFrom("brands")
      .select(["archived_at", "kit"])
      .where("id", "=", brandId)
      .executeTakeFirst();
    if (!brand) throw notFound("Brand");
    if (brand.archived_at) throw new AppError("invalid_state_transition", "The brand is archived");
    return brand;
  }

  private async unique<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict("Another page already uses this address", [
          { field: "slug", code: "taken", message: "Choose another address" },
        ]);
      throw err;
    }
  }
}

/** Where a view came from: the UTM source, else the referring site (not the page itself), else direct. */
export function sourceOf(view: { referrer?: string; utm_source?: string }, pageUrl: string): string {
  const utm = view.utm_source?.trim().toLowerCase().slice(0, 100);
  if (utm) return utm;
  try {
    const host = new URL(view.referrer ?? "").host.replace(/^www\./, "");
    if (host && host !== new URL(pageUrl).host) return host.slice(0, 100);
  } catch {
    // No referrer or not an address.
  }
  return "direct";
}

function slugError() {
  return validation("Check the highlighted fields", [
    {
      field: "slug",
      code: "invalid",
      message: "Use lower-case letters, digits and hyphens (up to 64), not starting or ending with a hyphen",
    },
  ]);
}

function pageNotFound() {
  return new AppError("not_found", "This page is not available");
}
