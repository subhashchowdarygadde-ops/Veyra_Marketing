import { audit } from "../../../shared/audit.js";
import { scopeToBrands } from "../../../shared/brand-scope.js";
import { assertBrandAccess, requirePermission, type TenantContext } from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, conflict, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import type { Clock } from "../../../shared/clock.js";
import { checkPost, type Network } from "../domain/rules.js";

export type PostStatus = "draft" | "in_review" | "approved" | "archived";

export interface PostInput {
  brand_id: string;
  networks: Network[];
  body?: string;
  media_file_ids?: string[];
  link_url?: string | null;
  scheduled_at?: Date | null;
}

const COLUMNS = [
  "id",
  "brand_id",
  "networks",
  "body",
  "media_file_ids",
  "link_url",
  "scheduled_at",
  "status",
  "issue_count",
  "review_note",
  "submitted_by",
  "submitted_at",
  "approved_by",
  "approved_at",
  "publish_status",
  "version",
  "created_at",
  "updated_at",
] as const;
const MAX_POSTS = 5000;

/**
 * Social posts (SOC-01): drafts written once for several networks, checked against each network's
 * rules, sent for review and approved by someone allowed to publish, on a calendar. Publishing is
 * PublishService's (provider adapters, per network): a post that is scheduled, publishing or
 * published cannot be edited, sent back or archived here.
 */
