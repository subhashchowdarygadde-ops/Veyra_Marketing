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

/**
 * Many events of one type at once (segment refreshes can enter or exit thousands of contacts). Each
 * event is checked against the catalogue, then written in chunks in the caller's transaction.
 */
export async function enqueueEvents<T extends EventType>(
  tx: Tx,
  ctx: Pick<TenantContext, "orgId" | "actor" | "requestId">,
  type: T,
  subjectType: string,
  events: { subjectId: string; data: EventData<T> }[],
): Promise<void> {
  for (let i = 0; i < events.length; i += 1000) {
    const chunk = events.slice(i, i + 1000);
    for (const e of chunk) assertEventContract(type, 1, subjectType, e.data);
    await tx
      .insertInto("outbox_events")
      .values(
        chunk.map((e) => ({
          id: newId(),
          organization_id: ctx.orgId,
          event_type: type,
          event_version: 1,
          subject_type: subjectType,
          subject_id: e.subjectId,
          actor_type: ctx.actor.type,
          actor_id: ctx.actor.id,
          correlation_id: ctx.requestId,
          payload: JSON.stringify(e.data),
        })),
      )
      .execute();
  }
}
