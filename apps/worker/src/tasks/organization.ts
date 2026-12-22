import type { TaskList } from "graphile-worker";
import { ORGANIZATION_CLOSURES_TASK, type JobHandlers } from "@veyra-marketing/api/jobs";

export { ORGANIZATION_CLOSURES_TASK };

/**
 * Organization closure: hourly, every organization whose grace period has ended loses its stored
 * files and then every row (the API's organization module). A closure record without personal data
 * remains as evidence.
 */
export function organizationTasks(handlers: JobHandlers): TaskList {
  return {
    [ORGANIZATION_CLOSURES_TASK]: async (_payload, helpers) => {
      const { deleted } = await handlers[ORGANIZATION_CLOSURES_TASK]();
      if (deleted.length) helpers.logger.info(`Deleted closed organizations: ${deleted.join(", ")}`);
    },
  };
}
