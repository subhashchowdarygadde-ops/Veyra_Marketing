import type { Task, TaskList } from "graphile-worker";
import { AUDIENCE_CLEANUP_TASK, EXPORT_TASK, IMPORT_TASK, type JobHandlers } from "@veyra-marketing/api/jobs";

export { AUDIENCE_CLEANUP_TASK, EXPORT_TASK, IMPORT_TASK };

/**
 * Audience jobs: contact imports, exports, and the hourly clean-up of expired export files and merge
 * snapshots. The work itself is done by the API's audience module (createJobHandlers); a malformed
 * payload is logged and dropped, any other error is retried by Graphile Worker with backoff.
 */
export function audienceTasks(handlers: JobHandlers): TaskList {
  const run =
    (name: typeof IMPORT_TASK | typeof EXPORT_TASK): Task =>
    async (payload, helpers) => {
      if (!(await handlers[name](payload)))
        helpers.logger.error(`Dropped ${name} job with a malformed payload`);
    };
  return {
    [IMPORT_TASK]: run(IMPORT_TASK),
    [EXPORT_TASK]: run(EXPORT_TASK),
    [AUDIENCE_CLEANUP_TASK]: async (_payload, helpers) => {
      const r = await handlers[AUDIENCE_CLEANUP_TASK]();
      helpers.logger.info(
        `Audience clean-up expired ${r.exports_expired} exports and cleared ${r.merge_snapshots_cleared} merge snapshots`,
      );
    },
  };
}
