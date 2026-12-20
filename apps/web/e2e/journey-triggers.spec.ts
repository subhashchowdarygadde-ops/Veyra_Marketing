import { expect, test } from "@playwright/test";
import { signUpWithOrganization } from "./helpers";

/**
 * Journey triggers and steps added in Phase 4 slice 4d: a date trigger (anniversary of a custom
 * date field), an event-name wait and a team notification, saved and published without issues.
 */
test("journey: date trigger, tracked-event wait and team notification", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await signUpWithOrganization(page, { name: "Kavya Iyer", org: "Saffron Studio" });

  // A date field to start the journey from (the contact fields page is covered by its own spec).
  const status = await page.evaluate(async () => {
    const csrf = document.cookie
      .split("; ")
      .find((c) => c.startsWith("vm_csrf="))
      ?.slice("vm_csrf=".length);
    const r = await fetch("/api/v1/custom-fields", {
      method: "POST",
      headers: { "content-type": "application/json", "x-csrf-token": decodeURIComponent(csrf ?? "") },
      body: JSON.stringify({ key: "birthday", label: "Birthday", data_type: "date" }),
    });
    return r.status;
  });
  expect(status).toBe(201);

  await page.goto("/journeys");
  await page.getByRole("button", { name: "New journey" }).click();
  await page.getByLabel("Name").fill("Birthday wishes");
  await page.getByRole("button", { name: "Create journey" }).click();
  await expect(page.getByRole("heading", { name: "Birthday wishes" })).toBeVisible();

  await page.getByRole("tab", { name: "Trigger and rules" }).click();
  await page.getByLabel("Starts when").selectOption({ label: "A date comes round" });
  await page.getByLabel("Which date").selectOption({ label: "Birthday" });
  await page.getByLabel("Days before (−) or after (+)").fill("-1");
  await expect(page.getByText("Contacts enter 1 day before the date at 09:00.")).toBeVisible();

  await page.getByRole("tab", { name: "Steps" }).click();
  await page.getByLabel("First step").selectOption({ label: "Notify the team" });
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "Step settings" });
  await expect(panel.getByRole("checkbox", { name: "Kavya Iyer" })).toBeChecked();
  await panel.getByLabel("Subject").fill("Birthday tomorrow: {{ contact.first_name }}");
  await panel.getByLabel("Next step", { exact: true }).selectOption({ label: "Wait for an event" });
  await panel.getByRole("button", { name: "Add", exact: true }).click();
  await panel
    .getByLabel("Wait until the contact")
    .selectOption({ label: "does something your website or app tracks" });
  await panel.getByLabel("Event name").fill("coupon.redeemed");
  await expect(page.getByTestId("node-notify-1")).toContainText("Email Kavya Iyer");
  await expect(page.getByTestId("node-wait-for-event-1")).toContainText("coupon.redeemed");

  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("Draft saved")).toBeVisible();
  await expect(page.getByTestId("journey-issues")).toHaveCount(0);
  await page.getByRole("button", { name: "Publish…" }).click();
  await page
    .getByRole("dialog", { name: "Publish this journey" })
    .getByRole("button", { name: "Publish", exact: true })
    .click();
  await expect(page.getByText("Active · v1")).toBeVisible();
  await expect(
    page.getByText("A date comes round: Birthday (each year), 1 day before, at 09:00"),
  ).toBeVisible();
});
