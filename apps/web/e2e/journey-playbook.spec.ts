import { expect, test } from "@playwright/test";
import { signUpWithOrganization } from "./helpers";

/**
 * J4, the brief's e-book journey, end to end in the browser (Phase 4 slice 4d): start from the
 * e-book playbook, publish, submit the hosted form as a visitor, follow the contact's steps (tag,
 * e-book email) as the worker runs them, and see the contact in the journey report.
 */
test("journey J4: e-book playbook, publish, form submission, trace and report", async ({ page, browser }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await signUpWithOrganization(page, { name: "Nikhil Menon", org: "Malabar Reads" });

  // What a marketing email needs: the brand's postal address and a verified sender.
  await page.goto("/settings/brands");
  await page.getByRole("button", { name: "Edit" }).click();
  const edit = page.getByRole("form", { name: "Edit brand" });
  await edit.getByLabel("Street address").fill("4 Beach Road");
  await edit.getByLabel("City").fill("Kozhikode");
  await edit.getByLabel("Postal code").fill("673001");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("cell", { name: /4 Beach Road/ })).toBeVisible();
  await page.goto("/settings/sending-domains");
  await page.getByLabel("Domain").fill("malabar-reads.test");
  await page.getByRole("button", { name: "Add domain" }).click();
  await expect(page.getByRole("row", { name: /malabar-reads\.test/ }).first()).toContainText("Verified");
  await page.goto("/settings/senders");
  await page.getByLabel("From name").fill("Malabar Reads");
  await page.getByLabel("From address").fill("books@malabar-reads.test");
  await page.getByRole("button", { name: "Add sender address" }).click();
  await expect(page.getByRole("row", { name: /books@malabar-reads\.test/ })).toContainText("Verified");

  await page.goto("/audience/tags");
  await page.getByRole("textbox", { name: "New tag" }).fill("E-book reader");
  await page.getByRole("button", { name: "Add tag" }).click();
  await expect(page.getByText("E-book reader", { exact: true }).first()).toBeVisible();

  // The e-book form, with email consent.
  await page.goto("/forms-pages");
  await page.getByRole("button", { name: "New form" }).click();
  await page.getByLabel("Name").fill("E-book");
  await page.getByRole("button", { name: "Create form" }).click();
  const builder = page.getByRole("form", { name: "Form builder" });
  await builder.getByLabel("Heading").fill("Get the spice guide");
  await builder.getByLabel("Field type").selectOption("consent");
  await builder.getByRole("button", { name: "Add field" }).click();
  await builder.getByRole("button", { name: "Save changes" }).click();
  await expect(builder.getByRole("status")).toContainText("Saved");
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText("Version 1 is live")).toBeVisible();
  await page.getByRole("tab", { name: "Share" }).click();
  const hosted = await page.getByRole("link", { name: /\/f\// }).getAttribute("href");

  // Journeys → New → start from the playbook.
  await page.getByRole("link", { name: "Journeys" }).click();
  await page.getByRole("button", { name: "New journey" }).click();
  await page.getByLabel("Name").fill("Spice guide follow-up");
  await page.getByLabel("Start from").selectOption({ label: "Playbook: E-book follow-up" });
  await expect(page.getByTestId("playbook-details")).toContainText("Creates 4 email templates");
  await page.getByLabel("Form").selectOption({ label: "E-book" });
  await page.getByLabel("Tag to add").selectOption({ label: "E-book reader" });
  await page.getByRole("button", { name: "Create journey" }).click();
  await expect(page.getByRole("heading", { name: "Spice guide follow-up" })).toBeVisible();
  await expect(page.getByTestId("journey-issues")).toHaveCount(0);
  await expect(page.getByTestId("node-deliver")).toContainText("Spice guide follow-up: Your e-book");
  await expect(page.getByTestId("node-clicked")).toContainText("Clicked the e-book?");

  await page.getByRole("button", { name: "Publish…" }).click();
  const confirm = page.getByRole("dialog", { name: "Publish this journey" });
  await expect(confirm.getByTestId("publish-changes")).toContainText("First version");
  await confirm.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByText("Active · v1")).toBeVisible();

  // A visitor submits the form.
  const visitor = await browser.newPage();
  await visitor.goto(hosted!);
  await visitor.getByLabel("Email *").fill("anil@example.test");
  await visitor.getByLabel("Yes, send me news and offers by email.").check();
  await visitor.waitForTimeout(1600); // people take longer than 1.5 s; faster submissions count as bots
  await visitor.getByRole("button", { name: "Sign up" }).click();
  await expect(visitor.getByText("Thank you. You are signed up.")).toBeVisible();
  await visitor.close();

  // The worker starts the run within a minute and runs the steps up to the 2-day wait.
  await page.getByRole("tab", { name: /Contacts/ }).click();
  const row = page.getByRole("row", { name: /anil@example\.test/ });
  await expect(async () => {
    await page.reload();
    await page.getByRole("tab", { name: /Contacts/ }).click();
    await expect(row).toContainText("Waiting", { timeout: 2_000 });
  }).toPass({ timeout: 180_000, intervals: [5_000] });
  await row.getByRole("button", { name: "Show steps" }).click();
  const steps = page.getByRole("list", { name: "Steps taken" });
  await expect(steps).toContainText("tag");
  await expect(steps).toContainText("Tag added");
  await expect(steps).toContainText("deliver");
  await expect(steps).toContainText("Email queued");

  await page.getByRole("tab", { name: "Report" }).click();
  const outcome = page.getByTestId("report-outcome");
  await expect(outcome).toContainText("Entered1");
  await expect(
    page.getByRole("table", { name: "Steps reached" }).getByRole("row", { name: /^Add tag/ }),
  ).toContainText("100.0%");
  await expect(page.getByRole("table", { name: "Email results" })).toContainText("Your e-book is here");
});
