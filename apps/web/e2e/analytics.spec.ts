import { expect, test } from "@playwright/test";
import { signUpWithOrganization } from "./helpers";

/**
 * Analytics (Phase 7): a conversion sent by another system with an API key shows up under
 * Conversions and revenue, unattributed because no email was clicked.
 */
test("a conversion recorded through the API appears in Analytics", async ({ page }) => {
  await signUpWithOrganization(page, { name: "Kiran Shetty", org: "Udupi Foods" });
  await page.goto("/analytics");
  await expect(page.getByText("No conversions in this period")).toBeVisible();

  const csrf = decodeURIComponent((await page.context().cookies()).find((c) => c.name === "vm_csrf")!.value);
  const key = await page.request.post("/api/v1/api-keys", {
    headers: { "x-csrf-token": csrf },
    data: { name: "Shop", permissions: ["conversions.write"] },
  });
  expect(key.status()).toBe(201);
  const secret = (await key.json()).data.secret as string;
  const recorded = await page.request.post("/api/v1/conversions", {
    headers: { authorization: `Bearer ${secret}`, cookie: "" },
    data: { source: "shop", external_id: "order-1", name: "purchase", value: 1499, currency: "INR" },
  });
  expect(recorded.status()).toBe(201);

  await page.reload();
  await expect(page.getByTestId("revenue-conversions")).toHaveText("1");
  await expect(page.getByText("Value (INR)")).toBeVisible();
  await expect(page.getByRole("region", { name: "Conversions and revenue" }).getByText("0.0%")).toBeVisible();
});
