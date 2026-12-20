import type { Task } from "graphile-worker";
import { z } from "zod";

/**
 * system_email:send: account emails (verification, password reset, invitations). These are
 * transactional messages to one person who asked for them; marketing sends are a separate,
 * consent-checked pipeline built in Phase 3.
 */
export const SYSTEM_EMAIL_TASK = "system_email:send";

export const SystemEmailPayload = z.object({
  to: z.string().email(),
  subject: z.string().min(1).max(200),
  text: z.string().min(1).max(20_000),
  template: z.enum([
    "email_verification",
    "password_reset",
    "invitation",
    "double_opt_in",
    "journey_notification",
  ]),
});
export type SystemEmail = z.infer<typeof SystemEmailPayload>;

export interface Mailer {
  send(message: SystemEmail & { from: string }): Promise<void>;
}

export function systemEmailTask(mailer: Mailer, from: string): Task {
  return async (payload, helpers) => {
    const parsed = SystemEmailPayload.safeParse(payload);
    if (!parsed.success) {
      // A malformed payload will never succeed: log and drop it instead of retrying.
      helpers.logger.error(`Dropping malformed ${SYSTEM_EMAIL_TASK} job ${helpers.job.id}`);
      return;
    }
    await mailer.send({ ...parsed.data, from });
    helpers.logger.info(`Sent ${parsed.data.template} email (job ${helpers.job.id})`);
  };
}
