import { sql } from "kysely";
import type { SecretBox } from "../src/shared/crypto.js";
import { withTenant, type Db } from "../src/shared/db.js";

/** The secret boxes after a key rotation: each knows the current key and the previous ones. */
export interface ResealBoxes {
  /** MFA_ENCRYPTION_KEY: authenticator secrets. */
  mfa: SecretBox;
  /** Derived from MFA_ENCRYPTION_KEY: DKIM private keys of sending domains. */
  dkim: SecretBox;
  /** Derived from SESSION_SECRET: webhook signing secrets. */
  webhooks: SecretBox;
}

export interface ResealReport {
  mfa: { resealed: number; current: number };
  dkim: { resealed: number; current: number };
  webhooks: { resealed: number; current: number };
  /** Rows no key could open: listed by table and id, never with their contents. */
  unreadable: { table: string; id: string }[];
}

/**
 * Re-seals every stored secret that was sealed with a previous key under the current one (R-05).
 * Safe to run again: rows already on the current key are left alone. Runs as the application role:
 * authenticator secrets belong to users (no tenant); DKIM keys and webhook secrets are re-sealed inside
 * each organization's tenant, found through app_orgs_with_sealed_secrets().
 */
export async function resealSecrets(db: Db, boxes: ResealBoxes): Promise<ResealReport> {
  const report: ResealReport = {
    mfa: { resealed: 0, current: 0 },
    dkim: { resealed: 0, current: 0 },
    webhooks: { resealed: 0, current: 0 },
    unreadable: [],
  };
  const tryReseal = (
    box: SecretBox,
    sealed: string,
    table: string,
    id: string,
  ): string | null | undefined => {
    try {
      return box.reseal(sealed);
    } catch {
      report.unreadable.push({ table, id });
      return undefined;
    }
  };

  const factors = await db.selectFrom("mfa_factors").select(["user_id", "secret_ciphertext"]).execute();
  for (const f of factors) {
    const next = tryReseal(boxes.mfa, f.secret_ciphertext, "mfa_factors", f.user_id);
    if (next === undefined) continue;
    if (next === null) report.mfa.current++;
    else {
      await db
        .updateTable("mfa_factors")
        .set({ secret_ciphertext: next })
        .where("user_id", "=", f.user_id)
        .where("secret_ciphertext", "=", f.secret_ciphertext)
        .execute();
      report.mfa.resealed++;
    }
  }

  const orgs = await db
    .selectFrom(sql<{ organization_id: string }>`app_orgs_with_sealed_secrets()`.as("o"))
    .select("organization_id")
    .execute();
  for (const { organization_id: orgId } of orgs)
    await withTenant(db, orgId, async (tx) => {
      const domains = await tx.selectFrom("sending_domains").select(["id", "dkim_private_key"]).execute();
      for (const d of domains) {
        const next = tryReseal(boxes.dkim, d.dkim_private_key, "sending_domains", d.id);
        if (next === undefined) continue;
        if (next === null) report.dkim.current++;
        else {
          await tx
            .updateTable("sending_domains")
            .set({ dkim_private_key: next })
            .where("id", "=", d.id)
            .execute();
          report.dkim.resealed++;
        }
      }
      const endpoints = await tx.selectFrom("webhook_endpoints").select(["id", "secret_sealed"]).execute();
      for (const e of endpoints) {
        const next = tryReseal(boxes.webhooks, e.secret_sealed, "webhook_endpoints", e.id);
        if (next === undefined) continue;
        if (next === null) report.webhooks.current++;
        else {
          await tx
            .updateTable("webhook_endpoints")
            .set({ secret_sealed: next })
            .where("id", "=", e.id)
            .execute();
          report.webhooks.resealed++;
        }
      }
    });
  return report;
}
