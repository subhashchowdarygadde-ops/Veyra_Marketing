import { expect, test } from "@playwright/test";
import { signUpWithOrganization } from "./helpers";

/**
 * Audience and consent in the browser (Phase 2 slice 2a): a contact is created without consent, gets
 * consent recorded with proof, is tagged, listed and given a custom field, then suppressed and erased.
 */
test("contacts, consent, tags, lists, custom fields and suppression", async ({ page }) => {
  await signUpWithOrganization(page, { name: "Asha Rao", org: "Monsoon Media" });

  // Organization-wide set-up.
  await page.goto("/settings/contact-fields");
  await page.getByLabel("Label").fill("Plan tier");
  await page.getByLabel("Type").selectOption("single_select");
  await page.getByLabel("Options").fill("Gold, Silver");
  await page.getByRole("button", { name: "Add field" }).click();
  await expect(page.getByRole("cell", { name: "plan_tier" })).toBeVisible();

  await page.goto("/settings/subscription-topics");
  await page.getByLabel("Topic name").fill("Monthly news");
  await page.getByLabel("Subscribe new opt-ins to this topic").check();
  await page.getByRole("button", { name: "Add topic" }).click();
  await expect(page.getByRole("cell", { name: "Subscribed by default" })).toBeVisible();

  // Audience is available now; the list starts empty.
  await page.getByRole("link", { name: "Audience" }).click();
  await expect(page.getByRole("heading", { name: "No contacts yet" })).toBeVisible();
  await page.getByRole("button", { name: "Add contact" }).click();
  await page.getByLabel("Email").fill("meera@example.test");
  await page.getByLabel("First name").fill("Meera");
  await page.getByLabel("Last name").fill("Iyer");
  await page.getByRole("button", { name: "Create contact" }).click();
  await expect(page.getByRole("heading", { name: "Meera Iyer" })).toBeVisible();

  const consent = page.getByRole("region", { name: "Marketing consent" });
  await expect(consent.getByText("No consent").first()).toBeVisible();
  await page.getByLabel("How was this given or withdrawn?").fill("Ticked the box at the webinar sign-up");
  await page.getByRole("button", { name: "Record consent" }).click();
  await expect(consent.getByText("Subscribed", { exact: true })).toBeVisible();
  await expect(consent.getByText("Monthly news (Email): subscribed")).toBeVisible();
  // Two ledger rows with the same proof: the channel and the topic subscribed by default.
  await expect(
    page.getByRole("region", { name: "Consent history" }).getByText("Ticked the box at the webinar sign-up"),
  ).toHaveCount(2);

  await page.getByLabel("Tag name").fill("VIP");
  await page.getByRole("button", { name: "Add tag" }).click();
  await expect(page.getByRole("button", { name: "Remove tag VIP" })).toBeVisible();

  await page.getByLabel("Plan tier").selectOption("gold");
  await page.getByLabel("Lifecycle stage").selectOption("lead");
  await page.getByRole("button", { name: "Save contact" }).click();
  await expect(page.getByText("Contact saved.")).toBeVisible();

  // Lists.
  await page.getByRole("link", { name: "Lists" }).click();
  await page.getByLabel("List name").fill("Webinar attendees");
  await page.getByRole("button", { name: "Create list" }).click();
  await expect(page.getByRole("link", { name: "Webinar attendees" })).toBeVisible();

  // Find the contact by search and tag, then add to the list in bulk.
  await page.getByRole("link", { name: "Contacts" }).click();
  await page.getByLabel("Search contacts").fill("meera");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByText("1 contact", { exact: true })).toBeVisible();
  await page.getByLabel("Select Meera Iyer").check();
  await page.getByLabel("List to add to").selectOption({ label: "Webinar attendees" });
  await page.getByRole("button", { name: "Add to list" }).click();
  await expect(page.getByText("Added 1 contact to the list.")).toBeVisible();
  await page.getByLabel("View name").fill("Meeras");
  await page.getByRole("button", { name: "Save view" }).click();
  await expect(page.getByText('Saved view "Meeras".')).toBeVisible();

  await page.getByRole("link", { name: "Lists" }).click();
  await expect(
    page.getByRole("row", { name: /Webinar attendees/ }).getByRole("cell", { name: "1", exact: true }),
  ).toBeVisible();

  // Suppression wins over consent.
  await page.getByRole("link", { name: "Suppressions" }).click();
  await page.getByLabel("Email address").fill("MEERA@example.test");
  await page.getByLabel("Reason").selectOption("legal");
  await page.getByRole("button", { name: "Suppress" }).click();
  await expect(page.getByRole("cell", { name: "m***@example.test" })).toBeVisible();

  await page.getByRole("link", { name: "Contacts" }).click();
  await page.getByRole("link", { name: "Meera Iyer" }).click();
  await expect(
    page.getByRole("region", { name: "Marketing consent" }).getByText("Suppressed", { exact: true }),
  ).toBeVisible();

  // Erasure.
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Delete contact" }).click();
  await expect(page.getByRole("heading", { name: "No contacts yet" })).toBeVisible();
});
