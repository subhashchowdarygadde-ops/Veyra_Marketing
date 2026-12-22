import { sql } from "kysely";
import { audit } from "../../../shared/audit.js";
import type { Clock } from "../../../shared/clock.js";
import type { TenantContext } from "../../../shared/context.js";
import { withTenant, withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, conflict, forbidden, validation } from "../../../shared/errors.js";

/** Days between closing an organization and deleting its data, during which an owner can cancel. */
export const CLOSURE_GRACE_DAYS = 30;
const DAY = 86_400_000;

/**
 * What closure needs from the platform module: deleting the organization's stored files (wired in
 * the composition root, so neither module imports the other). Returns how many objects were deleted.
 */
export type OrganizationFilePurge = (orgId: string) => Promise<number>;

export interface ClosureView {
  status: "active" | "suspended" | "closed";
  closure: { requested_at: Date; purge_after: Date; grace_days: number } | null;
}

/**
 * Organization closure (launch readiness C3; DPA "return or deletion"). An owner closes the
 * organization: it stops working at once (members keep only the closure notice, API keys stop,
 * nothing is sent or published) and after the grace period every row and stored file of the
 * organization is deleted by the worker. An owner can cancel during the grace period. A closure record
 * without personal data remains as evidence of the deletion.
 */
export class ClosureService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly graceDays = CLOSURE_GRACE_DAYS,
  ) {}

  async get(ctx: TenantContext): Promise<ClosureView> {
    return withTenant(this.db, ctx.orgId, async (tx) => this.view(tx));
  }

  /**
   * Owner only. `confirmPassword` re-checks the owner's password (identity module, through the
   * composition root); it runs after the owner check, so others learn nothing about the password.
   */
  async request(
    ctx: TenantContext,
    input: { confirm_slug: string },
    confirmPassword: () => Promise<void>,
  ): Promise<ClosureView> {
    await withTenant(this.db, ctx.orgId, (tx) => this.requireOwner(tx, ctx));
    await confirmPassword();
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await this.requireOwner(tx, ctx);
      const org = await tx.selectFrom("organizations").select(["slug", "status"]).executeTakeFirstOrThrow();
      if (org.status === "closed") throw conflict("The organization is already closed");
      if (input.confirm_slug !== org.slug)
        throw validation("Type the organization's address to confirm", [
          { field: "confirm_slug", code: "mismatch", message: `Type ${org.slug} to confirm` },
        ]);
      const now = this.clock.now();
      const purgeAfter = new Date(now.getTime() + this.graceDays * DAY);
      await tx.deleteFrom("organization_closures").where("organization_id", "=", ctx.orgId).execute();
      await tx
        .insertInto("organization_closures")
        .values({
          organization_id: ctx.orgId,
          requested_by: ctx.userId,
          requested_at: now,
          purge_after: purgeAfter,
        })
        .execute();
      await tx.updateTable("organizations").set({ status: "closed" }).execute();
      await audit(tx, ctx, {
        action: "organization.closure_requested",
        subjectType: "organization",
        subjectId: ctx.orgId,
        changes: { purge_after: purgeAfter.toISOString() },
      });
      return this.view(tx);
    });
  }

  /** Owner only, during the grace period: the organization works again as before. */
  async cancel(ctx: TenantContext): Promise<ClosureView> {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await this.requireOwner(tx, ctx);
      const closure = await tx.selectFrom("organization_closures").select(["purged_at"]).executeTakeFirst();
      if (!closure || closure.purged_at) throw conflict("The organization is not being closed");
      await tx.deleteFrom("organization_closures").execute();
      await tx.updateTable("organizations").set({ status: "active" }).execute();
      await audit(tx, ctx, {
        action: "organization.closure_cancelled",
        subjectType: "organization",
        subjectId: ctx.orgId,
        changes: {},
      });
      return this.view(tx);
    });
  }

  /**
   * Worker sweep: deletes the files and then every row of each organization whose grace period has
   * ended. Files go first, so a failure leaves the rows (and the sweep retries) rather than orphaned
   * files. Returns the organizations deleted.
   */
  async purgeDue(purgeFiles: OrganizationFilePurge, limit = 10): Promise<string[]> {
    const now = this.clock.now();
    const due = await withoutTenant(this.db, async (tx) => {
      const { rows } = await sql<{
        organization_id: string;
      }>`SELECT organization_id FROM app_due_organization_closures(${now}, ${limit})`.execute(tx);
      return rows.map((r) => r.organization_id);
    });
    const done: string[] = [];
    for (const orgId of due) {
      const files = await purgeFiles(orgId);
      await withoutTenant(this.db, async (tx) => {
        await sql`SELECT app_purge_organization(${orgId}, ${now})`.execute(tx);
      });
      await withTenant(this.db, orgId, (tx) =>
        tx.updateTable("organization_closures").set({ deleted_files: files }).execute(),
      );
      done.push(orgId);
    }
    return done;
  }

  private async view(tx: Tx): Promise<ClosureView> {
    const org = await tx.selectFrom("organizations").select("status").executeTakeFirstOrThrow();
    const c = await tx
      .selectFrom("organization_closures")
      .select(["requested_at", "purge_after"])
      .where("purged_at", "is", null)
      .executeTakeFirst();
    return {
      status: org.status,
      closure: c
        ? { requested_at: c.requested_at, purge_after: c.purge_after, grace_days: this.graceDays }
        : null,
    };
  }

  private async requireOwner(tx: Tx, ctx: TenantContext) {
    if (ctx.actor.type !== "user" || !ctx.memberId)
      throw new AppError("forbidden", "Only an owner, signed in, can close or reopen the organization");
    const role = await tx
      .selectFrom("organization_members as m")
      .innerJoin("roles as r", "r.id", "m.role_id")
      .select("r.system_key")
      .where("m.id", "=", ctx.memberId)
      .where("m.status", "=", "active")
      .executeTakeFirst();
    if (role?.system_key !== "owner") throw forbidden("Only an owner can close or reopen the organization");
  }
}
