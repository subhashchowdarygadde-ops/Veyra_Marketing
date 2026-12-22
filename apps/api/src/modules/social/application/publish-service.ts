import { audit } from "../../../shared/audit.js";
import type { Clock } from "../../../shared/clock.js";
import {
  assertBrandAccess,
  requirePermission,
  systemContext,
  type TenantContext,
} from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, notFound } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueJob } from "../../../shared/jobs.js";
import {
  boundedResponse,
  overallStatus,
  type ConnectionStatus,
  type PublishResult,
  type SocialPublisher,
} from "../domain/publishing.js";
import { NETWORK_KEYS, NETWORKS, type Network } from "../domain/rules.js";

export const SOCIAL_PUBLISH_TASK = "social:publish";

const PUBLICATION_COLUMNS = [
  "network",
  "status",
  "provider",
  "provider_post_id",
  "provider_url",
  "provider_response",
  "error_code",
  "error_message",
  "attempts",
  "scheduled_at",
  "published_at",
  "updated_at",
] as const;

/**
 * Publishing approved social posts through provider adapters (launch readiness). Lifecycle per post:
 * draft → (review) → approved → scheduled → publishing → published, partially published or failed.
 * A network counts as published only when its provider confirmed it with an id; the provider's
 * answer and any error are kept. With no adapter for a network, or no connected account, nothing can
 * be scheduled for it and the author is told why.
 */
