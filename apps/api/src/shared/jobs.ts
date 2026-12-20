import { sql } from "kysely";
import type { Tx } from "./db.js";

/**
 * Transactional job enqueue (ADR-0002): the job row commits or rolls back with the business change.
 * Jobs are executed by apps/worker. Task names and payloads are defined by the module that owns them
 * and listed in apps/worker/src/tasks.
 */
export interface EnqueueOptions {
  runAt?: Date;
  maxAttempts?: number;
  /** De-duplicates jobs: a second job with the same key replaces the pending one. */
  jobKey?: string;
  queueName?: string;
}

export async function enqueueJob(
  tx: Tx,
  task: string,
  payload: Record<string, unknown>,
  opts: EnqueueOptions = {},
): Promise<void> {
  await sql`SELECT graphile_worker.add_job(
      identifier => ${task},
      payload => ${JSON.stringify(payload)}::json,
      queue_name => ${opts.queueName ?? null},
      run_at => ${opts.runAt ?? null}::timestamptz,
      max_attempts => ${opts.maxAttempts ?? null}::int,
      job_key => ${opts.jobKey ?? null}
    )`.execute(tx);
}

/** System emails (verification, password reset, invitations) are sent by the worker. */
export const SYSTEM_EMAIL_TASK = "system_email:send";
export interface SystemEmailPayload {
  [key: string]: unknown;
  to: string;
  subject: string;
  text: string;
  /** Lets tests and the dev mailbox tell messages apart without parsing text. */
  template: "email_verification" | "password_reset" | "invitation" | "double_opt_in" | "journey_notification";
}

export async function enqueueSystemEmail(tx: Tx, email: SystemEmailPayload): Promise<void> {
  await enqueueJob(tx, SYSTEM_EMAIL_TASK, email, { maxAttempts: 10 });
}
