import { expect, test } from "@playwright/test";
import { signUpWithOrganization } from "./helpers";

/**
 * SMS and WhatsApp templates (Phase 6): the counter and checks as you type, and a test send that
 * lands in the test inbox (no provider is connected, so nothing reaches a phone).
 */
test("write an SMS, fix its issues and send a test to the test inbox", async ({ page }) => {
  await signUpWithOrganization(page, { name: "Asha Rao", org: "Mysore Silks" });
  await page.goto("/content/text-messages");
  await expect(page.getByText("never to a phone")).toBeVisible();

  await page.getByRole("button", { name: "New text template" }).click();
  const form = page.getByRole("form", { name: "New text template" });
  await form.getByLabel("Name").fill("Festival sale");
  await form.getByRole("button", { name: "Create" }).click();

  const editor = page.getByRole("region", { name: "Text template" });
  await editor.getByLabel("Message").fill("Hi {{ contact.first_name }}, silk sarees 30% off this week");
  await expect(editor.getByRole("status", { name: "Issues" })).toContainText("opt out");
  await expect(editor.getByTestId("text-length")).toContainText("1 part");

  await editor
    .getByLabel("Message")
    .fill("Hi {{ contact.first_name }}, silk sarees 30% off this week. Reply STOP to opt out");
  await expect(editor.getByRole("status", { name: "Issues" })).toHaveCount(0);
  await expect(editor.getByTestId("text-preview")).not.toContainText("{{");
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor.getByRole("button", { name: "Save" })).toBeDisabled();

  await editor.getByLabel("Test to (phone)").fill("+91 98765 43210");
  await editor.getByRole("button", { name: "Send test" }).click();
  await expect(editor.getByText("It was not sent to a phone")).toBeVisible();
  await expect(page.getByRole("cell", { name: "Ready" })).toBeVisible();

  await page.goto("/content/test-inbox");
  const texts = page.getByRole("list", { name: "Captured texts" });
  await expect(texts).toContainText("SMS to +919876543210");
  await expect(texts).toContainText("silk sarees 30% off this week. Reply STOP to opt out");
});
