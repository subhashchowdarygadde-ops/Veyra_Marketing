import type { ConsentSummary } from "../../consent/index.js";
import type { Tx } from "../../../shared/db.js";

/**
 * What the audience module needs from the consent module (wired in app.ts). Audience depends on
 * consent, never the other way round: consent reads contact addresses through its own queries.
 */
export interface ConsentPort {
  summaries(
    tx: Tx,
    orgId: string,
    contacts: { id: string; primary_email: string | null; primary_phone: string | null }[],
  ): Promise<Map<string, ConsentSummary>>;
}
