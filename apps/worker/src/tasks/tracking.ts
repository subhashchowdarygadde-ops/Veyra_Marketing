import type { TaskList } from "graphile-worker";
import {
  TIMELINE_PROJECT_TASK,
  TRACKING_MAINTENANCE_TASK,
  type JobHandlers,
} from "@veyra-marketing/api/jobs";

export { TIMELINE_PROJECT_TASK, TRACKING_MAINTENANCE_TASK };

/**
 * Tracking jobs: every minute, other modules' domain events about a contact are copied onto its
 * timeline; every hour, event partitions for the coming months are created and months past
 * retention are dropped. The work is done by the API's tracking module (createJobHandlers).
 */
export function trackingTasks(handlers: JobHandlers): TaskList {
  return {
    [TIMELINE_PROJECT_TASK]: async (_payload, helpers) => {
      const n = await handlers[TIMELINE_PROJECT_TASK]();
      if (n) helpers.logger.debug(`Added ${n} timeline entries`);
    },
    [TRACKING_MAINTENANCE_TASK]: async (_payload, helpers) => {
      const r = await handlers[TRACKING_MAINTENANCE_TASK]();
      if (r.created || r.dropped)
        helpers.logger.info(`Event partitions: ${r.created} created, ${r.dropped} dropped`);
    },
  };
}
