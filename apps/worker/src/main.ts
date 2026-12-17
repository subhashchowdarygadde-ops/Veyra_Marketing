import { run } from "graphile-worker";
import { loadConfig } from "./config.js";
import { logMailer, smtpMailer } from "./mailer.js";
import { MAINTENANCE_TASK, maintenanceTask } from "./tasks/maintenance.js";
import { SYSTEM_EMAIL_TASK, systemEmailTask } from "./tasks/system-email.js";

/**
 * Worker deployable. Connects as the application role (RLS applies), runs queued jobs and the
 * hourly maintenance cron. Tasks are listed here so the job contract is visible in one place.
 */
const config = loadConfig();
const mailer =
  config.EMAIL_TRANSPORT === "smtp" ? smtpMailer(config.SMTP_URL) : logMailer((m) => console.log(m));

const runner = await run({
  connectionString: config.DATABASE_URL,
  concurrency: config.WORKER_CONCURRENCY,
  noHandleSignals: false,
  taskList: {
    [SYSTEM_EMAIL_TASK]: systemEmailTask(mailer, config.EMAIL_FROM),
    [MAINTENANCE_TASK]: maintenanceTask,
  },
  crontab: `17 * * * * ${MAINTENANCE_TASK}`,
});
console.log(`VEYRA Marketing worker running (cell ${config.CELL_ID})`);
await runner.promise;
