import { buildApp } from "./app.js";
import { loadConfig } from "./config/env.js";
import { systemClock } from "./shared/clock.js";
import { createDb } from "./shared/db.js";
import { createErrorReporter } from "./shared/error-reporting.js";

const config = loadConfig();
const errorReporter = createErrorReporter({
  dsn: config.SENTRY_DSN || undefined,
  environment: config.SENTRY_ENVIRONMENT ?? config.NODE_ENV,
  release: config.SENTRY_RELEASE,
  service: "api",
  tracesSampleRate: config.SENTRY_TRACES_SAMPLE_RATE,
});
const { db } = createDb(config.DATABASE_URL, config.DB_POOL_MAX);
const { app } = await buildApp({ config, db, clock: systemClock, errorReporter });

process.on("unhandledRejection", (reason) => {
  app.log.error({ err: reason }, "unhandled rejection");
  errorReporter.capture(reason, { route: "process" });
});
process.on("uncaughtException", (err) => {
  app.log.fatal({ err }, "uncaught exception");
  errorReporter.capture(err, { route: "process" });
  void errorReporter.flush().finally(() => process.exit(1));
});

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "shutting down");
  await app.close();
  await db.destroy();
  await errorReporter.flush();
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

await app.listen({ port: config.API_PORT, host: "0.0.0.0" });
app.log.info(
  { cell: config.CELL_ID, region: config.AWS_REGION, errorMonitoring: errorReporter.enabled },
  "VEYRA Marketing API listening",
);
