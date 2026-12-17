import { migrateUp, resetDatabase } from "@veyra-marketing/database/migrator";
import { TEST_APP_PASSWORD, TEST_OWNER_URL } from "./env.js";

/** One fresh database per test run, migrated exactly as in production (non-superuser owner). */
export default async function setup() {
  await resetDatabase(TEST_OWNER_URL);
  await migrateUp({ ownerUrl: TEST_OWNER_URL, appPassword: TEST_APP_PASSWORD, log: () => {} });
}
