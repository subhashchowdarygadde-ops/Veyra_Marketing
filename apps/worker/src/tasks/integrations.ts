import type { TaskList } from "graphile-worker";
import {
  WEBHOOK_DELIVER_TASK,
  WEBHOOK_FANOUT_TASK,
  WEBHOOKS_MAINTENANCE_TASK,
  type JobHandlers,
} from "@veyra-marketing/api/jobs";

export { WEBHOOK_DELIVER_TASK, WEBHOOK_FANOUT_TASK, WEBHOOKS_MAINTENANCE_TASK };

/**
 * Outbound webhooks: every minute new outbox events become deliveries, each delivery is one job
 * that schedules its own retries (72 hours), and the delivery log is cleaned hourly. The work is done
 * by the API's integrations module (createJobHandlers).
 */
export function integrationTasks(handlers: JobHandlers): TaskList {
  return {
    [WEBHOOK_FANOUT_TASK]: async (_payload, helpers) => {
      const n = await handlers[WEBHOOK_FANOUT_TASK]();
      if (n) helpers.logger.info(`Queued ${n} webhook deliveries`);
    },
    [WEBHOOK_DELIVER_TASK]: async (payload, helpers) => {
      const result = await handlers[WEBHOOK_DELIVER_TASK](payload);
      if (result === false)
        helpers.logger.error(`Dropped ${WEBHOOK_DELIVER_TASK} job with a malformed payload`);
      else
        helpers.logger.debug(
          `Webhook delivery ${(payload as { delivery_id: string }).delivery_id}: ${result}`,
        );
    },
    [WEBHOOKS_MAINTENANCE_TASK]: async (_payload, helpers) => {
      const n = await handlers[WEBHOOKS_MAINTENANCE_TASK]();
      if (n) helpers.logger.info(`Removed ${n} webhook deliveries older than 30 days`);
    },
  };
}
