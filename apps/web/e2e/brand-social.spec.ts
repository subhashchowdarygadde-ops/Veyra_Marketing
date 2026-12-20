import { expect, test } from "@playwright/test";
import { signUpWithOrganization } from "./helpers";

/** Brand kits (Phase 6): social links in the kit, shown by the Social links block. */
test("social links from the brand kit appear in the Social links block", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await signUpWithOrganization(page, { name: "Arjun Pillai", org: "Coir Works" });

  await page.goto("/content/brand-kits");
  await page.getByRole("button", { name: "Add social link" }).click();
  await page.getByLabel("Network").selectOption({ label: "Instagram" });
  await page.getByLabel("Address").fill("instagram.com/coirworks");
  await page.getByRole("button", { name: "Save brand kit" }).click();
  await expect(page.getByText("Use a full https:// address")).toBeVisible();
  await page.getByLabel("Address").fill("https://instagram.com/coirworks");
  await page.getByRole("button", { name: "Save brand kit" }).click();
  await expect(page.getByText("Brand kit saved.")).toBeVisible();

  await page.goto("/content/templates");
  await page.getByRole("button", { name: "New template" }).click();
  await page.getByLabel("Name").fill("Newsletter");
  await page.getByRole("button", { name: "Create template" }).click();
  await expect(page.getByRole("heading", { name: "Newsletter" })).toBeVisible();
  await page.getByRole("button", { name: "Add Social links block" }).click();
  await expect(page.getByRole("heading", { name: "Social links" })).toBeVisible();
  await expect(page.getByText("Instagram", { exact: true }).first()).toBeVisible();
});
