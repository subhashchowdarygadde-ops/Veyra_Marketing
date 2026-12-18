import { audit } from "../../../shared/audit.js";
import { scopeToBrands } from "../../../shared/brand-scope.js";
import {
  assertBrandAccess,
  requireAllBrands,
  requirePermission,
  type TenantContext,
} from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, conflict, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { domainOf } from "../domain/domains.js";

const MAX_SENDERS = 200;
const EMAIL = /^[^\s@"<>]+@[^\s@"<>]+\.[^\s@"<>]+$/;

const COLUMNS = [
  "sender_identities.id",
  "sender_identities.brand_id",
  "sender_identities.sending_domain_id",
  "sender_identities.from_name",
  "sender_identities.from_email",
  "sender_identities.reply_to",
  "sender_identities.archived_at",
  "sender_identities.created_at",
  "sender_identities.updated_at",
  "sending_domains.domain",
  "sending_domains.status as domain_status",
] as const;

export interface SenderInput {
  from_name: string;
  from_email: string;
  reply_to?: string | null;
  /** Null: every brand may use it. */
  brand_id: string | null;
}

/**
 * Sender identities (messaging module, EML-05): the From name and address emails go out with. The
 * address must be at one of the organization's sending domains; sending also needs that domain to be
 * verified. A sender is shared or belongs to one brand.
 */
export class SenderService {
  constructor(private readonly db: Db) {}

  async list(ctx: TenantContext, q: { brand_id?: string; include_archived?: boolean } = {}) {
    requirePermission(ctx, "content.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let query = scopeToBrands(this.base(tx), "sender_identities", ctx.brands);
      if (q.brand_id)
        query = query.where((eb) =>
          eb.or([
            eb("sender_identities.brand_id", "=", q.brand_id!),
            eb("sender_identities.brand_id", "is", null),
          ]),
        );
      if (!q.include_archived) query = query.where("sender_identities.archived_at", "is", null);
      return query.orderBy("sender_identities.from_email").limit(MAX_SENDERS).execute();
    });
  }

  async create(ctx: TenantContext, input: SenderInput) {
    requirePermission(ctx, "channels.manage");
    if (input.brand_id === null) requireAllBrands(ctx);
    else assertBrandAccess(ctx, input.brand_id, "Brand");
    const id = newId();
    await this.write(async () =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const { n } = await tx
          .selectFrom("sender_identities")
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .where("archived_at", "is", null)
          .executeTakeFirstOrThrow();
        if (Number(n) >= MAX_SENDERS)
          throw new AppError("limit_exceeded", `An organization can have ${MAX_SENDERS} sender addresses`);
        const clean = await this.validate(tx, input);
        await tx
          .insertInto("sender_identities")
          .values({ id, organization_id: ctx.orgId, ...clean, created_by: ctx.userId })
          .execute();
        await audit(tx, ctx, {
          action: "sender_identity.created",
          subjectType: "sender_identity",
          subjectId: id,
          brandId: input.brand_id,
          changes: { from_name: clean.from_name, from_email: clean.from_email, reply_to: clean.reply_to },
        });
      }),
    );
    return this.get(ctx, id);
  }

  async update(ctx: TenantContext, id: string, input: Partial<Omit<SenderInput, "brand_id">>) {
    requirePermission(ctx, "channels.manage");
    await this.write(async () =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const current = await this.find(tx, ctx, id);
        const clean = await this.validate(tx, {
          from_name: input.from_name ?? current.from_name,
          from_email: input.from_email ?? current.from_email,
          reply_to: input.reply_to === undefined ? current.reply_to : input.reply_to,
          brand_id: current.brand_id,
        });
        await tx.updateTable("sender_identities").set(clean).where("id", "=", id).execute();
        await audit(tx, ctx, {
          action: "sender_identity.updated",
          subjectType: "sender_identity",
          subjectId: id,
          brandId: current.brand_id,
          changes: { from_name: clean.from_name, from_email: clean.from_email, reply_to: clean.reply_to },
        });
      }),
    );
    return this.get(ctx, id);
  }

  async archive(ctx: TenantContext, id: string, archived: boolean) {
    requirePermission(ctx, "channels.manage");
    await this.write(async () =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const s = await this.find(tx, ctx, id);
        await tx
          .updateTable("sender_identities")
          .set({ archived_at: archived ? new Date() : null })
          .where("id", "=", id)
          .execute();
        await audit(tx, ctx, {
          action: archived ? "sender_identity.archived" : "sender_identity.restored",
          subjectType: "sender_identity",
          subjectId: id,
          brandId: s.brand_id,
        });
      }),
    );
    return this.get(ctx, id);
  }

  async get(ctx: TenantContext, id: string) {
    requirePermission(ctx, "content.read");
    return withTenant(this.db, ctx.orgId, (tx) => this.find(tx, ctx, id));
  }

  /** For the messaging pipeline: an active sender the caller may use, with its domain's status. */
  async findUsable(tx: Tx, ctx: TenantContext, id: string, brandId: string) {
    const s = await this.find(tx, ctx, id);
    if (s.archived_at) throw validation("This sender address is archived");
    if (s.brand_id !== null && s.brand_id !== brandId)
      throw validation("This sender address belongs to another brand");
    if (s.domain_status !== "verified")
      throw validation(`Verify the domain ${s.domain} before sending from it`);
    return s;
  }

  private base(tx: Tx) {
    return tx
      .selectFrom("sender_identities")
      .innerJoin("sending_domains", "sending_domains.id", "sender_identities.sending_domain_id")
      .select(COLUMNS);
  }

  private async find(tx: Tx, ctx: TenantContext, id: string) {
    const s = await this.base(tx).where("sender_identities.id", "=", id).executeTakeFirst();
    if (!s) throw notFound("Sender address");
    assertBrandAccess(ctx, s.brand_id, "Sender address");
    return s;
  }

  private async validate(tx: Tx, input: SenderInput) {
    const from_name = input.from_name.trim().replace(/[\r\n"<>]/g, "");
    const from_email = input.from_email.trim().toLowerCase();
    const reply_to = input.reply_to?.trim().toLowerCase() || null;
    const errors = [];
    if (!from_name) errors.push({ field: "from_name", code: "required", message: "Enter a name" });
    if (!EMAIL.test(from_email))
      errors.push({ field: "from_email", code: "invalid", message: "Enter an email address" });
    if (reply_to && !EMAIL.test(reply_to))
      errors.push({ field: "reply_to", code: "invalid", message: "Enter an email address" });
    if (errors.length) throw validation("Check the highlighted fields", errors);
    const domain = await tx
      .selectFrom("sending_domains")
      .select("id")
      .where("domain", "=", domainOf(from_email))
      .executeTakeFirst();
    if (!domain)
      throw validation("Check the highlighted fields", [
        {
          field: "from_email",
          code: "unknown_domain",
          message: `Add ${domainOf(from_email)} as a sending domain first`,
        },
      ]);
    return { from_name, from_email, reply_to, brand_id: input.brand_id, sending_domain_id: domain.id };
  }

  private async write<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict("This sender address already exists", [
          { field: "from_email", code: "duplicate", message: "Already exists" },
        ]);
      throw err;
    }
  }
}
