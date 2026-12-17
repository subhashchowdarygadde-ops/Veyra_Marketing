import { audit } from "../../../shared/audit.js";
import { scopeToBrands } from "../../../shared/brand-scope.js";
import { assertBrandAccess, requirePermission, type TenantContext } from "../../../shared/context.js";
import {
  isForeignKeyViolation,
  isUniqueViolation,
  withTenant,
  type Db,
  type Tx,
} from "../../../shared/db.js";
import type { Channel } from "../../../shared/db-schema.js";
import { conflict, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";

export interface TopicInput {
  brand_id: string;
  channel: Channel;
  name: string;
  description?: string | null;
  default_for_new?: boolean;
}

const COLUMNS = [
  "id",
  "brand_id",
  "channel",
  "name",
  "description",
  "default_for_new",
  "archived_at",
  "created_at",
  "updated_at",
] as const;

const MAX_TOPICS = 100;

/**
 * Subscription topics (newsletter, product news, events...). Each belongs to one brand, so a
 * preference centre shows a brand's own topics; topics of brands the caller cannot access do not exist
 * for them.
 */
export class TopicService {
  constructor(private readonly db: Db) {}

  async list(ctx: TenantContext, opts: { brand_id?: string; include_archived?: boolean } = {}) {
    requirePermission(ctx, "contacts.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let q = scopeToBrands(
        tx.selectFrom("subscription_topics").select(COLUMNS),
        "subscription_topics",
        ctx.brands,
        {
          shared: false,
        },
      );
      if (opts.brand_id) q = q.where("brand_id", "=", opts.brand_id);
      if (!opts.include_archived) q = q.where("archived_at", "is", null);
      return q.orderBy("channel").orderBy("name").execute();
    });
  }

  async create(ctx: TenantContext, input: TopicInput) {
    requirePermission(ctx, "compliance.manage");
    assertBrandAccess(ctx, input.brand_id, "Brand");
    const id = newId();
    await this.write(async () =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        await this.assertActiveBrand(tx, input.brand_id);
        const { n } = await tx
          .selectFrom("subscription_topics")
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .where("archived_at", "is", null)
          .executeTakeFirstOrThrow();
        if (Number(n) >= MAX_TOPICS)
          throw validation(`An organization can have up to ${MAX_TOPICS} active topics`, []);
        await tx
          .insertInto("subscription_topics")
          .values({
            id,
            organization_id: ctx.orgId,
            brand_id: input.brand_id,
            channel: input.channel,
            name: input.name.trim(),
            description: input.description ?? null,
            default_for_new: input.default_for_new ?? false,
          })
          .execute();
        await audit(tx, ctx, {
          action: "subscription_topic.created",
          subjectType: "subscription_topic",
          subjectId: id,
          brandId: input.brand_id,
          changes: { name: input.name, channel: input.channel },
        });
      }),
    );
    return this.get(ctx, id);
  }

  async get(ctx: TenantContext, id: string) {
    requirePermission(ctx, "contacts.read");
    return withTenant(this.db, ctx.orgId, (tx) => this.find(tx, ctx, id));
  }

  async update(
    ctx: TenantContext,
    id: string,
    input: Partial<Pick<TopicInput, "name" | "description" | "default_for_new">>,
  ) {
    requirePermission(ctx, "compliance.manage");
    await this.write(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const topic = await this.find(tx, ctx, id);
        await tx
          .updateTable("subscription_topics")
          .set({
            // Always touches updated_at, so an empty change is a valid no-op.
            updated_at: new Date(),
            ...(input.name !== undefined && { name: input.name.trim() }),
            ...(input.description !== undefined && { description: input.description }),
            ...(input.default_for_new !== undefined && { default_for_new: input.default_for_new }),
          })
          .where("id", "=", id)
          .execute();
        await audit(tx, ctx, {
          action: "subscription_topic.updated",
          subjectType: "subscription_topic",
          subjectId: id,
          brandId: topic.brand_id,
          changes: input,
        });
      }),
    );
    return this.get(ctx, id);
  }

  /** Archived topics keep their consent history but accept no new opt-ins. */
  async setArchived(ctx: TenantContext, id: string, archived: boolean) {
    requirePermission(ctx, "compliance.manage");
    await this.write(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const topic = await this.find(tx, ctx, id);
        if (!archived) await this.assertActiveBrand(tx, topic.brand_id);
        await tx
          .updateTable("subscription_topics")
          .set({ archived_at: archived ? new Date() : null })
          .where("id", "=", id)
          .execute();
        await audit(tx, ctx, {
          action: archived ? "subscription_topic.archived" : "subscription_topic.restored",
          subjectType: "subscription_topic",
          subjectId: id,
          brandId: topic.brand_id,
        });
      }),
    );
    return this.get(ctx, id);
  }

  private async find(tx: Tx, ctx: TenantContext, id: string) {
    const topic = await tx
      .selectFrom("subscription_topics")
      .select(COLUMNS)
      .where("id", "=", id)
      .executeTakeFirst();
    if (!topic) throw notFound("Subscription topic");
    assertBrandAccess(ctx, topic.brand_id, "Subscription topic");
    return topic;
  }

  private async assertActiveBrand(tx: Tx, brandId: string) {
    const brand = await tx
      .selectFrom("brands")
      .select(["archived_at"])
      .where("id", "=", brandId)
      .executeTakeFirst();
    if (!brand) throw notFound("Brand");
    if (brand.archived_at)
      throw validation("The brand is archived", [
        { field: "brand_id", code: "archived", message: "Restore the brand first" },
      ]);
  }

  private async write<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict("This brand already has a topic with this name", [
          { field: "name", code: "taken", message: "Choose another name" },
        ]);
      if (isForeignKeyViolation(err)) throw notFound("Brand");
      throw err;
    }
  }
}
