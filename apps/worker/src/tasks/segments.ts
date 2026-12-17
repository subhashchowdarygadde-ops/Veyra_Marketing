import type { TaskList } from "graphile-worker";
import { SEGMENT_REFRESH_TASK, SEGMENTS_SCHEDULE_TASK, type JobHandlers } from "@veyra-marketing/api/jobs";

export { SEGMENT_REFRESH_TASK, SEGMENTS_SCHEDULE_TASK };

/**
 * Segment jobs: recomputing one segment's membership, and the hourly schedule that queues refreshes
 * of segments whose rules depend on time or that have not been refreshed for an hour. The work is done
 * by the API's segmentation module (createJobHandlers).
 */
export function segmentTasks(handlers: JobHandlers): TaskList {
  return {
    [SEGMENT_REFRESH_TASK]: async (payload, helpers) => {
      if (!(await handlers[SEGMENT_REFRESH_TASK](payload)))
        helpers.logger.error(`Dropped ${SEGMENT_REFRESH_TASK} job with a malformed payload`);
    },
    [SEGMENTS_SCHEDULE_TASK]: async (_payload, helpers) => {
      const n = await handlers[SEGMENTS_SCHEDULE_TASK]();
      if (n) helpers.logger.info(`Queued ${n} segment refreshes`);
    },
  };
}
