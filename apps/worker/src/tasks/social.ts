import type { TaskList } from "graphile-worker";
import { SOCIAL_PUBLISH_TASK, type JobHandlers } from "@veyra-marketing/api/jobs";

export { SOCIAL_PUBLISH_TASK };

/**
 * Social jobs: social:publish runs when a scheduled post is due and publishes it through each
 * network's provider adapter (the API's social module). No adapter ships yet, so a post can only be
 * scheduled once a network is connected; nothing is ever marked published without the provider's id.
 */
export function socialTasks(handlers: JobHandlers): TaskList {
  return {
    [SOCIAL_PUBLISH_TASK]: async (payload, helpers) => {
      const result = await handlers[SOCIAL_PUBLISH_TASK](payload);
      if (result === false)
        helpers.logger.error(`Dropped ${SOCIAL_PUBLISH_TASK} job with a malformed payload`);
      else helpers.logger.info(`Social post ${(payload as { post_id: string }).post_id}: ${result}`);
    },
  };
}
