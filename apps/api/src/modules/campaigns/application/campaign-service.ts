import { createHash } from "node:crypto";
import { EmailDocument, VARIABLES } from "@veyra-marketing/content-model";
import { sampleContext } from "@veyra-marketing/content-model/render";
import { audit } from "../../../shared/audit.js";
import { scopeToBrands } from "../../../shared/brand-scope.js";
import type { Clock } from "../../../shared/clock.js";
import {
  assertBrandAccess,
  requireAllBrands,
  requirePermission,
  type TenantContext,
} from "../../../shared/context.js";
import type { AbTest, CampaignAudience, CampaignStatus, CampaignUtm } from "../../../shared/db-schema.js";
import { AB_LIMITS, AB_MIN_RECIPIENTS } from "../domain/ab-test.js";
import { abVariantStats } from "./ab-stats.js";
import { sql } from "kysely";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, conflict, notFound, validation, type ErrorDetail } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueJob } from "../../../shared/jobs.js";
import {
  EMPTY_AUDIENCE,
  EXCLUSION_REASONS,
  addUtm,
  canTransition,
  ownHosts,
  transitionError,
  type CampaignAction,
  type ReadinessItem,
} from "../domain/campaign.js";
import { CHECK_TTL_MS, MAX_LINKS, contentLinks, describe, type LinkCheck } from "../domain/links.js";
import { earliestStart, wallTime } from "../domain/local-time.js";
import { METRIC_CATALOGUE, csvField, reportRates } from "../domain/report.js";
import { checkSources, organizationTimeZone, resolveAudience } from "./audience.js";
import type { CampaignPorts } from "./ports.js";
import { createLinkChecker, type LinkChecker } from "../infrastructure/link-checker.js";

export const CAMPAIGN_DISPATCH_TASK = "campaigns:dispatch";

const MAX_CAMPAIGNS = 5_000;
const MAX_SOURCES = 20;
const MAX_SCHEDULE_DAYS = 365;
/** A scheduled time must be at least this far ahead when the campaign is launched. */
const SCHEDULE_MARGIN_MS = 60_000;
/** Warn when the audience is this many times larger than any earlier campaign. */
const LARGE_AUDIENCE_FACTOR = 2;
/** Warn when fewer than this share of the included contacts can be emailed. */
const LOW_COVERAGE = 0.5;

export interface CampaignInput {
  name?: string;
  objective?: string | null;
  sender_identity_id?: string | null;
  subject?: string;
  preheader?: string;
  document?: EmailDocument;
  audience?: CampaignAudience;
  utm?: CampaignUtm | null;
  track_clicks?: boolean;
  track_opens?: boolean;
  send_time?: "organization" | "contact_local";
  scheduled_at?: string | null;
  ab_test?: AbTest | null;
  version?: number;
}

const LIST_COLUMNS = [
  "id",
  "brand_id",
  "name",
  "status",
  "status_reason",
  "subject",
  "scheduled_at",
  "approval_status",
  "recipient_count",
  "excluded_count",
  "queued_count",
  "launched_at",
  "finished_at",
  "archived_at",
  "created_at",
  "updated_at",
] as const;

type CampaignRow = Awaited<ReturnType<CampaignService["find"]>>;

/**
 * Email campaigns (campaigns module, CMP-01 to CMP-08): the checklist, readiness, test sends,
 * approvals, launch and the controls while it is scheduled or sending. Sending itself is done by
 * DispatchService in the worker. Content, consent and messaging are reached through CampaignPorts.
 */
