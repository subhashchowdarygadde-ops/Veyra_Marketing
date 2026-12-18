/**
 * Operators only: resumes an organization's marketing sending after an automatic pause (MSG-06),
 * once the cause (a bad list, a complaint spike) has been reviewed with the customer.
 *
 *   DATABASE_URL=... pnpm --filter @veyra-marketing/api run ops:resume-sending -- <organization id> "<review note>"
 *
 * Runs as the application role (row-level security applies) and writes an audit entry.
 */
import { PolicyService } from "../src/modules/messaging/index.js";
import { systemClock } from "../src/shared/clock.js";
import { createDb } from "../src/shared/db.js";

const [orgId, note] = process.argv.slice(2).filter((a) => a !== "--");
if (!orgId || !/^[0-9a-f-]{36}$/i.test(orgId) || !note || note.trim().length < 10) {
  console.error('Usage: ops:resume-sending -- <organization id> "<review note, at least 10 characters>"');
  process.exit(2);
}
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required");
  process.exit(2);
}
const { db } = createDb(process.env.DATABASE_URL, 1);
try {
  await new PolicyService(db, systemClock).resume(orgId, note.trim());
  console.log(`Sending resumed for organization ${orgId}`);
} finally {
  await db.destroy();
}
