import { expect, test } from "@playwright/test";
import { signUpWithOrganization } from "./helpers";

/**
 * The journey builder (Phase 4 slice 4b): a journey from a blank draft, with the issues that block
 * publishing, the trigger, steps added on the canvas, publishing, and a contact going through it
 * when the worker routes the tag event.
 */
test("journey: build on the canvas, publish, and a contact goes through it", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await signUpWithOrganization(page, { name: "Arjun Rao", org: "Monsoon Tea" });

  for (const tag of ["Trial", "Onboarded"]) {
    await page.goto("/audience/tags");
    await page.getByRole("textbox", { name: "New tag" }).fill(tag);
    await page.getByRole("button", { name: "Add tag" }).click();
    await expect(page.getByText(tag, { exact: true }).first()).toBeVisible();
  }

  await page.getByRole("link", { name: "Journeys" }).click();
  await expect(page.getByRole("heading", { name: "No journeys yet" })).toBeVisible();
  await page.getByRole("button", { name: "New journey" }).click();
  await page.getByLabel("Name").fill("Trial welcome");
  await page.getByRole("button", { name: "Create journey" }).click();
  await expect(page.getByRole("heading", { name: "Trial welcome" })).toBeVisible();
  const issues = page.getByTestId("journey-issues");
  await expect(issues).toContainText("Choose what starts the journey");
  await expect(issues).toContainText("Add at least one step");

  // Trigger: the Trial tag.
  await page.getByRole("tab", { name: "Trigger and rules" }).click();
  await page.getByLabel("Starts when").selectOption({ label: "A tag is added" });
  await page.getByLabel("Which tag").selectOption({ label: "Trial" });

  // Steps: add the Onboarded tag, then wait a day.
  await page.getByRole("tab", { name: "Steps" }).click();
  await page.getByLabel("First step").selectOption({ label: "Add tag" });
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "Step settings" });
  await panel.getByLabel("Tag", { exact: true }).selectOption({ label: "Onboarded" });
  await panel.getByLabel("Next step", { exact: true }).selectOption({ label: "Wait" });
  await panel.getByRole("button", { name: "Add", exact: true }).click();
  await expect(panel.getByRole("heading", { name: "Wait" })).toBeVisible();
  await expect(page.getByTestId("node-add-tag-1")).toContainText("Onboarded");
  await expect(page.getByTestId("node-wait-1")).toContainText("1 day");

  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("Draft saved")).toBeVisible();
  await expect(issues).toHaveCount(0);
  // Publishing shows what changes first.
  await page.getByRole("button", { name: "Publish…" }).click();
  const confirm = page.getByRole("dialog", { name: "Publish this journey" });
  await expect(confirm.getByTestId("publish-changes")).toContainText("First version");
  await confirm.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByText("Published: new contacts start on this version")).toBeVisible();
  await expect(page.getByText("Active · v1")).toBeVisible();

  // A contact gets the Trial tag; the worker starts the journey within a minute.
  await page.goto("/audience/contacts");
  await page.getByRole("button", { name: "Add contact" }).click();
  await page.getByLabel("Email").fill("meera@example.test");
  await page.getByLabel("First name").fill("Meera");
  await page.getByRole("button", { name: "Create contact" }).click();
  await expect(page.getByRole("heading", { name: "Meera" })).toBeVisible();
  await page.getByLabel("Tag name").fill("Trial");
  await page.getByRole("button", { name: "Add tag" }).click();
  await expect(page.getByRole("button", { name: "Remove tag Trial" })).toBeVisible();
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("button", { name: "Remove tag Onboarded" })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 150_000, intervals: [5_000] });

  await page.getByRole("link", { name: "Journeys" }).click();
  await page.getByRole("link", { name: "Trial welcome" }).click();
  await page.getByRole("tab", { name: /Contacts/ }).click();
  const row = page.getByRole("row", { name: /meera@example\.test/ });
  await expect(row).toContainText("Waiting");
  await row.getByRole("button", { name: "Show steps" }).click();
  await expect(page.getByRole("list", { name: "Steps taken" })).toContainText("add-tag-1");
  await expect(page.getByRole("list", { name: "Steps taken" })).toContainText("Tag added");

  // Monitoring (4c): totals and counts on each step.
  await expect(page.getByTestId("journey-totals")).toContainText("Entered");
  await page.getByRole("tab", { name: "Steps" }).click();
  await expect(page.getByTestId("stats-wait-1")).toContainText("1 here");

  // A test run follows the draft for one contact and changes nothing.
  await page.getByRole("tab", { name: "Test" }).click();
  await page.getByLabel("Find a contact").fill("meera");
  await page.getByRole("button", { name: "Find" }).click();
  await page.getByRole("radio", { name: "meera@example.test" }).check();
  await page.getByRole("button", { name: "Run test" }).click();
  const steps = page.getByRole("list", { name: "Test steps" });
  await expect(steps).toContainText("add-tag-1");
  await expect(steps).toContainText("wait-1");

  // A second version: the dialog lists the change, and the contact can move to it.
  await page.getByRole("tab", { name: "Steps" }).click();
  await page.getByTestId("node-wait-1").click();
  const panel2 = page.getByRole("complementary", { name: "Step settings" });
  await panel2.getByLabel("Name on the canvas").fill("Give them a day");
  await page.getByRole("button", { name: "Publish…" }).click();
  await expect(confirm.getByTestId("publish-changes")).toContainText("Changed: Give them a day (wait-1)");
  await confirm.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByText("Active · v2")).toBeVisible();
  await page.getByRole("tab", { name: "Versions" }).click();
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Move contacts to v2" }).click();
  await expect(page.getByText("1 contact(s) moved to v2.")).toBeVisible();
});
