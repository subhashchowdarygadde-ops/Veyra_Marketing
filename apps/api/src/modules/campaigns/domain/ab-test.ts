import { createHash } from "node:crypto";
import type { AbResult, AbTest, AbVariantResult } from "../../../shared/db-schema.js";

/**
 * A/B tests of the subject line (Phase 7, CMP-09). Pure. A stable share of the audience gets subject A
 * and an equal share subject B; the rest wait. After the waiting time the subject with the higher
 * open or click rate (over delivered emails) wins; on a tie, or without enough data, A is kept.
 */
export const AB_MIN_RECIPIENTS = 100;
export const AB_LIMITS = { testPercent: [10, 50], waitHours: [1, 72] } as const;

/** Which group a contact is in: the same answer every time for the same campaign and contact. */
export function variantFor(campaignId: string, contactId: string, testPercent: number): "a" | "b" | "rest" {
  const bucket = createHash("sha256").update(`${campaignId}:${contactId}`).digest().readUInt32BE(0) % 10_000;
  const half = testPercent * 50; // basis points per variant
  return bucket < half ? "a" : bucket < 2 * half ? "b" : "rest";
}

export function variantResult(r: Omit<AbVariantResult, "rate">, metric: AbTest["metric"]): AbVariantResult {
  const n = metric === "opens" ? r.opened : r.clicked;
  return { ...r, rate: r.delivered > 0 ? n / r.delivered : null };
}

export function pickWinner(
  a: Omit<AbVariantResult, "rate">,
  b: Omit<AbVariantResult, "rate">,
  metric: AbTest["metric"],
): { winner: "a" | "b"; result: AbResult } {
  const ra = variantResult(a, metric);
  const rb = variantResult(b, metric);
  const what = metric === "opens" ? "open" : "click";
  if (ra.rate === null || rb.rate === null)
    return {
      winner: "a",
      result: { a: ra, b: rb, reason: "Not enough delivered emails to compare: kept subject A" },
    };
  if (rb.rate > ra.rate)
    return { winner: "b", result: { a: ra, b: rb, reason: `Subject B had the higher ${what} rate` } };
  if (ra.rate > rb.rate)
    return { winner: "a", result: { a: ra, b: rb, reason: `Subject A had the higher ${what} rate` } };
  return { winner: "a", result: { a: ra, b: rb, reason: `Both had the same ${what} rate: kept subject A` } };
}
