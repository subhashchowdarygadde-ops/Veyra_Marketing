import { buildApp } from "./app.js";
import { loadConfig } from "./config/env.js";
import { systemClock } from "./shared/clock.js";
import { createDb } from "./shared/db.js";

const config = loadConfig();
const { db } = createDb(config.DATABASE_URL, config.DB_POOL_MAX);
const { app } = await buildApp({ config, db, clock: systemClock });

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "shutting down");
  await app.close();
  await db.destroy();
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

await app.listen({ port: config.API_PORT, host: "0.0.0.0" });
app.log.info({ cell: config.CELL_ID, region: config.AWS_REGION }, "VEYRA Marketing API listening");
