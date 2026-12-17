import { sql } from "kysely";
import { requirePermission, type TenantContext } from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError } from "../../../shared/errors.js";
import type { Clock } from "../../../shared/clock.js";
import { PLANS, periodStart, planLimits, type LimitKey, type PlanLimitsMap } from "../domain/plans.js";

/**
 * Entitlements and usage metering. Implements the organization module's PlanLimits port (wired in
 * app.ts), so the organization module never imports this module.
 */
export class EntitlementService {
  /** Usage measured by other modules (for example marketable contacts, by consent), wired in app.ts. */
  private readonly gauges = new Map<string, (tx: Tx, orgId: string) => Promise<number>>();

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  registerGauge(name: LimitKey, measure: (tx: Tx, orgId: string) => Promise<number>): void {
    this.gauges.set(name, measure);
  }

  async initialize(tx: Tx, orgId: string, planCode: string): Promise<void> {
    await tx
      .insertInto("entitlements")
      .values({ organization_id: orgId, plan_code: planCode, limits: JSON.stringify(planLimits(planCode)) })
      .execute();
  }

  async limitsFor(tx: Tx, orgId: string): Promise<PlanLimitsMap> {
    const row = await tx
      .selectFrom("entitlements")
      .select("limits")
      .where("organization_id", "=", orgId)
      .executeTakeFirst();
    if (!row) throw new AppError("internal_error", "The organization has no entitlements");
    return row.limits as PlanLimitsMap;
  }

  /** Throws limit_exceeded (HTTP 402) when `current + adding` would pass the plan's limit. */
  async assertWithinLimit(
    tx: Tx,
    orgId: string,
    resource: LimitKey,
    current: number,
    adding = 1,
  ): Promise<void> {
    const limit = (await this.limitsFor(tx, orgId))[resource];
    if (limit !== null && limit !== undefined && current + adding > limit)
      throw new AppError(
        "limit_exceeded",
        `Your plan allows ${limit} ${resource.replace(/_/g, " ")}. Upgrade to add more.`,
        [{ field: resource, code: "plan_limit", message: `Limit ${limit}` }],
      );
  }

  /** Adds to a monthly usage meter in the caller's transaction. */
  async meter(tx: Tx, orgId: string, meter: string, amount: number): Promise<void> {
    await tx
      .insertInto("usage_counters")
      .values({ organization_id: orgId, meter, period_start: periodStart(this.clock.now()), value: amount })
      .onConflict((oc) =>
        oc
          .columns(["organization_id", "meter", "period_start"])
          .doUpdateSet({ value: sql`usage_counters.value + ${amount}` }),
      )
      .execute();
  }

  /** Plan, limits and current usage for the settings screen (GET /usage). */
  async usage(ctx: TenantContext) {
    requirePermission(ctx, "org.usage.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const ent = await tx
        .selectFrom("entitlements")
        .select(["plan_code", "limits"])
        .executeTakeFirstOrThrow();
      const count = async (table: "brands" | "organization_members" | "api_keys") => {
        let q = tx.selectFrom(table).select((eb) => eb.fn.countAll<string>().as("n"));
        if (table === "brands") q = q.where("archived_at" as never, "is", null);
        if (table === "organization_members") q = q.where("status" as never, "=", "active" as never);
        if (table === "api_keys") q = q.where("revoked_at" as never, "is", null);
        return Number((await q.executeTakeFirstOrThrow()).n);
      };
      const storage = await tx
        .selectFrom("files")
        .select((eb) => eb.fn.coalesce(eb.fn.sum<string>("size_bytes"), sql<string>`0`).as("bytes"))
        .where("status", "=", "uploaded")
        .executeTakeFirstOrThrow();
      const meters = await tx
        .selectFrom("usage_counters")
        .select(["meter", "value"])
        .where("period_start", "=", periodStart(this.clock.now()))
        .execute();
      return {
        plan_code: ent.plan_code,
        plan_name: PLANS[ent.plan_code]?.name ?? ent.plan_code,
        period_start: periodStart(this.clock.now()),
        limits: ent.limits,
        usage: {
          brands: await count("brands"),
          members: await count("organization_members"),
          api_keys: await count("api_keys"),
          storage_bytes: Number(storage.bytes),
          ...Object.fromEntries(meters.map((m) => [m.meter, Number(m.value)])),
          ...Object.fromEntries(
            await Promise.all(
              [...this.gauges].map(async ([name, measure]) => [name, await measure(tx, ctx.orgId)]),
            ),
          ),
        },
      };
    });
  }
}
