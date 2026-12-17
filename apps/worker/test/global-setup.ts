import { migrateUp, resetDatabase } from "@veyra-marketing/database/migrator";
import { OWNER_URL, APP_PASSWORD } from "./env.js";

export default async function setup() {
  await resetDatabase(OWNER_URL);
  await migrateUp({ ownerUrl: OWNER_URL, appPassword: APP_PASSWORD, log: () => {} });
}
