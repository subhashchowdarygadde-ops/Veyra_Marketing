/**
 * Operators only: sets an organization's send tier (MSG-06), for example the last tier, which is never
 * reached by itself, or a lower one after abuse. Tiers and their daily limits: SEND_TIERS.
 *
 *   DATABASE_URL=... pnpm --filter @veyra-marketing/api run ops:set-send-tier -- <organization id> <tier> "<review note>"
 *
 * Runs as the application role (row-level security applies) and writes an audit entry.
 */
import { PolicyService, SEND_TIERS } from "../src/modules/messaging/index.js";
import { systemClock } from "../src/shared/clock.js";
import { createDb } from "../src/shared/db.js";

const [orgId, tierArg, note] = process.argv.slice(2).filter((a) => a !== "--");
const tier = Number(tierArg);
if (
  !orgId ||
  !/^[0-9a-f-]{36}$/i.test(orgId) ||
  !Number.isInteger(tier) ||
  tier < 0 ||
  tier >= SEND_TIERS.length ||
  !note ||
  note.trim().length < 10
) {
  console.error(
    `Usage: ops:set-send-tier -- <organization id> <tier 0-${SEND_TIERS.length - 1}> "<review note, at least 10 characters>"`,
  );
  console.error(`Daily limits by tier: ${SEND_TIERS.map((n, i) => `${i}: ${n}`).join(", ")}`);
  process.exit(2);
}
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required");
  process.exit(2);
}
const { db } = createDb(process.env.DATABASE_URL, 1);
try {
  await new PolicyService(db, systemClock).setTier(orgId, tier, note.trim());
  console.log(`Send tier ${tier} (${SEND_TIERS[tier]} a day) set for organization ${orgId}`);
} finally {
  await db.destroy();
}
