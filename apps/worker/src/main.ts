import { run } from "graphile-worker";
import {
  createDb,
  createJobHandlers,
  createStorage,
  sendingSettingsFrom,
  systemClock,
} from "@veyra-marketing/api/jobs";
import { loadConfig } from "./config.js";
import { logMailer, smtpMailer } from "./mailer.js";
import { AUDIENCE_CLEANUP_TASK, audienceTasks } from "./tasks/audience.js";
import { MAINTENANCE_TASK, maintenanceTask } from "./tasks/maintenance.js";
import { OPS_HEALTH_TASK, opsHealthTask } from "./tasks/health.js";
import { campaignTasks } from "./tasks/campaigns.js";
import { JOURNEY_DATES_TASK, JOURNEY_ROUTE_TASK, journeyTasks } from "./tasks/journeys.js";
import { WEBHOOK_FANOUT_TASK, WEBHOOKS_MAINTENANCE_TASK, integrationTasks } from "./tasks/integrations.js";
import {
  MESSAGING_MAINTENANCE_TASK,
  SEND_TIERS_REVIEW_TASK,
  SENDING_DOMAINS_CHECK_TASK,
  messagingTasks,
} from "./tasks/messaging.js";
import { SEGMENTS_SCHEDULE_TASK, segmentTasks } from "./tasks/segments.js";
import { TIMELINE_PROJECT_TASK, TRACKING_MAINTENANCE_TASK, trackingTasks } from "./tasks/tracking.js";
import { SYSTEM_EMAIL_TASK, systemEmailTask } from "./tasks/system-email.js";

/**
 * Worker deployable. Connects as the application role (RLS applies), runs queued jobs and the
 * hourly maintenance crons. Tasks are listed here so the job contract is visible in one place.
 */
const config = loadConfig();
const mailer =
  config.EMAIL_TRANSPORT === "smtp" ? smtpMailer(config.SMTP_URL) : logMailer((m) => console.log(m));
const { db, pool } = createDb(config.DATABASE_URL, config.WORKER_CONCURRENCY + 2);
const handlers = createJobHandlers({
  db,
  clock: systemClock,
  storage: createStorage({
    driver: config.STORAGE_DRIVER,
    localDir: config.STORAGE_LOCAL_DIR,
    bucket: config.S3_BUCKET,
    region: config.AWS_REGION,
    endpoint: config.S3_ENDPOINT,
  }),
  sending: sendingSettingsFrom(config),
  dnsTestDomains: config.DNS_TEST_DOMAINS,
  urls: { web: config.WEB_PUBLIC_URL, api: config.API_PUBLIC_URL, tracking: config.TRACKING_PUBLIC_URL },
  secret: config.SESSION_SECRET,
  previousSecrets: config.SESSION_SECRET_PREVIOUS.split(",")
    .map((v) => v.trim())
    .filter(Boolean),
  webhooksAllowPrivate: config.WEBHOOKS_ALLOW_PRIVATE,
});

const options = {
  connectionString: config.DATABASE_URL,
  concurrency: config.WORKER_CONCURRENCY,
  noHandleSignals: false,
  taskList: {
    [SYSTEM_EMAIL_TASK]: systemEmailTask(mailer, config.EMAIL_FROM),
    [MAINTENANCE_TASK]: maintenanceTask,
    [OPS_HEALTH_TASK]: opsHealthTask(),
    ...audienceTasks(handlers),
    ...segmentTasks(handlers),
    ...trackingTasks(handlers),
    ...messagingTasks(handlers),
    ...campaignTasks(handlers),
    ...journeyTasks(handlers),
    ...integrationTasks(handlers),
  },
  crontab: [
    `17 * * * * ${MAINTENANCE_TASK}`,
    `23 * * * * ${AUDIENCE_CLEANUP_TASK}`,
    `7 * * * * ${SEGMENTS_SCHEDULE_TASK}`,
    `* * * * * ${TIMELINE_PROJECT_TASK}`,
    `41 * * * * ${TRACKING_MAINTENANCE_TASK}`,
    `29 * * * * ${SENDING_DOMAINS_CHECK_TASK}`,
    `53 * * * * ${MESSAGING_MAINTENANCE_TASK}`,
    `13 2 * * * ${SEND_TIERS_REVIEW_TASK}`,
    `* * * * * ${WEBHOOK_FANOUT_TASK}`,
    `* * * * * ${JOURNEY_ROUTE_TASK}`,
    `*/5 * * * * ${JOURNEY_DATES_TASK}`,
    `47 * * * * ${WEBHOOKS_MAINTENANCE_TASK}`,
    `* * * * * ${OPS_HEALTH_TASK}`,
  ].join("\n"),
};

// The database may still be starting (or migrating) when the worker starts: wait for it for up to a
// minute instead of crashing, so a deployment does not depend on start-up order.
async function start(attempt = 1): Promise<Awaited<ReturnType<typeof run>>> {
  try {
    return await run(options);
  } catch (err) {
    if (attempt >= 30) throw err;
    console.warn(`Database not ready (${(err as Error).message}); retrying in 2 seconds`);
    await new Promise((r) => setTimeout(r, 2000));
    return start(attempt + 1);
  }
}

const runner = await start();
console.log(`VEYRA Marketing worker running (cell ${config.CELL_ID})`);
await runner.promise;
await pool.end();