export class PostService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /** Posts in a time window (the calendar) or without a time (unscheduled drafts). */
  async list(ctx: TenantContext, q: { from?: Date; to?: Date; brand_id?: string; status?: PostStatus } = {}) {
    requirePermission(ctx, "social.read");
    if (q.brand_id) assertBrandAccess(ctx, q.brand_id, "Brand");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let query = scopeToBrands(tx.selectFrom("social_posts").select(COLUMNS), "social_posts", ctx.brands, {
        shared: false,
      });
      if (q.brand_id) query = query.where("brand_id", "=", q.brand_id);
      query = q.status ? query.where("status", "=", q.status) : query.where("status", "<>", "archived");
      if (q.from && q.to)
        query = query.where((eb) =>
          eb.or([
            eb.and([eb("scheduled_at", ">=", q.from!), eb("scheduled_at", "<", q.to!)]),
            eb("scheduled_at", "is", null),
          ]),
        );
      const rows = await query
        .orderBy("scheduled_at", "asc")
        .orderBy("created_at", "desc")
        .limit(1000)
        .execute();
      return rows;
    });
  }

  async get(ctx: TenantContext, id: string) {
    requirePermission(ctx, "social.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const p = await this.find(tx, ctx, id);
      return { ...p, issues: await this.issues(tx, p) };
    });
  }

  async create(ctx: TenantContext, input: PostInput) {
    requirePermission(ctx, "social.write");
    assertBrandAccess(ctx, input.brand_id, "Brand");
    const id = newId();
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const brand = await tx
        .selectFrom("brands")
        .select("archived_at")
        .where("id", "=", input.brand_id)
        .executeTakeFirst();
      if (!brand || brand.archived_at)
        throw validation("Check the brand", [
          { field: "brand_id", code: "invalid", message: "Choose an active brand" },
        ]);
      const { n } = await tx
        .selectFrom("social_posts")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .executeTakeFirstOrThrow();
      if (Number(n) >= MAX_POSTS) throw new AppError("limit_exceeded", `At most ${MAX_POSTS} posts`);
      const media = await this.media(tx, input.brand_id, input.media_file_ids ?? []);
      const content = {
        networks: [...new Set(input.networks)],
        body: input.body ?? "",
        media,
        link_url: input.link_url ?? null,
      };
      await tx
        .insertInto("social_posts")
        .values({
          id,
          organization_id: ctx.orgId,
          brand_id: input.brand_id,
          networks: content.networks,
          body: content.body,
          media_file_ids: media.map((m) => m.id),
          link_url: content.link_url,
          scheduled_at: this.when(input.scheduled_at),
          issue_count: checkPost(content).length,
          created_by: ctx.userId,
          updated_by: ctx.userId,
        })
        .execute();
      await audit(tx, ctx, {
        action: "social_post.created",
        subjectType: "social_post",
        subjectId: id,
        brandId: input.brand_id,
        changes: { networks: content.networks },
      });
    });
    return this.get(ctx, id);
  }

  /** Editing a post under review or approved sends it back to draft: what was approved changed. */
  async update(
    ctx: TenantContext,
    id: string,
    input: Partial<Omit<PostInput, "brand_id">> & { version?: number },
  ) {
    requirePermission(ctx, "social.write");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const p = await this.find(tx, ctx, id, true);
      if (p.status === "archived")
        throw new AppError("invalid_state_transition", "Restore the post before editing it");
      lockedByPublishing(p.publish_status);
      if (input.version !== undefined && input.version !== p.version)
        throw conflict("Someone else changed this post. Reload to see their changes.");
      const media =
        input.media_file_ids !== undefined
          ? await this.media(tx, p.brand_id, input.media_file_ids)
          : await this.media(tx, p.brand_id, p.media_file_ids);
      const content = {
        networks: input.networks ? [...new Set(input.networks)] : (p.networks as Network[]),
        body: input.body ?? p.body,
        media,
        link_url: input.link_url !== undefined ? input.link_url : p.link_url,
      };
      const backToDraft = p.status !== "draft";
      await tx
        .updateTable("social_posts")
        .set({
          networks: content.networks,
          body: content.body,
          media_file_ids: media.map((m) => m.id),
          link_url: content.link_url,
          ...(input.scheduled_at !== undefined ? { scheduled_at: this.when(input.scheduled_at) } : {}),
          issue_count: checkPost(content).length,
          version: p.version + 1,
          updated_by: ctx.userId,
          ...(backToDraft ? { status: "draft" as const, approved_at: null, approved_by: null } : {}),
        })
        .where("id", "=", id)
        .execute();
      await audit(tx, ctx, {
        action: "social_post.updated",
        subjectType: "social_post",
        subjectId: id,
        brandId: p.brand_id,
        changes: {
          ...(backToDraft ? { status: "draft" } : {}),
          fields: Object.keys(input).filter((k) => k !== "version"),
        },
      });
    });
    return this.get(ctx, id);
  }

  /** Draft → in review. Refused while the post breaks a network's rules. */
  async submit(ctx: TenantContext, id: string) {
    requirePermission(ctx, "social.write");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const p = await this.find(tx, ctx, id, true);
      if (p.status !== "draft")
        throw new AppError("invalid_state_transition", "Only drafts can be sent for review");
      const issues = await this.issues(tx, p);
      if (issues.length) throw validation("Fix the post first", issues);
      await tx
        .updateTable("social_posts")
        .set({
          status: "in_review",
          submitted_by: ctx.userId,
          submitted_at: this.clock.now(),
          review_note: null,
        })
        .where("id", "=", id)
        .execute();
      await audit(tx, ctx, {
        action: "social_post.submitted",
        subjectType: "social_post",
        subjectId: id,
        brandId: p.brand_id,
      });
    });
    return this.get(ctx, id);
  }

  /** In review → approved, by someone allowed to publish other than the author (four eyes). */
  async approve(ctx: TenantContext, id: string) {
    requirePermission(ctx, "social.publish");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const p = await this.find(tx, ctx, id, true);
      if (p.status !== "in_review")
        throw new AppError("invalid_state_transition", "Only posts in review can be approved");
      if (p.submitted_by && p.submitted_by === ctx.userId)
        throw new AppError(
          "forbidden",
          "Someone other than the person who sent it for review must approve it",
        );
      const issues = await this.issues(tx, p);
      if (issues.length) throw validation("The post no longer meets the networks' rules", issues);
      await tx
        .updateTable("social_posts")
        .set({ status: "approved", approved_by: ctx.userId, approved_at: this.clock.now() })
        .where("id", "=", id)
        .execute();
      await audit(tx, ctx, {
        action: "social_post.approved",
        subjectType: "social_post",
        subjectId: id,
        brandId: p.brand_id,
      });
    });
    return this.get(ctx, id);
  }

  /** In review → draft with a note for the author. */
  async requestChanges(ctx: TenantContext, id: string, note: string) {
    requirePermission(ctx, "social.publish");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const p = await this.find(tx, ctx, id, true);
      if (p.status !== "in_review")
        throw new AppError("invalid_state_transition", "Only posts in review can be sent back");
      await tx
        .updateTable("social_posts")
        .set({ status: "draft", review_note: note.trim() })
        .where("id", "=", id)
        .execute();
      await audit(tx, ctx, {
        action: "social_post.changes_requested",
        subjectType: "social_post",
        subjectId: id,
        brandId: p.brand_id,
        changes: { note },
      });
    });
    return this.get(ctx, id);
  }

  async archive(ctx: TenantContext, id: string) {
    return this.setArchived(ctx, id, true);
  }

  async restore(ctx: TenantContext, id: string) {
    return this.setArchived(ctx, id, false);
  }

  // ------------------------------------------------------------------ helpers

  private async setArchived(ctx: TenantContext, id: string, archived: boolean) {
    requirePermission(ctx, "social.write");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const p = await this.find(tx, ctx, id, true);
      if (archived === (p.status === "archived")) return;
      lockedByPublishing(p.publish_status);
      await tx
        .updateTable("social_posts")
        .set({ status: archived ? "archived" : "draft", approved_at: null, approved_by: null })
        .where("id", "=", id)
        .execute();
      await audit(tx, ctx, {
        action: archived ? "social_post.archived" : "social_post.restored",
        subjectType: "social_post",
        subjectId: id,
        brandId: p.brand_id,
      });
    });
    return this.get(ctx, id);
  }

  private async issues(
    tx: Tx,
    p: {
      brand_id: string;
      networks: string[];
      body: string;
      media_file_ids: string[];
      link_url: string | null;
    },
  ) {
    const media = await this.media(tx, p.brand_id, p.media_file_ids, false);
    const missing = p.media_file_ids.length - media.length;
    return [
      ...checkPost({ networks: p.networks as Network[], body: p.body, media, link_url: p.link_url }),
      ...(missing > 0
        ? [{ field: "media", code: "invalid", message: "An image of this post was deleted" }]
        : []),
    ];
  }

  /** Uploaded asset files of the post's brand (or shared), in the order given. */
  private async media(tx: Tx, brandId: string, ids: string[], strict = true) {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    const rows = await tx
      .selectFrom("files")
      .select(["id", "mime_type", "brand_id"])
      .where("id", "in", unique)
      .where("purpose", "=", "asset")
      .where("status", "=", "uploaded")
      .execute();
    const ok = rows.filter((r) => r.brand_id === null || r.brand_id === brandId);
    if (strict && ok.length !== unique.length)
      throw validation("Check the images", [
        { field: "media_file_ids", code: "invalid", message: "Use uploaded images of this post's brand" },
      ]);
    return unique.flatMap((id) =>
      ok.filter((r) => r.id === id).map((r) => ({ id: r.id, mime_type: r.mime_type })),
    );
  }

  private when(d: Date | null | undefined) {
    if (!d) return null;
    if (d.getTime() < this.clock.now().getTime() - 60_000)
      throw validation("Check the time", [
        { field: "scheduled_at", code: "invalid", message: "Choose a time in the future" },
      ]);
    return d;
  }

  private async find(tx: Tx, ctx: TenantContext, id: string, forUpdate = false) {
    let q = tx.selectFrom("social_posts").select(COLUMNS).where("id", "=", id);
    if (forUpdate) q = q.forUpdate();
    const p = await q.executeTakeFirst();
    if (!p) throw notFound("Post");
    assertBrandAccess(ctx, p.brand_id, "Post");
    return p;
  }
}

/** Scheduled and published posts change only through publishing (unschedule first). */
function lockedByPublishing(status: string | null) {
  if (status === "scheduled" || status === "publishing")
    throw new AppError("invalid_state_transition", "Unschedule the post before changing it");
  if (status === "published" || status === "partially_published")
    throw new AppError("invalid_state_transition", "A published post cannot be changed here");
}
