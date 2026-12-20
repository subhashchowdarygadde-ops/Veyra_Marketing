import { sql } from "kysely";
import type { AbTest } from "../../../shared/db-schema.js";
import type { Tx } from "../../../shared/db.js";
import { variantResult } from "../domain/ab-test.js";

/** Sent, delivered, opened and clicked emails of each test group, from the messages they became. */
export async function abVariantStats(tx: Tx, campaignId: string, metric: AbTest["metric"]) {
  const rows = await tx
    .selectFrom("campaign_recipients")
    .innerJoin("messages", "messages.id", "campaign_recipients.message_id")
    .select([
      "campaign_recipients.variant",
      sql<string>`count(*) FILTER (WHERE messages.status NOT IN ('queued', 'rejected', 'failed'))`.as("sent"),
      sql<string>`count(*) FILTER (WHERE messages.status IN ('delivered', 'complained'))`.as("delivered"),
      sql<string>`count(*) FILTER (WHERE messages.first_opened_at IS NOT NULL)`.as("opened"),
      sql<string>`count(*) FILTER (WHERE messages.first_clicked_at IS NOT NULL)`.as("clicked"),
    ])
    .where("campaign_recipients.campaign_id", "=", campaignId)
    .where("campaign_recipients.variant", "in", ["a", "b"])
    .groupBy("campaign_recipients.variant")
    .execute();
  const of = (v: "a" | "b") => {
    const r = rows.find((x) => x.variant === v);
    return {
      sent: Number(r?.sent ?? 0),
      delivered: Number(r?.delivered ?? 0),
      opened: Number(r?.opened ?? 0),
      clicked: Number(r?.clicked ?? 0),
    };
  };
  return {
    a: variantResult(of("a"), metric),
    b: variantResult(of("b"), metric),
    raw: { a: of("a"), b: of("b") },
  };
}