export class PublishService {
  private readonly publishers: Map<Network, SocialPublisher>;

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    publishers: SocialPublisher[],
    private readonly mediaUrl: (fileId: string) => string,
  ) {
    this.publishers = new Map(publishers.map((p) => [p.network, p]));
  }

  /** Each network's connection for this organization, as the screens show it. */
  async connections(ctx: TenantContext) {
    requirePermission(ctx, "social.read");
    return Promise.all(
      NETWORK_KEYS.map(async (network) => {
        const publisher = this.publishers.get(network);
        const status: ConnectionStatus = publisher ? await publisher.connection(ctx.orgId) : "not_configured";
        return {
          network,
          label: NETWORKS[network].label,
          provider: publisher?.provider ?? null,
          status,
          message: message(NETWORKS[network].label, status),
        };
      }),
    );
  }

  async publications(ctx: TenantContext, postId: string) {
    requirePermission(ctx, "social.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await this.post(tx, ctx, postId);
      return tx
        .selectFrom("social_publications")
        .select(PUBLICATION_COLUMNS)
        .where("post_id", "=", postId)
        .orderBy("network")
        .execute();
    });
  }

  /** Approved → scheduled at the post's time, on every network it is for. */
  async schedule(ctx: TenantContext, postId: string) {
    requirePermission(ctx, "social.publish");
    const statuses = new Map((await this.connections(ctx)).map((c) => [c.network, c]));
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const p = await this.post(tx, ctx, postId, true);
      if (p.status !== "approved")
        throw new AppError("invalid_state_transition", "Only approved posts can be scheduled");
      if (p.publish_status)
        throw new AppError("invalid_state_transition", "This post is already scheduled or published");
      if (!p.scheduled_at || p.scheduled_at.getTime() < this.clock.now().getTime() - 60_000)
        throw new AppError("validation_failed", "Choose a time in the future first", [
          { field: "scheduled_at", code: "invalid", message: "Choose a time in the future" },
        ]);
      const missing = (p.networks as Network[]).filter((n) => statuses.get(n)?.status !== "connected");
      if (missing.length)
        throw new AppError(
          "provider_not_connected",
          `Publishing is not available: ${missing.map((n) => NETWORKS[n].label).join(", ")} ${
            missing.length === 1 ? "is" : "are"
          } not connected`,
          missing.map((n) => ({
            field: `networks.${n}`,
            code: statuses.get(n)!.status,
            message: statuses.get(n)!.message,
          })),
        );
      await tx
        .insertInto("social_publications")
        .values(
          (p.networks as Network[]).map((network) => ({
            id: newId(),
            organization_id: ctx.orgId,
            post_id: postId,
            network,
            status: "scheduled" as const,
            provider: this.publishers.get(network)!.provider,
            scheduled_at: p.scheduled_at!,
          })),
        )
        .execute();
      await tx
        .updateTable("social_posts")
        .set({ publish_status: "scheduled" })
        .where("id", "=", postId)
        .execute();
      await enqueueJob(
        tx,
        SOCIAL_PUBLISH_TASK,
        { organization_id: ctx.orgId, post_id: postId },
        { jobKey: `social:${postId}`, runAt: p.scheduled_at!, maxAttempts: 3 },
      );
      await audit(tx, ctx, {
        action: "social_post.scheduled",
        subjectType: "social_post",
        subjectId: postId,
        brandId: p.brand_id,
        changes: { networks: p.networks, scheduled_at: p.scheduled_at },
      });
    });
    return this.publications(ctx, postId);
  }

  /** Scheduled → approved again (before publishing starts). */
  async unschedule(ctx: TenantContext, postId: string) {
    requirePermission(ctx, "social.publish");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const p = await this.post(tx, ctx, postId, true);
      if (p.publish_status !== "scheduled")
        throw new AppError("invalid_state_transition", "Only scheduled posts can be unscheduled");
      await tx.deleteFrom("social_publications").where("post_id", "=", postId).execute();
      await tx.updateTable("social_posts").set({ publish_status: null }).where("id", "=", postId).execute();
      await audit(tx, ctx, {
        action: "social_post.unscheduled",
        subjectType: "social_post",
        subjectId: postId,
        brandId: p.brand_id,
      });
    });
  }

  /**
   * The worker's step (social:publish): publishes each scheduled network once. A network left in
   * "publishing" by an interrupted run is marked failed, never published again blindly: the
   * provider may have posted it, so the author checks the network before trying again.
   */
  async run(orgId: string, postId: string): Promise<string> {
    const due = await withTenant(this.db, orgId, async (tx) => {
      const p = await tx
        .selectFrom("social_posts")
        .select(["id", "brand_id", "body", "link_url", "media_file_ids", "publish_status"])
        .where("id", "=", postId)
        .forUpdate()
        .executeTakeFirst();
      if (!p || !p.publish_status || !["scheduled", "publishing"].includes(p.publish_status)) return null;
      // A closed organization (waiting for deletion) publishes nothing.
      const org = await tx.selectFrom("organizations").select("status").executeTakeFirst();
      if (org?.status === "closed") return null;
      await tx
        .updateTable("social_publications")
        .set({
          status: "failed",
          error_code: "interrupted",
          error_message: "Publishing was interrupted. Check the network before scheduling it again.",
        })
        .where("post_id", "=", postId)
        .where("status", "=", "publishing")
        .execute();
      const rows = await tx
        .selectFrom("social_publications")
        .select(["id", "network"])
        .where("post_id", "=", postId)
        .where("status", "=", "scheduled")
        .where("scheduled_at", "<=", this.clock.now())
        .execute();
      if (rows.length) {
        await tx
          .updateTable("social_publications")
          .set((eb) => ({ status: "publishing", attempts: eb("attempts", "+", 1) }))
          .where(
            "id",
            "in",
            rows.map((r) => r.id),
          )
          .execute();
        await tx
          .updateTable("social_posts")
          .set({ publish_status: "publishing" })
          .where("id", "=", postId)
          .execute();
      }
      return { post: p, rows };
    });
    if (!due) return "skipped";

    for (const row of due.rows) {
      const publisher = this.publishers.get(row.network);
      let result: PublishResult;
      if (!publisher || (await publisher.connection(orgId)) !== "connected")
        result = {
          ok: false,
          code: "not_connected",
          message: `${NETWORKS[row.network].label} is not connected: connect it and schedule the post again`,
        };
      else
        try {
          result = await publisher.publish({
            organizationId: orgId,
            postId,
            network: row.network,
            body: due.post.body,
            linkUrl: due.post.link_url,
            mediaUrls: due.post.media_file_ids.map((id) => this.mediaUrl(id)),
          });
        } catch (err) {
          result = {
            ok: false,
            code: "provider_error",
            message:
              `The provider could not be reached: ${err instanceof Error ? err.message : "unknown error"}`.slice(
                0,
                1000,
              ),
          };
        }
      await withTenant(this.db, orgId, (tx) =>
        tx
          .updateTable("social_publications")
          .set(
            result.ok
              ? {
                  status: "published",
                  provider_post_id: result.providerPostId.slice(0, 200),
                  provider_url: result.url?.slice(0, 2000) ?? null,
                  provider_response: boundedResponse(result.response),
                  published_at: this.clock.now(),
                  error_code: null,
                  error_message: null,
                }
              : {
                  status: "failed",
                  provider_response: boundedResponse(result.response),
                  error_code: result.code.slice(0, 80),
                  error_message: result.message.slice(0, 1000),
                },
          )
          .where("id", "=", row.id)
          .execute(),
      );
    }

    return withTenant(this.db, orgId, async (tx) => {
      const all = await tx
        .selectFrom("social_publications")
        .select("status")
        .where("post_id", "=", postId)
        .execute();
      const status = overallStatus(all.map((a) => a.status));
      await tx.updateTable("social_posts").set({ publish_status: status }).where("id", "=", postId).execute();
      if (status !== "scheduled" && status !== "publishing")
        await audit(tx, systemContext(orgId, newId()), {
          action: `social_post.${status}`,
          subjectType: "social_post",
          subjectId: postId,
          brandId: due.post.brand_id,
          changes: { networks: all.length },
        });
      return status;
    });
  }

  private async post(tx: Tx, ctx: TenantContext, id: string, forUpdate = false) {
    let q = tx
      .selectFrom("social_posts")
      .select(["id", "brand_id", "status", "networks", "scheduled_at", "publish_status"])
      .where("id", "=", id);
    if (forUpdate) q = q.forUpdate();
    const p = await q.executeTakeFirst();
    if (!p) throw notFound("Post");
    assertBrandAccess(ctx, p.brand_id, "Post");
    return p;
  }
}

function message(label: string, status: ConnectionStatus): string {
  switch (status) {
    case "connected":
      return `${label} is connected: approved posts can be scheduled.`;
    case "disconnected":
      return `${label} was connected but is not any more: connect it again to publish.`;
    default:
      return `${label} publishing is not available yet. Posts can be written, reviewed and planned, but are not posted.`;
  }
}
