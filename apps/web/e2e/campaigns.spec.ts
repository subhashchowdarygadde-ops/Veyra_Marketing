import { expect, test } from "@playwright/test";
import pg from "pg";
import { signUpWithOrganization } from "./helpers";

/**
 * A campaign end to end (Phase 3 slice 3c part 1): the brand's postal address, a sender, a contact
 * with consent in a list; then the campaign checklist, readiness, a test, launch, the email in the
 * test inbox (capture mode) and the recipient unsubscribing through the link in it.
 */
test("campaign: checklist, readiness, test, launch, unsubscribe", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  const email = await signUpWithOrganization(page, { name: "Leela Nair", org: "Kerala Spices" });

  // The brand's postal address goes in every marketing email.
  await page.goto("/settings/brands");
  await page.getByRole("button", { name: "Edit" }).click();
  const edit = page.getByRole("form", { name: "Edit brand" });
  await edit.getByLabel("Street address").fill("12 MG Road");
  await edit.getByLabel("City").fill("Kochi");
  await edit.getByLabel("Postal code").fill("682001");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("cell", { name: /12 MG Road, Kochi 682001, IN/ })).toBeVisible();

  await page.goto("/settings/sending-domains");
  await page.getByLabel("Domain").fill("kerala-spices.test");
  await page.getByRole("button", { name: "Add domain" }).click();
  await expect(page.getByRole("row", { name: /kerala-spices\.test/ }).first()).toContainText("Verified");
  await page.goto("/settings/senders");
  await page.getByLabel("From name").fill("Kerala Spices");
  await page.getByLabel("From address").fill("hello@kerala-spices.test");
  await page.getByRole("button", { name: "Add sender address" }).click();
  await expect(page.getByRole("row", { name: /hello@kerala-spices\.test/ })).toContainText("Verified");

  // One contact with email consent, in a list.
  await page.goto("/audience/contacts");
  await page.getByRole("button", { name: "Add contact" }).click();
  await page.getByLabel("Email").fill("priya@example.test");
  await page.getByLabel("First name").fill("Priya");
  await page.getByRole("button", { name: "Create contact" }).click();
  await expect(page.getByRole("heading", { name: "Priya" })).toBeVisible();
  await page.getByLabel("How was this given or withdrawn?").fill("Signed up at the Kochi store");
  await page.getByRole("button", { name: "Record consent" }).click();
  await expect(
    page.getByRole("region", { name: "Marketing consent" }).getByText("Subscribed", { exact: true }),
  ).toBeVisible();
  await page.goto("/audience/lists");
  await page.getByLabel("List name").fill("Spice club");
  await page.getByRole("button", { name: "Create list" }).click();
  await expect(page.getByRole("link", { name: "Spice club" })).toBeVisible();
  await page.goto("/audience/contacts");
  await page.getByLabel("Select Priya").check();
  await page.getByLabel("List to add to").selectOption({ label: "Spice club" });
  await page.getByRole("button", { name: "Add to list" }).click();
  await expect(page.getByText("Added 1 contact to the list.")).toBeVisible();

  // The campaign.
  await page.getByRole("link", { name: "Campaigns" }).click();
  await expect(page.getByRole("heading", { name: "No campaigns yet" })).toBeVisible();
  await page.getByRole("button", { name: "New campaign" }).click();
  await page.getByLabel("Name").fill("Onam offer");
  await page.getByRole("button", { name: "Create campaign" }).click();
  await expect(page.getByRole("heading", { name: "Onam offer" })).toBeVisible();
  const readiness = page.getByTestId("readiness");
  await expect(readiness).toContainText("Choose at least one list or segment");

  const checklist = page.getByRole("form", { name: "Campaign checklist" });
  await checklist
    .getByRole("group", { name: "Send to" })
    .getByLabel(/Spice club/)
    .check();
  await checklist.getByLabel("From").selectOption({ label: "Kerala Spices <hello@kerala-spices.test>" });
  await checklist.getByLabel("Subject", { exact: true }).fill("Onam offer for {{ contact.first_name }}");
  await expect(checklist.getByRole("checkbox", { name: /^Track clicks/ })).toBeChecked();
  await checklist.getByRole("checkbox", { name: /^Track opens/ }).check();
  await checklist.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  await expect(page.getByTestId("eligible-count")).toHaveText("1");
  await expect(readiness).toContainText("Content:");

  // A subject line test (Phase 7) needs a different subject B and at least 100 recipients.
  const abBox = checklist.getByRole("checkbox", { name: /^Test two subject lines/ });
  await abBox.check();
  await checklist.getByLabel("Subject B").fill("Onam offer for {{ contact.first_name }}");
  await checklist.getByRole("button", { name: "Save" }).click();
  await expect(readiness).toContainText("Write a subject B that differs from subject A");
  await expect(readiness).toContainText("The audience is under 100");
  await checklist.getByLabel("Subject B").fill("Last days of the Onam offer");
  await checklist.getByRole("button", { name: "Save" }).click();
  await expect(readiness).not.toContainText("Write a subject B");
  await abBox.uncheck();
  await checklist.getByRole("button", { name: "Save" }).click();
  await expect(readiness).not.toContainText("The audience is under 100");

  // Fix the starter email: no logo in the brand kit, and a real link on the button.
  await page.getByRole("link", { name: "Edit content" }).click();
  await expect(page.getByRole("heading", { name: "Content: Onam offer" })).toBeVisible();
  const logo = page.locator(".canvas-block", { has: page.getByRole("button", { name: /^Logo/ }) });
  await logo.getByRole("button", { name: /^Logo/ }).click();
  await logo.getByRole("button", { name: "Delete block" }).click();
  await page
    .getByRole("button", { name: "Use a full address starting with https://, or mailto: or tel:" })
    .click();
  await page.getByLabel("Link", { exact: true }).fill("https://kerala-spices.example/onam");
  // dnd-kit ignores clicks for 50 ms after a drag ends.
  await page.waitForTimeout(100);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "← Back to the checklist" }).click();

  await expect(page.getByText("The email has no problems.")).toBeVisible();
  await expect(readiness).toContainText("Send yourself a test");
  const test_ = page.getByRole("form", { name: "Send a test" });
  await expect(test_.getByLabel("To")).toHaveValue(email);
  await test_.getByRole("button", { name: "Send test" }).click();
  await expect(test_.getByText(`Test sent to ${email}.`)).toBeVisible();
  await expect(readiness).toContainText("Everything is in place.");

  // Link check: the .example address can never be reached, so it is a warning, not a block.
  const links = page.getByRole("region", { name: "Links" });
  await links.getByRole("button", { name: "Check links" }).click();
  const row = links.getByRole("row", { name: /kerala-spices\.example\/onam/ });
  await expect(row).toContainText("Broken");
  await expect(row).toContainText("The site was not found");
  await expect(readiness).toContainText("A link could not be reached: https://kerala-spices.example/onam");

  // Launch: the confirmation names the recipients.
  await page.getByRole("button", { name: "Send campaign" }).click();
  const dialog = page.getByRole("dialog", { name: "Confirm launch" });
  await expect(dialog).toContainText("1 person will receive");
  await dialog.getByRole("button", { name: "Confirm and send" }).click();
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId("recipient-count")).toHaveText("1", { timeout: 1000 });
    await expect(page.getByText("Sent", { exact: true })).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByRole("cell", { name: "priya@example.test" })).toBeVisible();

  // The email is in the test inbox, personalized, with the unsubscribe link.
  await page.goto("/content/test-inbox");
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("button", { name: /^Onam offer for Priya/ })).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 20_000 });

  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_OWNER_URL });
  await db.connect();
  let unsubscribe: string;
  let tracked: string;
  try {
    const { rows } = await db.query<{ html: string; headers: Record<string, string> }>(
      "SELECT html, headers FROM captured_emails WHERE to_address = 'priya@example.test' ORDER BY captured_at DESC LIMIT 1",
    );
    expect(rows[0]!.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    const href = /href="([^"]*\/unsubscribe\?token=[^"]+)"/.exec(rows[0]!.html)![1]!.replace(/&amp;/g, "&");
    unsubscribe = new URL(href).pathname + new URL(href).search;
    // The button's link goes through the tracking address; the open pixel is at the end.
    expect(rows[0]!.html).not.toContain('href="https://kerala-spices.example/onam"');
    expect(rows[0]!.html).toMatch(/<img src="[^"]*\/api\/v1\/public\/o\/[A-Za-z0-9_-]+"/);
    tracked = /href="([^"]*\/api\/v1\/public\/r\/[A-Za-z0-9_-]+)"/.exec(rows[0]!.html)![1]!;
  } finally {
    await db.end();
  }

  // The recipient clicks the button: the tracking address sends them on to the offer.
  const click = await page.request.get(tracked, { maxRedirects: 0 });
  expect(click.status()).toBe(302);
  expect(click.headers()["location"]).toBe("https://kerala-spices.example/onam");

  // The report: one recipient, one email sent (the test inbox counts as sent), metric explanations.
  await page.goto("/campaigns");
  await page.getByRole("link", { name: "Onam offer" }).click();
  await page.getByRole("link", { name: "View report" }).click();
  await expect(page.getByRole("heading", { name: "Report: Onam offer" })).toBeVisible();
  await expect(page.getByTestId("metric-recipients")).toHaveText("1");
  await expect(page.getByTestId("metric-sent")).toHaveText("1");
  await expect(page.getByRole("region", { name: "Links" })).toContainText(
    "https://kerala-spices.example/onam",
  );
  const csv = await page.request.get(
    (await page.getByRole("link", { name: "Download CSV" }).getAttribute("href"))!,
  );
  expect(csv.headers()["content-type"]).toMatch(/^text\/csv/);
  expect(await csv.text()).toContain("Recipients,1,");

  // The recipient opens the link and confirms.
  await page.goto(unsubscribe);
  await expect(
    page.getByText("Stop marketing emails from Kerala Spices to p***@example.test?"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Unsubscribe" }).click();
  await expect(page.getByText(/will no longer receive marketing emails from Kerala Spices/)).toBeVisible();
});
