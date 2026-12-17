import { sql, type RawBuilder } from "kysely";
import type { Channel } from "../../../shared/db-schema.js";

export type ConsentConditionState = "marketable" | "opted_in" | "opted_out" | "not_set" | "suppressed";

/**
 * SQL for "the contact's consent on a channel (or topic) is …", for the segmentation module. It
 * refers to the outer `contacts` row, so consent rules (including what "marketable" means) stay
 * defined in this module only. Values are bound parameters.
 */
export function consentCondition(input: {
  orgId: string;
  channel: Channel;
  topicId?: string | null;
  state: ConsentConditionState;
  now: Date;
}): RawBuilder<boolean> {
  const { orgId, channel, now } = input;
  const topic = input.topicId ?? null;
  const topicMatch = topic ? sql`s.topic_id = ${topic}::uuid` : sql`s.topic_id IS NULL`;
  const subscription = (status: "opted_in" | "opted_out") =>
    sql<boolean>`EXISTS (SELECT 1 FROM contact_subscriptions s WHERE s.contact_id = contacts.id
      AND s.channel = ${channel} AND ${topicMatch} AND s.status = ${status})`;
  const address =
    channel === "email" ? sql`lower(contacts.primary_email::text)` : sql`contacts.primary_phone`;
  // Tested on the column itself, not on lower(...), so the planner can use the column's statistics.
  const reachable =
    channel === "email" ? sql`contacts.primary_email IS NOT NULL` : sql`contacts.primary_phone IS NOT NULL`;
  const suppressed = sql<boolean>`EXISTS (SELECT 1 FROM suppressions x WHERE x.channel = ${channel}
      AND x.identifier_hash = sha256(convert_to(${orgId}::text || ${`:${channel}:`} || ${address}, 'UTF8'))
      AND (x.expires_at IS NULL OR x.expires_at > ${now}))`;
  switch (input.state) {
    case "opted_in":
      return subscription("opted_in");
    case "opted_out":
      return subscription("opted_out");
    case "not_set":
      return sql<boolean>`NOT EXISTS (SELECT 1 FROM contact_subscriptions s WHERE s.contact_id = contacts.id
        AND s.channel = ${channel} AND ${topicMatch})`;
    case "suppressed":
      return sql<boolean>`(${reachable} AND ${suppressed})`;
    case "marketable":
      // The same rule as the marketability domain function: reachable, opted in, not suppressed.
      return sql<boolean>`(${reachable} AND ${subscription("opted_in")} AND NOT ${suppressed})`;
  }
}
