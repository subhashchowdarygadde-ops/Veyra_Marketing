/**
 * Test database. The owner must NOT be a superuser (superusers skip row-level security and would
 * hide isolation bugs); docs/development/DEVELOPER_GUIDE.md shows how to create it locally.
 */
export const TEST_OWNER_URL =
  process.env.TEST_DATABASE_OWNER_URL ??
  "postgres://veyra_marketing_owner:owner_dev@localhost:5432/veyra_marketing_test";
export const TEST_APP_PASSWORD = process.env.TEST_DATABASE_APP_PASSWORD ?? "app_test";

export function testAppUrl(): string {
  const url = new URL(TEST_OWNER_URL);
  url.username = "veyra_marketing_app";
  url.password = TEST_APP_PASSWORD;
  return url.toString();
}
