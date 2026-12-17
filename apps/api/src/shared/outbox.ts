import { assertEventContract, type EventData, type EventType } from "@veyra-marketing/contracts";
import type { TenantContext } from "./context.js";
import type { Tx } from "./db.js";
import { newId } from "./ids.js";

/**
 * Transactional outbox (ADR-0004). Events are written in the same transaction as the change and
 * checked against the event catalogue first, so a malformed event rolls the change back with it.
 * Delivery to webhooks and other VEYRA apps is built in Phase 3; until then events accumulate with
 * published_at = NULL, which is the truth.
 */
export async function enqueueEvent<T extends EventType>(
  tx: Tx,
  ctx: Pick<TenantContext, "orgId" | "actor" | "requestId">,
  event: { type: T; version?: number; subjectType: string; subjectId: string; data: EventData<T> },
): Promise<string> {
  const version = event.version ?? 1;
  assertEventContract(event.type, version, event.subjectType, event.data);
  const id = newId();
  await tx
    .insertInto("outbox_events")
    .values({
      id,
      organization_id: ctx.orgId,
      event_type: event.type,
      event_version: version,
      subject_type: event.subjectType,
      subject_id: event.subjectId,
      actor_type: ctx.actor.type,
      actor_id: ctx.actor.id,
      correlation_id: ctx.requestId,
      payload: JSON.stringify(event.data),
    })
    .execute();
  return id;
}
