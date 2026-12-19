import type { TaskList } from "graphile-worker";
import { CAMPAIGN_DISPATCH_TASK, type JobHandlers } from "@veyra-marketing/api/jobs";

export { CAMPAIGN_DISPATCH_TASK };

/**
 * Campaign jobs: each run of campaigns:dispatch starts a scheduled campaign, takes its audience
 * snapshot or queues the next batch of emails, then queues the next step. The work is done by the
 * API's campaigns module (createJobHandlers).
 */
export function campaignTasks(handlers: JobHandlers): TaskList {
  return {
    [CAMPAIGN_DISPATCH_TASK]: async (payload, helpers) => {
      const lastAttempt = helpers.job.attempts >= helpers.job.max_attempts;
      const result = await handlers[CAMPAIGN_DISPATCH_TASK](payload, { lastAttempt });
      if (result === false)
        helpers.logger.error(`Dropped ${CAMPAIGN_DISPATCH_TASK} job with a malformed payload`);
      else helpers.logger.info(`Campaign ${(payload as { campaign_id: string }).campaign_id}: ${result}`);
    },
  };
}
