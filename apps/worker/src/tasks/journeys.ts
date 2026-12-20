import type { TaskList } from "graphile-worker";
import {
  JOURNEY_DATES_TASK,
  JOURNEY_ROUTE_TASK,
  JOURNEY_STEP_TASK,
  type JobHandlers,
} from "@veyra-marketing/api/jobs";

export { JOURNEY_DATES_TASK, JOURNEY_ROUTE_TASK, JOURNEY_STEP_TASK };

/**
 * Journey jobs (ADR-0008): every minute journeys:route turns new domain events into journey entries
 * and resolves event waits; every five minutes journeys:dates enters contacts whose date has come;
 * journeys:step moves one run forward until it waits or ends. The work is
 * done by the API's journeys module (createJobHandlers).
 */
export function journeyTasks(handlers: JobHandlers): TaskList {
  return {
    [JOURNEY_ROUTE_TASK]: async (_payload, helpers) => {
      const r = await handlers[JOURNEY_ROUTE_TASK]();
      if (r.entered || r.resumed)
        helpers.logger.info(`Journeys: ${r.events} events, ${r.entered} entered, ${r.resumed} resumed`);
    },
    [JOURNEY_DATES_TASK]: async (_payload, helpers) => {
      const r = await handlers[JOURNEY_DATES_TASK]();
      if (r.entered) helpers.logger.info(`Journey dates: ${r.journeys} journeys, ${r.entered} entered`);
    },
    [JOURNEY_STEP_TASK]: async (payload, helpers) => {
      const lastAttempt = helpers.job.attempts >= helpers.job.max_attempts;
      const result = await handlers[JOURNEY_STEP_TASK](payload, { lastAttempt });
      if (result === false) helpers.logger.error(`Dropped ${JOURNEY_STEP_TASK} job with a malformed payload`);
      else helpers.logger.info(`Journey run ${(payload as { run_id: string }).run_id}: ${result}`);
    },
  };
}
