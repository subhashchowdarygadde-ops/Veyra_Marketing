/**
 * Operators only: after rotating MFA_ENCRYPTION_KEY or SESSION_SECRET (RUNBOOKS.md, X2 and K1),
 * re-seals authenticator secrets, DKIM keys and webhook signing secrets under the new values, so
 * the previous ones can be removed. Run it with the same configuration as the API, including
 * MFA_ENCRYPTION_KEY_PREVIOUS and SESSION_SECRET_PREVIOUS:
 *
 *   pnpm --filter @veyra-marketing/api run ops:reseal-secrets
 *
 * Safe to run more than once. Prints counts only, never a secret. Exits with 1 when a row could not be
 * opened with any key (it is left as it was and listed by id).
 */
import { loadConfig, previousSecrets } from "../src/config/env.js";
import { SecretBox, deriveKey } from "../src/shared/crypto.js";
import { createDb } from "../src/shared/db.js";
import { resealSecrets } from "./reseal.js";

const config = loadConfig();
const mfaPrevious = previousSecrets(config.MFA_ENCRYPTION_KEY_PREVIOUS);
const sessionPrevious = previousSecrets(config.SESSION_SECRET_PREVIOUS);
const { db } = createDb(config.DATABASE_URL, 2);
try {
  const report = await resealSecrets(db, {
    mfa: new SecretBox(config.MFA_ENCRYPTION_KEY, mfaPrevious),
    dkim: new SecretBox(
      deriveKey(config.MFA_ENCRYPTION_KEY, "dkim-keys"),
      mfaPrevious.map((k) => deriveKey(k, "dkim-keys")),
    ),
    webhooks: new SecretBox(
      deriveKey(config.SESSION_SECRET, "webhook-secrets"),
      sessionPrevious.map((s) => deriveKey(s, "webhook-secrets")),
    ),
  });
  console.log(JSON.stringify(report, null, 2));
  if (report.unreadable.length) process.exitCode = 1;
} finally {
  await db.destroy();
}
