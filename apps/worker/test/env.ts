/** The worker tests use their own database so they can run alongside the API tests. */
export const OWNER_URL =
  process.env.TEST_WORKER_DATABASE_OWNER_URL ??
  (
    process.env.TEST_DATABASE_OWNER_URL ??
    "postgres://veyra_marketing_owner:owner_dev@localhost:5432/veyra_marketing_test"
  ).replace(/\/[^/]+$/, "/veyra_marketing_worker_test");
export const APP_PASSWORD = process.env.TEST_DATABASE_APP_PASSWORD ?? "app_test";
export function appUrl() {
  const u = new URL(OWNER_URL);
  u.username = "veyra_marketing_app";
  u.password = APP_PASSWORD;
  return u.toString();
}
