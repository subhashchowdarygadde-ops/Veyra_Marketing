import type { TenantContext } from "../../../shared/context.js";
import type { JourneyStepOutcome } from "../../../shared/db-schema.js";
import type { Tx } from "../../../shared/db.js";
import { newId } from "../../../shared/ids.js";
import { enqueueJob } from "../../../shared/jobs.js";
import { enqueueEvent } from "../../../shared/outbox.js";

/** One run's next step (worker). One pending job per run: a new one replaces it. */
export const JOURNEY_STEP_TASK = "journeys:step";
/** Every minute: domain events start runs and resolve event waits. */
export const JOURNEY_ROUTE_TASK = "journeys:route";
/** Every five minutes: contacts whose date starts a journey today enter it. */
export const JOURNEY_DATES_TASK = "journeys:dates";
/** Attempts of a step job before the run stops as failed (exponential backoff in between). */
export const STEP_ATTEMPTS = 5;

export async function scheduleStep(tx: Tx, orgId: string, runId: string, runAt?: Date) {
  await enqueueJob(
    tx,
    JOURNEY_STEP_TASK,
    { organization_id: orgId, run_id: runId },
    { jobKey: `journey-run:${runId}`, maxAttempts: STEP_ATTEMPTS, ...(runAt ? { runAt } : {}) },
  );
}

export async function logStep(
  tx: Tx,
  orgId: string,
  run: { id: string; step_seq: number },
  step: {
    node_id: string;
    node_type: string;
    outcome: JourneyStepOutcome;
    reason?: string | null;
    next_node?: string | null;
    message_id?: string | null;
    attempt?: number;
  },
) {
  run.step_seq += 1;
  await tx
    .insertInto("journey_run_steps")
    .values({
      id: newId(),
      organization_id: orgId,
      run_id: run.id,
      seq: run.step_seq,
      node_id: step.node_id,
      node_type: step.node_type,
      outcome: step.outcome,
      reason: step.reason?.slice(0, 500) ?? null,
      next_node: step.next_node ?? null,
      message_id: step.message_id ?? null,
      attempt: step.attempt ?? 1,
    })
    .execute();
}

export type RunEnd = "completed" | "exited" | "goal_reached" | "failed" | "cancelled";

/** Ends a run, with its domain event (journey.exited, goal_reached or step_failed). */
export async function endRun(
  tx: Tx,
  ctx: Pick<TenantContext, "orgId" | "actor" | "requestId">,
  run: { id: string; journey_id: string; contact_id: string; step_seq: number },
  version: number,
  status: RunEnd,
  at: Date,
  reason: string | null,
  failedNode?: string,
) {
  await tx.deleteFrom("journey_waits").where("run_id", "=", run.id).execute();
  await tx
    .updateTable("journey_runs")
    .set({
      status,
      // A failed run keeps the step it stopped on, so a retry starts there.
      ...(failedNode !== undefined ? { current_node: failedNode } : {}),
      end_reason: reason?.slice(0, 500) ?? null,
      ended_at: at,
      wake_at: null,
      step_seq: run.step_seq,
    })
    .where("id", "=", run.id)
    .execute();
  const ids = { journey_id: run.journey_id, run_id: run.id, contact_id: run.contact_id };
  if (status === "goal_reached")
    await enqueueEvent(tx, ctx, {
      type: "journey.goal_reached",
      subjectType: "journey_run",
      subjectId: run.id,
      data: { ...ids, version },
    });
  else if (status === "failed")
    await enqueueEvent(tx, ctx, {
      type: "journey.step_failed",
      subjectType: "journey_run",
      subjectId: run.id,
      data: { ...ids, node_id: failedNode ?? "", error: (reason ?? "").slice(0, 500) },
    });
  else
    await enqueueEvent(tx, ctx, {
      type: "journey.exited",
      subjectType: "journey_run",
      subjectId: run.id,
      data: { ...ids, version, outcome: status, reason: reason?.slice(0, 500) ?? null },
    });
}

/** Cancels a run that is still in progress (a person, or the journey was archived). */
export async function cancelRun(
  tx: Tx,
  ctx: Pick<TenantContext, "orgId" | "actor" | "requestId">,
  runId: string,
  at: Date,
  reason: string,
) {
  const run = await tx
    .selectFrom("journey_runs")
    .innerJoin("journey_versions", "journey_versions.id", "journey_runs.version_id")
    .select([
      "journey_runs.id",
      "journey_runs.journey_id",
      "journey_runs.contact_id",
      "journey_runs.status",
      "journey_runs.step_seq",
      "journey_runs.current_node",
      "journey_versions.number",
    ])
    .where("journey_runs.id", "=", runId)
    .forUpdate()
    .executeTakeFirst();
  if (!run || (run.status !== "active" && run.status !== "waiting")) return false;
  await endRun(tx, ctx, run, run.number, "cancelled", at, reason);
  return true;
}
