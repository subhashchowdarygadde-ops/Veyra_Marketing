import { expect, test } from "@playwright/test";
import { signUpWithOrganization } from "./helpers";

/**
 * Home v1 (Phase 3 slice 3d part 3): a new organization is asked to add a sending domain; once a
 * domain is added (and verified, in development), the item goes away; the KPI strip shows real
 * counts and changes period.
 */
test("home: needs attention, numbers and coming up", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await signUpWithOrganization(page, { name: "Meera Iyer", org: "Chennai Looms" });

  await page.goto("/home");
  await expect(page.getByRole("heading", { name: "Welcome, Meera Iyer" })).toBeVisible();
  const attention = page.getByRole("list", { name: "Needs attention" });
  await expect(attention.getByRole("listitem")).toHaveCount(1);
  await expect(attention).toContainText("Add a sending domain");
  await attention.getByRole("link", { name: "Add a domain" }).click();
  await expect(page).toHaveURL(/\/settings\/sending-domains$/);
  // Free mailbox providers cannot be sending domains.
  await page.getByLabel("Domain").fill("gmail.com");
  await page.getByRole("button", { name: "Add domain" }).click();
  await expect(page.getByText("cannot be sent as a free mailbox provider")).toBeVisible();
  await page.getByLabel("Domain").fill("chennai-looms.test");
  await page.getByRole("button", { name: "Add domain" }).click();
  await expect(page.getByRole("row", { name: /chennai-looms\.test/ }).first()).toContainText("Verified");

  // A contact created now counts in the audience and as new.
  await page.goto("/audience/contacts");
  await page.getByRole("button", { name: "Add contact" }).click();
  await page.getByLabel("Email").fill("kavya@example.test");
  await page.getByLabel("First name").fill("Kavya");
  await page.getByRole("button", { name: "Create contact" }).click();
  await expect(page.getByRole("heading", { name: "Kavya" })).toBeVisible();

  await page.goto("/home");
  await expect(page.getByText("Nothing needs your attention right now.")).toBeVisible();
  await expect(page.getByTestId("kpi-audience")).toHaveText("1");
  await expect(page.getByTestId("kpi-new_contacts")).toHaveText("1");
  await expect(page.getByTestId("kpi-sent")).toHaveText("0");
  await expect(page.getByTestId("kpi-delivery_rate")).toHaveText("—");
  await expect(page.getByText("Conversions need goals")).toBeVisible();
  await page.getByLabel("Period").selectOption("7");
  await expect(page.getByTestId("kpi-new_contacts")).toHaveText("1");

  await expect(page.getByRole("heading", { name: "Coming up" })).toBeVisible();
  await expect(page.getByText("No campaigns are scheduled.")).toBeVisible();

  // A new organization starts at the first daily sending limit.
  await page.goto("/settings/sending-policy");
  await expect(page.getByTestId("daily-limit")).toHaveText("500");
});
