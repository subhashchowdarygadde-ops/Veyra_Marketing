import { migrateDown, migrateUp, resetDatabase } from "./migrator.js";

const ownerUrl = process.env.DATABASE_OWNER_URL;
if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is required");
const appPassword = process.env.DATABASE_APP_PASSWORD;
const cmd = process.argv[2] ?? "up";

if (cmd === "up") await migrateUp({ ownerUrl, appPassword });
else if (cmd === "down") await migrateDown({ ownerUrl });
else if (cmd === "reset") {
  await resetDatabase(ownerUrl);
  await migrateUp({ ownerUrl, appPassword });
} else throw new Error(`Unknown command ${cmd}`);
