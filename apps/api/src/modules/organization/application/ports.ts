import type { Tx } from "../../../shared/db.js";

/**
 * What the organization module needs from plan entitlements (implemented by the platform module and
 * wired in the composition root, so neither module imports the other).
 */
export interface PlanLimits {
  /** Creates the entitlement row for a new organization. */
  initialize(tx: Tx, orgId: string, planCode: string): Promise<void>;
  /** Throws limit_exceeded when adding `adding` more of `resource` would pass the plan limit. */
  assertWithinLimit(
    tx: Tx,
    orgId: string,
    resource: "brands" | "members",
    current: number,
    adding?: number,
  ): Promise<void>;
}