export class CampaignService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly ports: CampaignPorts,
    private readonly checkLink: LinkChecker = createLinkChecker({ allowPrivate: false }),
  ) {}

  /** Content module port (asset library): campaigns whose email uses the file. */
  async usingFile(tx: Tx, fileId: string) {
    const rows = await tx
      .selectFrom("campaigns")
      .select(["id", "name"])
      .where(sql<boolean>`document::text LIKE ${`%${fileId}%`}`)
      .execute();
    return rows.map((r) => ({ type: "campaign" as const, id: r.id, name: r.name }));
  }

  async list(
    ctx: TenantContext,
    q: { status?: CampaignStatus; brand_id?: string; include_archived?: boolean } = {},
  ) {
    requirePermission(ctx, "campaigns.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let query = scopeToBrands(tx.selectFrom("campaigns").select(LIST_COLUMNS), "campaigns", ctx.brands, {
        shared: false,
      });
      if (q.status) query = query.where("status", "=", q.status);
      if (q.brand_id) query = query.where("brand_id", "=", q.brand_id);
      if (!q.include_archived) query = query.where("archived_at", "is", null);
      return query.orderBy("updated_at", "desc").orderBy("id", "desc").limit(500).execute();
    });
  }

  async get(ctx: TenantContext, id: string) {
    requirePermission(ctx, "campaigns.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const c = await this.find(tx, ctx, id);
      const prepared = await this.ports.prepare(tx, c.brand_id, this.source(c));
      const sources = await checkSources(tx, ctx, c.brand_id, c.audience);
      const reviews = await tx
        .selectFrom("campaign_reviews")
        .leftJoin("users", "users.id", "campaign_reviews.user_id")
        .select([
          "campaign_reviews.action",
          "campaign_reviews.comment",
          "campaign_reviews.created_at",
          "users.name as user_name",
        ])
        .where("campaign_id", "=", id)
        .orderBy("campaign_reviews.created_at")
        .execute();
      const settings = await this.loadSettings(tx, ctx.orgId);
      const { organization_id: _org, ...rest } = c;
      return {
        ...rest,
        document: EmailDocument.parse(c.document),
        issues: prepared.issues,
        audience_names: sources.names,
        reviews,
        exclusion_labels: EXCLUSION_REASONS,
        settings: {
          approval_required: settings.approval_required,
          confirm_threshold: settings.confirm_threshold,
        },
      };
    });
  }

  /** A new draft, starting from a template of the brand or the brand's starter document. */
  async create(ctx: TenantContext, input: { name: string; brand_id: string; template_id?: string | null }) {
    requirePermission(ctx, "campaigns.write");
    assertBrandAccess(ctx, input.brand_id, "Brand");
    const content = await this.ports.startingContent(ctx, input.brand_id, input.template_id ?? null);
    const id = newId();
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const { n } = await tx
        .selectFrom("campaigns")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .where("archived_at", "is", null)
        .executeTakeFirstOrThrow();
      if (Number(n) >= MAX_CAMPAIGNS)
        throw new AppError(
          "limit_exceeded",
          `An organization can have ${MAX_CAMPAIGNS} campaigns that are not archived`,
        );
      await tx
        .insertInto("campaigns")
        .values({
          id,
          organization_id: ctx.orgId,
          brand_id: input.brand_id,
          name: this.name(input.name),
          template_id: content.template_id,
          subject: content.subject,
          preheader: content.preheader,
          document: JSON.stringify(content.document),
          audience: JSON.stringify(EMPTY_AUDIENCE),
          created_by: ctx.userId,
        })
        .execute();
      await audit(tx, ctx, {
        action: "campaign.created",
        subjectType: "campaign",
        subjectId: id,
        brandId: input.brand_id,
        changes: { name: input.name, template_id: content.template_id },
      });
    });
    return this.get(ctx, id);
  }

  /**
   * Saves checklist changes. Only drafts (and campaigns in review, which go back to draft) can be
   * changed, and every change clears an approval: reviewers approve what is sent.
   */
  async update(ctx: TenantContext, id: string, input: CampaignInput) {
    requirePermission(ctx, "campaigns.write");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const c = await this.find(tx, ctx, id, true);
      this.assertCan(c, "edit");
      if (c.archived_at)
        throw new AppError("invalid_state_transition", "Restore the campaign before editing it");
      if (input.version !== undefined && input.version !== c.version)
        throw conflict("Someone else changed this campaign. Reload to see their changes.");
      const errors: ErrorDetail[] = [];
      if (input.audience) errors.push(...this.checkAudience(input.audience));
      if (input.utm) errors.push(...this.checkUtm(input.utm));
      if (input.ab_test) errors.push(...this.checkAbTest(input.ab_test));
      let scheduledAt: Date | null | undefined = undefined;
      if (input.scheduled_at !== undefined) {
        scheduledAt = input.scheduled_at === null ? null : new Date(input.scheduled_at);
        const now = this.clock.now().getTime();
        if (scheduledAt && (isNaN(scheduledAt.getTime()) || scheduledAt.getTime() <= now))
          errors.push({ field: "scheduled_at", code: "in_past", message: "Choose a time in the future" });
        else if (scheduledAt && scheduledAt.getTime() > now + MAX_SCHEDULE_DAYS * 86_400_000)
          errors.push({ field: "scheduled_at", code: "too_far", message: "Schedule at most a year ahead" });
      }
      if (input.sender_identity_id) {
        try {
          await this.ports.usableSender(tx, ctx, input.sender_identity_id, c.brand_id);
        } catch (err) {
          // Unverified or archived senders can be chosen now and are reported by the readiness check.
          if (!(err instanceof AppError) || err.code === "not_found")
            throw err instanceof AppError
              ? validation("Check the highlighted fields", [
                  { field: "sender_identity_id", code: "not_found", message: "Choose a sender address" },
                ])
              : err;
        }
      }
      if (errors.length) throw validation("Check the highlighted fields", errors);

      const contentChanged =
        input.subject !== undefined ||
        input.preheader !== undefined ||
        input.document !== undefined ||
        input.sender_identity_id !== undefined ||
        input.utm !== undefined ||
        input.track_clicks !== undefined ||
        input.track_opens !== undefined ||
        input.ab_test !== undefined;
      await tx
        .updateTable("campaigns")
        .set({
          ...(input.name !== undefined ? { name: this.name(input.name) } : {}),
          ...(input.objective !== undefined ? { objective: input.objective?.trim() || null } : {}),
          ...(input.sender_identity_id !== undefined ? { sender_identity_id: input.sender_identity_id } : {}),
          ...(input.subject !== undefined ? { subject: input.subject } : {}),
          ...(input.preheader !== undefined ? { preheader: input.preheader } : {}),
          ...(input.document !== undefined ? { document: JSON.stringify(input.document) } : {}),
          ...(input.audience !== undefined
            ? { audience: JSON.stringify(this.normaliseAudience(input.audience)) }
            : {}),
          ...(input.utm !== undefined
            ? {
                utm: input.utm
                  ? JSON.stringify({
                      source: input.utm.source.trim(),
                      medium: input.utm.medium.trim(),
                      campaign: input.utm.campaign.trim(),
                    })
                  : null,
              }
            : {}),
          ...(input.track_clicks !== undefined ? { track_clicks: input.track_clicks } : {}),
          ...(input.track_opens !== undefined ? { track_opens: input.track_opens } : {}),
          ...(input.send_time !== undefined ? { send_time: input.send_time } : {}),
          ...(input.ab_test !== undefined
            ? {
                ab_test: input.ab_test
                  ? JSON.stringify({
                      subject_b: input.ab_test.subject_b,
                      ...(input.ab_test.preheader_b !== undefined
                        ? { preheader_b: input.ab_test.preheader_b }
                        : {}),
                      test_percent: input.ab_test.test_percent,
                      metric: input.ab_test.metric,
                      wait_hours: input.ab_test.wait_hours,
                    })
                  : null,
              }
            : {}),
          ...(scheduledAt !== undefined ? { scheduled_at: scheduledAt } : {}),
          ...(contentChanged ? { content_version: c.content_version + 1 } : {}),
          status: "draft",
          approval_status: null,
          approved_by: null,
          version: c.version + 1,
        })
        .where("id", "=", id)
        .execute();
      if (c.status === "in_review") await this.review(tx, ctx, c.id, "withdrawn", "Changed while in review");
      await audit(tx, ctx, {
        action: "campaign.updated",
        subjectType: "campaign",
        subjectId: id,
        brandId: c.brand_id,
        changes: {
          ...Object.fromEntries(Object.entries(input).filter(([k]) => !["document", "version"].includes(k))),
          ...(input.document !== undefined ? { document: "changed" } : {}),
        },
      });
    });
    return this.get(ctx, id);
  }

  async duplicate(ctx: TenantContext, id: string) {
    requirePermission(ctx, "campaigns.write");
    const c = await this.get(ctx, id);
    const copy = await this.create(ctx, { name: `${c.name} (copy)`.slice(0, 120), brand_id: c.brand_id });
    return this.update(ctx, copy.id, {
      objective: c.objective,
      sender_identity_id: c.sender_identity_id,
      subject: c.subject,
      preheader: c.preheader,
      document: c.document,
      audience: c.audience,
      utm: c.utm,
      track_clicks: c.track_clicks,
      track_opens: c.track_opens,
      send_time: c.send_time,
      ab_test: c.ab_test,
    });
  }

  async setArchived(ctx: TenantContext, id: string, archived: boolean) {
    requirePermission(ctx, "campaigns.write");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const c = await this.find(tx, ctx, id, true);
      if (archived) this.assertCan(c, "archive");
      await tx
        .updateTable("campaigns")
        .set({ archived_at: archived ? this.clock.now() : null, version: c.version + 1 })
        .where("id", "=", id)
        .execute();
      await audit(tx, ctx, {
        action: archived ? "campaign.archived" : "campaign.restored",
        subjectType: "campaign",
        subjectId: id,
        brandId: c.brand_id,
      });
    });
    return this.get(ctx, id);
  }

  /** The send readiness check (CMP-04), with the audience estimate for the launch dialog (CMP-05). */
  async readiness(ctx: TenantContext, id: string) {
    requirePermission(ctx, "campaigns.read");
    return withTenant(this.db, ctx.orgId, async (tx) => this.check(tx, ctx, await this.find(tx, ctx, id)));
  }

  /**
   * Checks whether the links of the campaign's content can be reached (CMP-04): up to 50 links, five
   * at a time, each reused for 24 hours unless `fresh`. Broken links then show as readiness warnings.
   */
  async checkLinks(ctx: TenantContext, id: string, opts: { fresh?: boolean } = {}) {
    requirePermission(ctx, "campaigns.read");
    const now = this.clock.now();
    const { links, known } = await withTenant(this.db, ctx.orgId, async (tx) => {
      const c = await this.find(tx, ctx, id);
      const links = await this.links(tx, c);
      const known = opts.fresh ? [] : await this.storedChecks(tx, links, now);
      return { links, known };
    });
    const have = new Map(known.map((k) => [k.url, k]));
    const todo = links.filter((l) => !have.has(l));
    const checked: LinkCheck[] = [];
    for (let i = 0; i < todo.length; i += 5)
      checked.push(...(await Promise.all(todo.slice(i, i + 5).map((u) => this.checkLink(u)))));
    if (checked.length)
      await withTenant(this.db, ctx.orgId, async (tx) => {
        for (const c of checked)
          await tx
            .insertInto("link_checks")
            .values({
              organization_id: ctx.orgId,
              url_hash: hashUrl(c.url),
              url: c.url,
              result: c.result,
              status: c.status,
              final_url: c.final_url?.slice(0, 2048) ?? null,
              error: c.error?.slice(0, 300) ?? null,
              checked_at: now,
            })
            .onConflict((oc) =>
              oc.columns(["organization_id", "url_hash"]).doUpdateSet((eb) => ({
                result: eb.ref("excluded.result"),
                status: eb.ref("excluded.status"),
                final_url: eb.ref("excluded.final_url"),
                error: eb.ref("excluded.error"),
                checked_at: eb.ref("excluded.checked_at"),
              })),
            )
            .execute();
      });
    for (const c of checked) have.set(c.url, { ...c, checked_at: now });
    return links.map((url) => {
      const c = have.get(url)!;
      return { ...c, message: describe(c) };
    });
  }

  /** The distinct web links of the campaign's content, rendered with sample values (at most 50). */
  private async links(tx: Tx, c: CampaignRow): Promise<string[]> {
    const p = await this.ports.prepare(tx, c.brand_id, this.source(c));
    if (!p.render) return [];
    const rendered = await p.render(sampleContext(p.names));
    // Link variables (unsubscribe, preferences) render as sample addresses here and as our own
    // addresses in real emails: they are not the campaign's links.
    const samples = new Set(VARIABLES.filter((v) => v.kind === "url").map((v) => v.sample));
    return contentLinks(rendered.html, ownHosts(this.ports.ownUrls))
      .filter((u) => !samples.has(u))
      .slice(0, MAX_LINKS);
  }

  private async storedChecks(tx: Tx, links: string[], now: Date) {
    if (!links.length) return [];
    const rows = await tx
      .selectFrom("link_checks")
      .select(["url", "result", "status", "final_url", "error", "checked_at"])
      .where("url_hash", "in", links.map(hashUrl))
      .where("checked_at", ">", new Date(now.getTime() - CHECK_TTL_MS))
      .execute();
    return rows.filter((r) => links.includes(r.url));
  }

  /**
   * Test emails of the campaign as it is saved (CMP-07): up to 10 addresses, with sample values for
   * personal fields and "[Test]" before the subject. The audience is not used; suppression is.
   */
  async sendTest(ctx: TenantContext, id: string, input: { to: string[] }) {
    requirePermission(ctx, "campaigns.write");
    const prepared = await withTenant(this.db, ctx.orgId, async (tx) => {
      const c = await this.find(tx, ctx, id);
      if (!c.sender_identity_id)
        throw validation("Choose a sender address before sending a test", [
          { field: "sender_identity_id", code: "required", message: "Choose a sender address" },
        ]);
      const p = await this.ports.prepare(tx, c.brand_id, this.source(c));
      if (!p.render || p.issues.length)
        throw validation(
          "Fix the issues in the content before sending a test",
          p.issues.map((i) => ({ field: i.path, code: "issue", message: i.message })),
        );
      const rendered = await p.render(sampleContext(p.names));
      return { c, rendered };
    });
    const { c, rendered } = prepared;
    const result = await this.ports.sendTest(ctx, {
      brand_id: c.brand_id,
      source_id: c.id,
      sender_identity_id: c.sender_identity_id!,
      to: input.to,
      content: {
        subject: rendered.subject || c.name,
        html: addUtm(rendered.html, c.utm, ownHosts(this.ports.ownUrls)),
        text: rendered.text,
      },
    });
    await withTenant(this.db, ctx.orgId, async (tx) => {
      await tx
        .updateTable("campaigns")
        .set({ tested_version: c.content_version })
        .where("id", "=", id)
        .where("content_version", "=", c.content_version)
        .execute();
      await audit(tx, ctx, {
        action: "campaign.test_sent",
        subjectType: "campaign",
        subjectId: id,
        brandId: c.brand_id,
        changes: { to: result.messages.map((m) => m.to_address) },
      });
    });
    return result;
  }

  // ------------------------------------------------------------------ approvals (CMP-08)

  async submit(ctx: TenantContext, id: string, input: { comment?: string | null }) {
    requirePermission(ctx, "campaigns.write");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const c = await this.find(tx, ctx, id, true);
      this.assertCan(c, "submit");
      const settings = await this.loadSettings(tx, ctx.orgId);
      if (!settings.approval_required)
        throw new AppError(
          "invalid_state_transition",
          "Approvals are not required: launch the campaign instead",
        );
      const r = await this.check(tx, ctx, c);
      const blocking = r.blocking.filter((b) => b.code !== "approval_required");
      if (blocking.length) throw this.notReady("Fix the blocking items before asking for review", blocking);
      await this.setStatus(tx, c, {
        status: "in_review",
        approval_status: "pending",
        submitted_by: ctx.userId,
        approved_by: null,
      });
      await this.review(tx, ctx, id, "submitted", input.comment ?? null);
      await audit(tx, ctx, {
        action: "campaign.submitted",
        subjectType: "campaign",
        subjectId: id,
        brandId: c.brand_id,
      });
    });
    return this.get(ctx, id);
  }

  async approve(ctx: TenantContext, id: string, input: { comment?: string | null }) {
    requirePermission(ctx, "campaigns.approve");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const c = await this.find(tx, ctx, id, true);
      this.assertCan(c, "approve");
      if (c.approval_status === "approved")
        throw new AppError("invalid_state_transition", "Already approved");
      // Four eyes: whoever asked for review cannot approve their own campaign.
      if (c.submitted_by && c.submitted_by === ctx.userId)
        throw new AppError("forbidden", "Someone else must approve a campaign you submitted");
      await this.setStatus(tx, c, {
        status: "in_review",
        approval_status: "approved",
        approved_by: ctx.userId,
      });
      await this.review(tx, ctx, id, "approved", input.comment ?? null);
      await audit(tx, ctx, {
        action: "campaign.approved",
        subjectType: "campaign",
        subjectId: id,
        brandId: c.brand_id,
      });
    });
    return this.get(ctx, id);
  }

  async reject(ctx: TenantContext, id: string, input: { comment: string }) {
    requirePermission(ctx, "campaigns.approve");
    const comment = input.comment.trim();
    if (!comment)
      throw validation("Check the highlighted fields", [
        { field: "comment", code: "required", message: "Say what needs to change" },
      ]);
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const c = await this.find(tx, ctx, id, true);
      this.assertCan(c, "reject");
      await this.setStatus(tx, c, { status: "draft", approval_status: "rejected", approved_by: null });
      await this.review(tx, ctx, id, "rejected", comment);
      await audit(tx, ctx, {
        action: "campaign.rejected",
        subjectType: "campaign",
        subjectId: id,
        brandId: c.brand_id,
      });
    });
    return this.get(ctx, id);
  }

  async withdraw(ctx: TenantContext, id: string) {
    requirePermission(ctx, "campaigns.write");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const c = await this.find(tx, ctx, id, true);
      this.assertCan(c, "withdraw");
      await this.setStatus(tx, c, { status: "draft", approval_status: null, approved_by: null });
      await this.review(tx, ctx, id, "withdrawn", null);
    });
    return this.get(ctx, id);
  }

  // ------------------------------------------------------------------ launch and controls

  /**
   * Launches the campaign (CMP-05, CMP-06): everything blocking must be fixed, and from the
   * organization's threshold (default 10,000 recipients) the person types the recipient count. The
   * campaign is scheduled, or starts sending at once; the audience snapshot is taken when it starts.
   */
  async launch(ctx: TenantContext, id: string, input: { confirm_count?: number; version?: number }) {
    requirePermission(ctx, "campaigns.send");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const c = await this.find(tx, ctx, id, true);
      this.assertCan(c, "launch");
      if (input.version !== undefined && input.version !== c.version)
        throw conflict("Someone else changed this campaign. Reload to see their changes.");
      const r = await this.check(tx, ctx, c);
      if (r.blocking.length) throw this.notReady("This campaign is not ready to send", r.blocking);
      const n = r.audience!.eligible;
      if (r.requires_typed_count && input.confirm_count !== n)
        throw validation("Type the number of recipients to confirm", [
          { field: "confirm_count", code: "confirmation_required", message: `Type ${n} to confirm` },
        ]);
      const now = this.clock.now();
      const runAt = (await this.startAt(tx, ctx.orgId, c)) ?? now;
      await this.setStatus(tx, c, {
        status: c.scheduled_at ? "scheduled" : "sending",
        status_reason: null,
        launched_by: ctx.userId,
        launched_at: now,
      });
      await enqueueJob(
        tx,
        CAMPAIGN_DISPATCH_TASK,
        { organization_id: ctx.orgId, campaign_id: id },
        { jobKey: `campaign:${id}`, runAt, maxAttempts: 5 },
      );
      await audit(tx, ctx, {
        action: "campaign.launched",
        subjectType: "campaign",
        subjectId: id,
        brandId: c.brand_id,
        changes: { estimated_recipients: n, scheduled_at: c.scheduled_at?.toISOString() ?? null },
      });
    });
    return this.get(ctx, id);
  }

  /** Scheduled → draft, to change it before it goes. */
  async unschedule(ctx: TenantContext, id: string) {
    return this.control(ctx, id, "unschedule", async (tx, c) => {
      await this.setStatus(tx, c, { status: "draft", launched_by: null, launched_at: null });
    });
  }

  /** Stops creating messages; messages already queued still go (CMP-06). */
  async pause(ctx: TenantContext, id: string) {
    return this.control(ctx, id, "pause", async (tx, c) => {
      await this.setStatus(tx, c, { status: "paused", status_reason: "Paused by your team" });
    });
  }

  async resume(ctx: TenantContext, id: string) {
    return this.control(ctx, id, "resume", async (tx, c) => {
      const paused = await this.ports.sendingPaused(tx, ctx.orgId);
      if (paused)
        throw new AppError(
          "invalid_state_transition",
          `Sending is paused for your organization (${paused}). Contact support to review it.`,
        );
      await this.setStatus(tx, c, { status: "sending", status_reason: null });
      await enqueueJob(
        tx,
        CAMPAIGN_DISPATCH_TASK,
        { organization_id: ctx.orgId, campaign_id: id },
        { jobKey: `campaign:${id}`, maxAttempts: 5 },
      );
    });
  }

  /** Nobody else gets it: contacts not yet queued are skipped. */
  async cancel(ctx: TenantContext, id: string) {
    return this.control(ctx, id, "cancel", async (tx, c) => {
      await tx
        .updateTable("campaign_recipients")
        .set({ status: "skipped", reason: "cancelled" })
        .where("campaign_id", "=", id)
        .where("status", "in", ["pending", "held"])
        .execute();
      await this.setStatus(tx, c, { status: "cancelled", finished_at: this.clock.now() });
    });
  }

  /** Recipients of a campaign that started sending: eligible (queued) and excluded, with reasons. */
  /**
   * The campaign report (ANL-01, ANL-02): the audience snapshot, delivery and engagement counts and
   * rates, by day, by recipient domain and by link, each metric with its definition. Numbers come
   * from the messaging rollup (at most a minute behind; recomputed when older than 10 minutes).
   */
  async report(ctx: TenantContext, id: string) {
    requirePermission(ctx, "campaigns.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const c = await this.find(tx, ctx, id);
      const m = await this.ports.metrics(tx, ctx.orgId, id);
      const unsubscribed = await this.ports.unsubscribes(tx, ctx.orgId, id);
      const counts = {
        recipients: c.recipient_count,
        excluded: c.excluded_count,
        queued: c.queued_count,
        sent: m.accepted,
        delivered: m.delivered,
        deferred: m.deferred,
        bounced_hard: m.bounced_hard,
        bounced_soft: m.bounced_soft,
        complained: m.complained,
        rejected: m.rejected,
        failed: m.failed,
        unsubscribed,
        opened: c.track_opens ? m.opened : null,
        clicked: c.track_clicks ? m.clicked : null,
        clicks: c.track_clicks ? m.clicks : null,
      };
      const rates = reportRates({ ...m, unsubscribed });
      return {
        campaign: {
          id: c.id,
          name: c.name,
          status: c.status,
          subject: c.subject,
          launched_at: c.launched_at,
          sending_started_at: c.sending_started_at,
          finished_at: c.finished_at,
          track_opens: c.track_opens,
          track_clicks: c.track_clicks,
        },
        counts,
        rates: {
          ...rates,
          open_rate: c.track_opens ? rates.open_rate : null,
          click_to_open_rate: c.track_opens && c.track_clicks ? rates.click_to_open_rate : null,
          click_rate: c.track_clicks ? rates.click_rate : null,
        },
        exclusions: c.exclusions ?? {},
        exclusion_labels: EXCLUSION_REASONS,
        by_day: m.by_day,
        by_domain: m.by_domain,
        by_link: c.track_clicks ? m.by_link : [],
        ab: c.ab_test
          ? {
              test: c.ab_test,
              subject_a: c.subject,
              decide_at: c.ab_decide_at,
              winner: c.ab_winner,
              decided_at: c.ab_decided_at,
              result: c.ab_result,
              live: c.ab_winner ? null : await abVariantStats(tx, c.id, c.ab_test.metric),
            }
          : null,
        computed_at: m.computed_at,
        metrics: METRIC_CATALOGUE,
      };
    });
  }

  /** The report as CSV (ANL-04): one metric per row, then the links. */
  async reportCsv(ctx: TenantContext, id: string): Promise<{ name: string; csv: string }> {
    const r = await this.report(ctx, id);
    const line = (...v: (string | number | null)[]) => `${v.map(csvField).join(",")}\r\n`;
    let csv = line("metric", "value", "definition");
    for (const [k, v] of Object.entries(r.counts))
      csv += line(METRIC_CATALOGUE[k]?.label ?? k, v, METRIC_CATALOGUE[k]?.formula ?? "");
    for (const [k, v] of Object.entries(r.rates))
      csv += line(
        METRIC_CATALOGUE[k]?.label ?? k,
        v === null ? null : Number(v.toFixed(4)),
        METRIC_CATALOGUE[k]?.formula ?? "",
      );
    for (const [reason, n] of Object.entries(r.exclusions))
      csv += line(`Left out: ${EXCLUSION_REASONS[reason] ?? reason}`, n, "");
    if (r.by_link.length) {
      csv += line();
      csv += line("link", "clicked", "total clicks");
      for (const l of r.by_link) csv += line(String(l.url), Number(l.clicked), Number(l.clicks));
    }
    const slug = r.campaign.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60);
    return { name: `campaign-report-${slug || "campaign"}.csv`, csv };
  }

  async recipients(
    ctx: TenantContext,
    id: string,
    q: { status?: "pending" | "held" | "queued" | "excluded" | "skipped"; cursor?: string; limit: number },
  ) {
    requirePermission(ctx, "campaigns.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await this.find(tx, ctx, id);
      let query = tx
        .selectFrom("campaign_recipients as r")
        .innerJoin("contacts as c", "c.id", "r.contact_id")
        .select([
          "r.contact_id",
          "r.email",
          "r.status",
          "r.reason",
          "r.message_id",
          "r.variant",
          "c.first_name",
          "c.last_name",
        ])
        .where("r.campaign_id", "=", id);
      if (q.status) query = query.where("r.status", "=", q.status);
      if (q.cursor) query = query.where("r.contact_id", ">", q.cursor);
      const rows = await query
        .orderBy("r.contact_id")
        .limit(q.limit + 1)
        .execute();
      const page = rows.slice(0, q.limit);
      return {
        data: page,
        next_cursor: rows.length > q.limit ? page[page.length - 1]!.contact_id : null,
      };
    });
  }

  // ------------------------------------------------------------------ settings

  async getSettings(ctx: TenantContext) {
    requirePermission(ctx, "campaigns.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const s = await this.loadSettings(tx, ctx.orgId);
      return { approval_required: s.approval_required, confirm_threshold: s.confirm_threshold };
    });
  }

  async updateSettings(ctx: TenantContext, input: { approval_required: boolean; confirm_threshold: number }) {
    requirePermission(ctx, "campaigns.approve");
    requireAllBrands(ctx);
    await withTenant(this.db, ctx.orgId, async (tx) => {
      await this.loadSettings(tx, ctx.orgId);
      await tx
        .updateTable("campaign_settings")
        .set({ ...input, updated_by: ctx.userId })
        .where("organization_id", "=", ctx.orgId)
        .execute();
      await audit(tx, ctx, {
        action: "campaign_settings.updated",
        subjectType: "organization",
        subjectId: ctx.orgId,
        changes: { ...input },
      });
    });
    return this.getSettings(ctx);
  }

  // ------------------------------------------------------------------ internals

  private async check(tx: Tx, ctx: TenantContext, c: CampaignRow) {
    const blocking: ReadinessItem[] = [];
    const warnings: ReadinessItem[] = [];
    const a = c.audience;
    const settings = await this.loadSettings(tx, ctx.orgId);

    let audience: {
      included: number;
      eligible: number;
      excluded: number;
      exclusions: Record<string, number>;
    } | null = null;
    if (!a.include_lists.length && !a.include_segments.length)
      blocking.push({
        code: "no_audience",
        message: "Choose at least one list or segment to send to",
        step: "audience",
      });
    else {
      const sources = await checkSources(tx, ctx, c.brand_id, a);
      blocking.push(...sources.blocking);
      warnings.push(...sources.warnings);
      if (!sources.blocking.length) {
        const r = await resolveAudience(tx, ctx.orgId, a, this.ports);
        audience = {
          included: r.included,
          eligible: r.recipients.length,
          excluded: r.excluded.length,
          exclusions: r.exclusions,
        };
        if (r.recipients.length === 0)
          blocking.push({
            code: "empty_audience",
            message: "Nobody in the audience can receive this email",
            step: "audience",
          });
        else if (r.included >= 20 && r.recipients.length / r.included < LOW_COVERAGE)
          warnings.push({
            code: "low_consent_coverage",
            message: `Only ${Math.round((100 * r.recipients.length) / r.included)}% of the audience can receive this email`,
            step: "audience",
          });
        const prev = await tx
          .selectFrom("campaigns")
          .select((eb) => eb.fn.max("recipient_count").as("n"))
          .where("id", "<>", c.id)
          .where("recipient_count", "is not", null)
          .executeTakeFirst();
        const { dailyLimit } = await this.ports.allowance(tx, ctx.orgId);
        if (r.recipients.length > dailyLimit)
          warnings.push({
            code: "over_daily_limit",
            message: `Your organization can send ${dailyLimit.toLocaleString("en")} marketing emails a day for now, so this campaign takes about ${Math.ceil(r.recipients.length / dailyLimit)} days to go out. The limit rises by itself after a week of sending with few bounces and complaints`,
            step: "audience",
          });
        const largest = Number(prev?.n ?? 0);
        if (largest > 0 && r.recipients.length > LARGE_AUDIENCE_FACTOR * largest)
          warnings.push({
            code: "large_audience",
            message: `This audience (${r.recipients.length}) is more than twice your largest earlier campaign (${largest})`,
            step: "audience",
          });
      }
    }

    if (!c.sender_identity_id)
      blocking.push({ code: "no_sender", message: "Choose a sender address", step: "sender" });
    else
      try {
        await this.ports.usableSender(tx, ctx, c.sender_identity_id, c.brand_id);
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        blocking.push({
          code: "sender_unusable",
          message: err.code === "not_found" ? "The sender address no longer exists" : err.message,
          step: "sender",
        });
      }

    if (!c.subject.trim())
      blocking.push({ code: "no_subject", message: "Write a subject line", step: "subject" });

    const prepared = await this.ports.prepare(tx, c.brand_id, this.source(c));
    if (prepared.issues.length)
      blocking.push({
        code: "content_issues",
        message:
          prepared.issues.length === 1
            ? `Fix the problem in the content: ${prepared.issues[0]!.message}`
            : `Fix the ${prepared.issues.length} problems in the content`,
        step: "content",
      });
    if (!prepared.hasFooter)
      blocking.push({
        code: "missing_unsubscribe",
        message: "Add a footer block: it carries the unsubscribe link every marketing email needs",
        step: "content",
      });
    if (!prepared.hasAddress)
      blocking.push({
        code: "missing_postal_address",
        message: "Add the brand's postal address (Settings → Brands): marketing emails must show it",
        step: "content",
      });
    if (prepared.render) {
      const broken = (await this.storedChecks(tx, await this.links(tx, c), this.clock.now())).filter(
        (l) => l.result === "broken",
      );
      if (broken.length)
        warnings.push({
          code: "broken_links",
          message: `${broken.length === 1 ? "A link" : `${broken.length} links`} could not be reached: ${broken
            .slice(0, 3)
            .map((l) => l.url)
            .join(", ")}${broken.length > 3 ? "…" : ""}`,
          step: "content",
        });
    }

    const startAt = await this.startAt(tx, ctx.orgId, c);
    if (c.send_time === "contact_local" && !c.scheduled_at)
      blocking.push({
        code: "local_time_needs_schedule",
        message: "Choose a date and time to send at each contact's local time",
        step: "schedule",
      });
    else if (
      c.status !== "scheduled" &&
      startAt &&
      startAt.getTime() < this.clock.now().getTime() + SCHEDULE_MARGIN_MS
    )
      blocking.push({
        code: "schedule_in_past",
        message:
          c.send_time === "contact_local"
            ? "Sending at local time starts in the earliest time zone (UTC+14), up to a day before the time you chose: choose a later time"
            : "The scheduled time has passed: choose a new one",
        step: "schedule",
      });

    const paused = await this.ports.sendingPaused(tx, ctx.orgId);
    if (paused)
      blocking.push({
        code: "sending_paused",
        message: `Sending is paused for your organization: ${paused}`,
        step: "sending",
      });

    if (settings.approval_required && c.approval_status !== "approved")
      blocking.push({
        code: "approval_required",
        message:
          c.status === "in_review"
            ? "Waiting for a reviewer to approve it"
            : "Ask a reviewer to approve this campaign",
        step: "review",
      });

    if (c.ab_test) {
      if (!c.ab_test.subject_b.trim() || c.ab_test.subject_b.trim() === c.subject.trim())
        blocking.push({
          code: "ab_subject_b",
          message: "Write a subject B that differs from subject A, or turn off the A/B test",
          step: "content",
        });
      else {
        // Subject B is personalized like subject A: the same checks (variables, tags, length).
        const b = await this.ports.prepare(tx, c.brand_id, {
          ...this.source(c),
          subject: c.ab_test.subject_b,
          preheader: c.ab_test.preheader_b ?? c.preheader,
        });
        const own = b.issues.filter((i) => /^(subject|preheader)/.test(i.path));
        if (own.length)
          blocking.push({
            code: "ab_subject_b_issues",
            message: `Fix subject B: ${own[0]!.message}`,
            step: "content",
          });
      }
      if (c.ab_test.metric === "opens" && !c.track_opens)
        blocking.push({
          code: "ab_needs_tracking",
          message: "Turn on open tracking to pick the winning subject by opens",
          step: "content",
        });
      if (c.ab_test.metric === "clicks" && !c.track_clicks)
        blocking.push({
          code: "ab_needs_tracking",
          message: "Turn on click tracking to pick the winning subject by clicks",
          step: "content",
        });
      if (c.send_time === "contact_local")
        blocking.push({
          code: "ab_local_time",
          message:
            "An A/B test needs one sending time: send at the organization's time, or turn off the test",
          step: "schedule",
        });
      if (audience && audience.eligible < AB_MIN_RECIPIENTS)
        warnings.push({
          code: "ab_small_audience",
          message: `The audience is under ${AB_MIN_RECIPIENTS}: everyone gets subject A and no test runs`,
          step: "audience",
        });
    }

    if (c.tested_version !== c.content_version)
      warnings.push({
        code: "no_test_send",
        message: "Send yourself a test of the latest version",
        step: "content",
      });

    return {
      ready: blocking.length === 0,
      blocking,
      warnings,
      audience,
      confirm_threshold: settings.confirm_threshold,
      requires_typed_count: (audience?.eligible ?? 0) >= settings.confirm_threshold,
      approval_required: settings.approval_required,
      exclusion_labels: EXCLUSION_REASONS,
    };
  }

  private notReady(message: string, items: ReadinessItem[]) {
    return validation(
      message,
      items.map((b) => ({ field: b.step, code: b.code, message: b.message })),
    );
  }

  private async control(
    ctx: TenantContext,
    id: string,
    action: CampaignAction,
    fn: (tx: Tx, c: CampaignRow) => Promise<void>,
  ) {
    requirePermission(ctx, "campaigns.send");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const c = await this.find(tx, ctx, id, true);
      this.assertCan(c, action);
      await fn(tx, c);
      await audit(tx, ctx, {
        action: `campaign.${action === "unschedule" ? "unscheduled" : action === "cancel" ? "cancelled" : `${action}d`}`,
        subjectType: "campaign",
        subjectId: id,
        brandId: c.brand_id,
      });
    });
    return this.get(ctx, id);
  }

  private async setStatus(
    tx: Tx,
    c: CampaignRow,
    set: Partial<{
      status: CampaignStatus;
      status_reason: string | null;
      approval_status: "pending" | "approved" | "rejected" | null;
      submitted_by: string | null;
      approved_by: string | null;
      launched_by: string | null;
      launched_at: Date | null;
      finished_at: Date;
    }>,
  ) {
    await tx
      .updateTable("campaigns")
      .set({ ...set, version: c.version + 1 })
      .where("id", "=", c.id)
      .execute();
  }

  private async review(
    tx: Tx,
    ctx: TenantContext,
    campaignId: string,
    action: "submitted" | "approved" | "rejected" | "withdrawn",
    comment: string | null,
  ) {
    await tx
      .insertInto("campaign_reviews")
      .values({
        id: newId(),
        organization_id: ctx.orgId,
        campaign_id: campaignId,
        action,
        comment: comment?.trim() || null,
        user_id: ctx.userId,
      })
      .execute();
  }

  private assertCan(c: CampaignRow, action: CampaignAction) {
    if (!canTransition(c.status, action))
      throw new AppError("invalid_state_transition", transitionError(c.status, action));
  }

  private source(c: CampaignRow) {
    return { subject: c.subject, preheader: c.preheader, document: EmailDocument.parse(c.document) };
  }

  private name(name: string) {
    const n = name.trim();
    if (!n || n.length > 120)
      throw validation("Check the highlighted fields", [
        { field: "name", code: "invalid", message: "Use 1 to 120 characters" },
      ]);
    return n;
  }

  private normaliseAudience(a: CampaignAudience): CampaignAudience {
    const u = (ids: string[]) => [...new Set(ids)];
    return {
      include_lists: u(a.include_lists),
      include_segments: u(a.include_segments),
      exclude_lists: u(a.exclude_lists),
      exclude_segments: u(a.exclude_segments),
    };
  }

  private checkAudience(a: CampaignAudience): ErrorDetail[] {
    const errors: ErrorDetail[] = [];
    const total =
      a.include_lists.length + a.include_segments.length + a.exclude_lists.length + a.exclude_segments.length;
    if (total > MAX_SOURCES)
      errors.push({
        field: "audience",
        code: "too_many",
        message: `Use at most ${MAX_SOURCES} lists and segments`,
      });
    const both = [...a.include_lists, ...a.include_segments].filter((x) =>
      [...a.exclude_lists, ...a.exclude_segments].includes(x),
    );
    if (both.length)
      errors.push({
        field: "audience",
        code: "conflict",
        message: "A list or segment cannot be both included and excluded",
      });
    return errors;
  }

  private checkAbTest(t: AbTest): ErrorDetail[] {
    const errors: ErrorDetail[] = [];
    const [minP, maxP] = AB_LIMITS.testPercent;
    const [minW, maxW] = AB_LIMITS.waitHours;
    if (!Number.isInteger(t.test_percent) || t.test_percent < minP || t.test_percent > maxP)
      errors.push({
        field: "ab_test.test_percent",
        code: "out_of_range",
        message: `Test with ${minP}% to ${maxP}% of the audience`,
      });
    if (!Number.isInteger(t.wait_hours) || t.wait_hours < minW || t.wait_hours > maxW)
      errors.push({
        field: "ab_test.wait_hours",
        code: "out_of_range",
        message: `Wait ${minW} to ${maxW} hours before choosing the winner`,
      });
    return errors;
  }

  private checkUtm(u: CampaignUtm): ErrorDetail[] {
    const errors: ErrorDetail[] = [];
    for (const k of ["source", "medium", "campaign"] as const) {
      const v = u[k].trim();
      if (!v || v.length > 100 || !/^[\p{L}\p{N} _.\-+]+$/u.test(v))
        errors.push({
          field: `utm.${k}`,
          code: "invalid",
          message: "Use 1 to 100 letters, numbers, spaces, dots, dashes or underscores",
        });
    }
    return errors;
  }

  private async loadSettings(tx: Tx, orgId: string) {
    await tx
      .insertInto("campaign_settings")
      .values({ organization_id: orgId })
      .onConflict((oc) => oc.column("organization_id").doNothing())
      .execute();
    return tx
      .selectFrom("campaign_settings")
      .selectAll()
      .where("organization_id", "=", orgId)
      .executeTakeFirstOrThrow();
  }

  /**
   * When sending starts: the scheduled time, or for contact-local sending that clock time in the
   * furthest-ahead time zone; null to send at once.
   */
  private async startAt(tx: Tx, orgId: string, c: CampaignRow): Promise<Date | null> {
    if (!c.scheduled_at) return null;
    if (c.send_time !== "contact_local") return c.scheduled_at;
    return earliestStart(wallTime(c.scheduled_at, await organizationTimeZone(tx, orgId)));
  }

  private async find(tx: Tx, ctx: TenantContext, id: string, forUpdate = false) {
    let q = tx.selectFrom("campaigns").selectAll().where("id", "=", id);
    if (forUpdate) q = q.forUpdate();
    const c = await q.executeTakeFirst();
    if (!c) throw notFound("Campaign");
    assertBrandAccess(ctx, c.brand_id, "Campaign");
    return c;
  }
}

function hashUrl(url: string): Buffer {
  return createHash("sha256").update(url).digest();
}
