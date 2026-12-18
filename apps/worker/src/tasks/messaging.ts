import type { TaskList } from "graphile-worker";
import {
  MESSAGE_SEND_TASK,
  MESSAGING_MAINTENANCE_TASK,
  SENDING_DOMAINS_CHECK_TASK,
  type JobHandlers,
} from "@veyra-marketing/api/jobs";

export { MESSAGE_SEND_TASK, MESSAGING_MAINTENANCE_TASK, SENDING_DOMAINS_CHECK_TASK };

/**
 * Messaging jobs: sending one queued message through the configured provider (capture or SES, with
 * the sending mode's limits), the hourly DNS re-check of sending domains, and the hourly clean-up of
 * the test inbox. The work is done by the API's messaging module (createJobHandlers).
 */
export function messagingTasks(handlers: JobHandlers): TaskList {
  return {
    [MESSAGE_SEND_TASK]: async (payload, helpers) => {
      const lastAttempt = helpers.job.attempts >= helpers.job.max_attempts;
      const result = await handlers[MESSAGE_SEND_TASK](payload, { lastAttempt });
      if (result === false) helpers.logger.error(`Dropped ${MESSAGE_SEND_TASK} job with a malformed payload`);
      else helpers.logger.debug(`Message ${(payload as { message_id: string }).message_id}: ${result}`);
    },
    [SENDING_DOMAINS_CHECK_TASK]: async (_payload, helpers) => {
      const n = await handlers[SENDING_DOMAINS_CHECK_TASK]();
      if (n) helpers.logger.info(`Checked DNS of ${n} sending domains`);
    },
    [MESSAGING_MAINTENANCE_TASK]: async (_payload, helpers) => {
      const r = await handlers[MESSAGING_MAINTENANCE_TASK]();
      if (r.captured || r.payloads)
        helpers.logger.info(`Removed ${r.captured} captured emails and ${r.payloads} stale payloads`);
    },
  };
}
