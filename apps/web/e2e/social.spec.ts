import { expect, test } from "@playwright/test";
import { signUpWithOrganization } from "./helpers";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/**
 * Social posts (Phase 6, SOC-01): a draft for several networks, counted the way each network counts,
 * fixed until it meets every network's rules, planned on the calendar and sent for review.
 */
test("write, fix, schedule and send a social post for review", async ({ page }) => {
  await signUpWithOrganization(page, { name: "Ravi Menon", org: "Kochi Spice Co" });
  await page.goto("/social");
  await expect(page.getByRole("heading", { name: "Social", level: 1 })).toBeVisible();
  await expect(page.getByText("nothing is posted for you")).toBeVisible();

  await page.getByRole("button", { name: "New post", exact: true }).click();
  const create = page.getByRole("form", { name: "New post" });
  await create.getByLabel("Instagram").check();
  await create.getByLabel("X", { exact: true }).check();
  await create.getByRole("button", { name: "Create draft" }).click();

  const editor = page.getByRole("region", { name: "Post" });
  await expect(editor.getByText("Draft", { exact: true })).toBeVisible();
  await editor.getByLabel("Text").fill("Pepper harvest is in! ".repeat(15));
  await expect(editor.getByTestId("post-counts")).toContainText("X 330/280");
  await editor.getByRole("button", { name: "Save" }).click();
  const issues = editor.getByRole("status", { name: "Issues" });
  await expect(issues).toContainText("X");
  await expect(issues).toContainText("Instagram");
  await expect(editor.getByRole("button", { name: "Send for review" })).toBeDisabled();

  await editor.getByLabel("Text").fill("Pepper harvest is in! Fresh Malabar pepper this week.");
  await editor
    .locator('input[type="file"]')
    .setInputFiles({ name: "pepper.png", mimeType: "image/png", buffer: PNG });
  await expect(editor.getByRole("button", { name: "Remove" })).toBeVisible();
  const when = new Date(Date.now() + 3 * 86_400_000);
  const local = `${when.toISOString().slice(0, 10)}T10:30`;
  await editor.getByLabel(/^Time/).fill(local);
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(issues).toHaveCount(0);

  const day = page.getByRole("gridcell", { name: local.slice(0, 10) });
  if (local.slice(0, 7) !== new Date().toISOString().slice(0, 7))
    await page.getByRole("button", { name: "Next month" }).click();
  await expect(day.getByRole("button", { name: /10:30 Pepper harvest/ })).toBeVisible();

  await editor.getByRole("button", { name: "Send for review" }).click();
  await expect(editor.getByText("In review", { exact: true })).toBeVisible();
  await expect(editor.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await expect(editor.getByText("someone else with permission to publish approves it")).toBeVisible();

  await editor.getByLabel("Ask for changes").fill("Mention the price");
  await editor.getByRole("button", { name: "Send back" }).click();
  await expect(editor.getByText("Changes requested: Mention the price")).toBeVisible();
});
