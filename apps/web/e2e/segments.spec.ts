import { expect, test } from "@playwright/test";
import { signUpWithOrganization } from "./helpers";

/**
 * Segments in the browser (Phase 2 slice 2c), with the real worker: rules are built, counted before
 * saving, the segment is refreshed in the background, and its members open in the contacts list.
 */
test("build a segment, count it, and see its members after the refresh", async ({ page }) => {
  await signUpWithOrganization(page, { name: "Anil Kumar", org: "Kerala Spices" });

  for (const [email, first, last] of [
    ["anu@kerala.test", "Anu", "Pillai"],
    ["joe@elsewhere.test", "Joe", "Thomas"],
  ]) {
    await page.goto("/audience/contacts");
    await page.getByRole("button", { name: "Add contact" }).click();
    await page.getByLabel("Email").fill(email!);
    await page.getByLabel("First name").fill(first!);
    await page.getByLabel("Last name").fill(last!);
    await page.getByRole("button", { name: "Create contact" }).click();
    await expect(page.getByRole("heading", { name: `${first} ${last}` })).toBeVisible();
  }

  await page.goto("/audience/segments");
  await expect(page.getByRole("heading", { name: "No segments yet" })).toBeVisible();
  await page.getByRole("link", { name: "New segment" }).click();
  await page.getByLabel("Segment name").fill("Kerala customers");
  const condition = page.getByRole("group", { name: "Condition" });
  await condition.getByLabel("Field").selectOption("email");
  await condition.getByLabel("Operator").selectOption("ends_with");
  await condition.getByLabel("Value").fill("@kerala.test");
  await page.getByRole("button", { name: "Count matching contacts" }).click();
  await expect(page.getByRole("status").getByText("contact matches right now")).toBeVisible();
  await expect(
    page.getByRole("table", { name: "Sample of matching contacts" }).getByText("anu@kerala.test"),
  ).toBeVisible();

  // A rule the API refuses is reported next to its condition.
  await condition.getByLabel("Value").fill("");
  await page.getByRole("button", { name: "Create segment" }).click();
  await expect(condition.getByRole("alert")).toHaveText("Enter text");
  await condition.getByLabel("Value").fill("@kerala.test");
  await page.getByRole("button", { name: "Create segment" }).click();

  await expect(page.getByRole("heading", { name: "Kerala customers" })).toBeVisible();
  // The worker refreshes the membership in the background.
  await expect(page.getByText("Up to date")).toBeVisible({ timeout: 30_000 });
  const members = page.getByRole("table", { name: "Segment members" });
  await expect(members.getByRole("link", { name: "Anu Pillai" })).toBeVisible();
  await expect(members.getByText("joe@elsewhere.test")).toHaveCount(0);
  await expect(page.getByRole("table", { name: "Refresh history" }).getByText("Saved")).toBeVisible();

  await page.getByRole("link", { name: "Open in contacts" }).click();
  await expect(page.getByRole("link", { name: "Anu Pillai" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Joe Thomas" })).toHaveCount(0);

  await page.goto("/audience/segments");
  await expect(page.getByRole("link", { name: "Kerala customers" })).toBeVisible();
});
