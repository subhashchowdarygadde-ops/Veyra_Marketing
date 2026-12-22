import { expect, test } from "@playwright/test";
import pg from "pg";
import { PASSWORD, signUpWithOrganization } from "./helpers";

/** Organization closure: an owner closes the organization, sees the closure notice, and reopens it. */
test("an owner closes the organization and reopens it during the grace period", async ({ page }) => {
  const org = `Closing ${Date.now().toString(36)}`;
  await signUpWithOrganization(page, { name: "Chandra Owner", org });
  await page.goto("/settings/organization");
  await expect(page.getByRole("link", { name: "Terms of Service" })).toBeVisible();
  await page.getByRole("button", { name: "Close organization…" }).click();
  const label = await page.getByText(/^Type .+ to confirm$/).textContent();
  const slug = /^Type (.+) to confirm$/.exec(label ?? "")![1]!;
  const submit = page.getByRole("button", { name: "Close and delete after 30 days" });
  await expect(submit).toBeDisabled();
  await page.getByLabel(`Type ${slug} to confirm`).fill(slug);
  await page.getByLabel("Your password").fill(PASSWORD);
  await submit.click();

  await expect(page.getByRole("heading", { name: `${org} is closed` })).toBeVisible();
  await expect(page.getByText(/will be permanently deleted on/)).toBeVisible();
  // Every page shows the notice instead of data.
  await page.goto("/audience");
  await expect(page.getByRole("heading", { name: `${org} is closed` })).toBeVisible();

  await page.getByRole("button", { name: "Reopen organization" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
});

/** New versions of the legal documents are accepted from a notice in the app. */
test("a person accepts a new version of the Terms, and an owner a new DPA", async ({ page }) => {
  const email = await signUpWithOrganization(page, {
    name: "Lata Owner",
    org: `Legal ${Date.now().toString(36)}`,
  });
  const client = new pg.Client({ connectionString: process.env.E2E_DATABASE_OWNER_URL });
  await client.connect();
  try {
    await client.query(
      `UPDATE user_legal_acceptances SET version = 'older'
        WHERE document = 'terms' AND user_id = (SELECT id FROM users WHERE email = $1)`,
      [email],
    );
    await client.query(
      `UPDATE organization_agreements SET version = 'older'
        WHERE accepted_by = (SELECT id FROM users WHERE email = $1)`,
      [email],
    );
  } finally {
    await client.end();
  }
  await page.goto("/home");
  await expect(page.getByText(/Please review and accept the Terms of Service/)).toBeVisible();
  await page.getByRole("button", { name: "I accept" }).click();
  await expect(page.getByText(/Please review and accept the Terms of Service/)).toBeHidden();
  await page.getByRole("button", { name: "Accept for the organization" }).click();
  await expect(page.getByRole("button", { name: "Accept for the organization" })).toBeHidden();
});
