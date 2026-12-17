/**
 * Plan entitlements (D-08, D-09). Phase 1 enforces limits and meters usage; prices and payment
 * collection come later. `null` means unlimited. Limits that later phases enforce (contacts,
 * monthly emails) are listed now so usage screens and contracts stay stable.
 */
export type LimitKey =
  "brands" | "members" | "api_keys" | "storage_bytes" | "marketable_contacts" | "emails_per_month";
export type PlanLimitsMap = Record<LimitKey, number | null>;

const GB = 1024 * 1024 * 1024;

export const PLANS: Record<string, { name: string; limits: PlanLimitsMap }> = {
  free: {
    name: "Free",
    limits: {
      brands: 1,
      members: 3,
      api_keys: 2,
      storage_bytes: 1 * GB,
      marketable_contacts: 500,
      emails_per_month: 2_500,
    },
  },
  growth: {
    name: "Growth",
    limits: {
      brands: 3,
      members: 10,
      api_keys: 10,
      storage_bytes: 10 * GB,
      marketable_contacts: 10_000,
      emails_per_month: 100_000,
    },
  },
  pro: {
    name: "Pro",
    limits: {
      brands: 10,
      members: 50,
      api_keys: 50,
      storage_bytes: 100 * GB,
      marketable_contacts: 100_000,
      emails_per_month: 1_000_000,
    },
  },
  business: {
    name: "Business",
    limits: {
      brands: null,
      members: null,
      api_keys: null,
      storage_bytes: null,
      marketable_contacts: null,
      emails_per_month: null,
    },
  },
};
// New organizations start on a trial with Pro limits.
PLANS.trial = { name: "Trial", limits: { ...PLANS.pro!.limits } };

export function planLimits(planCode: string): PlanLimitsMap {
  const plan = PLANS[planCode];
  if (!plan) throw new Error(`Unknown plan ${planCode}`);
  return plan.limits;
}

/** Usage meters are counted per calendar month in UTC (period_start = first day of the month). */
export function periodStart(at: Date): string {
  return `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, "0")}-01`;
}
