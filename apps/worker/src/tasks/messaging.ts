import type { TaskList } from "graphile-worker";
import {
  MESSAGE_SEND_TASK,
  MESSAGING_MAINTENANCE_TASK,
  SENDING_DOMAINS_CHECK_TASK,
  SEND_TIERS_REVIEW_TASK,
  SOURCE_ROLLUP_TASK,
  WEBHOOK_PROCESS_TASK,
  type JobHandlers,
} from "@veyra-marketing/api/jobs";

export {
  MESSAGE_SEND_TASK,
  MESSAGING_MAINTENANCE_TASK,
  SENDING_DOMAINS_CHECK_TASK,
  SEND_TIERS_REVIEW_TASK,
  SOURCE_ROLLUP_TASK,
  WEBHOOK_PROCESS_TASK,
};

/**
 * Messaging jobs: sending one queued message through the configured provider (capture or SES, with
 * the sending mode's limits), applying stored provider webhooks (delivery events), the hourly DNS re-check of sending domains, the daily review of send tiers, and the hourly clean-up of
 * the test inbox, and report rollups a minute after a campaign's messages change. The work is done by the API's messaging module (createJobHandlers).
 */
export function messagingTasks(handlers: JobHandlers): TaskList {
  return {
    [MESSAGE_SEND_TASK]: async (payload, helpers) => {
      const lastAttempt = helpers.job.attempts >= helpers.job.max_attempts;
      const result = await handlers[MESSAGE_SEND_TASK](payload, { lastAttempt });
      if (result === false) helpers.logger.error(`Dropped ${MESSAGE_SEND_TASK} job with a malformed payload`);
      else helpers.logger.debug(`Message ${(payload as { message_id: string }).message_id}: ${result}`);
    },
    [WEBHOOK_PROCESS_TASK]: async (payload, helpers) => {
      const result = await handlers[WEBHOOK_PROCESS_TASK](payload);
      if (result === false)
        helpers.logger.error(`Dropped ${WEBHOOK_PROCESS_TASK} job with a malformed payload`);
      else helpers.logger.debug(`Webhook ${(payload as { webhook_id: string }).webhook_id}: ${result}`);
    },
    [SOURCE_ROLLUP_TASK]: async (payload, helpers) => {
      const result = await handlers[SOURCE_ROLLUP_TASK](payload);
      if (result === false)
        helpers.logger.error(`Dropped ${SOURCE_ROLLUP_TASK} job with a malformed payload`);
      else helpers.logger.debug(`Rollup ${(payload as { source_id: string }).source_id}: ${result}`);
    },
    [SENDING_DOMAINS_CHECK_TASK]: async (_payload, helpers) => {
      const n = await handlers[SENDING_DOMAINS_CHECK_TASK]();
      if (n) helpers.logger.info(`Checked DNS of ${n} sending domains`);
    },
    [SEND_TIERS_REVIEW_TASK]: async (_payload, helpers) => {
      const r = await handlers[SEND_TIERS_REVIEW_TASK]();
      if (r.changed) helpers.logger.info(`Reviewed ${r.reviewed} send tiers, changed ${r.changed}`);
    },
    [MESSAGING_MAINTENANCE_TASK]: async (_payload, helpers) => {
      const r = await handlers[MESSAGING_MAINTENANCE_TASK]();
      if (r.captured || r.payloads)
        helpers.logger.info(`Removed ${r.captured} captured emails and ${r.payloads} stale payloads`);
    },
  };
}
