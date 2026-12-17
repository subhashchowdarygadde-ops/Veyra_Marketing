import { expect, test } from "@playwright/test";
import { signUpWithOrganization } from "./helpers";

/**
 * CSV import, export and merge in the browser (Phase 2 slice 2b), with the real worker: a file is
 * uploaded, mapped and imported with attested consent; the failed row is reported; duplicates are
 * merged and the merge undone; contacts are exported and downloaded.
 */
test("import contacts from CSV, merge duplicates, export", async ({ page }) => {
  await signUpWithOrganization(page, { name: "Ravi Menon", org: "Backwaters Travel" });

  await page.goto("/audience/imports");
  const csv = [
    "Email,First Name,Last Name,Company",
    "lakshmi@example.test,Lakshmi,Nair,Kerala Tours",
    "l.nair@example.test,,Nair,",
    "not-an-email,Broken,Row,",
  ].join("\n");
  await page
    .getByLabel("CSV file")
    .setInputFiles({ name: "leads.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByRole("button", { name: "Upload and map columns" }).click();
  await expect(page.getByRole("heading", { name: "leads.csv" })).toBeVisible();
  // The mapping is suggested from the header.
  await expect(page.getByLabel("Field for column Email")).toHaveValue("email");
  await expect(page.getByLabel("Field for column Company")).toHaveValue("company_name");
  await page.getByLabel("Tag every imported contact").fill("Spring fair");
  await page.getByLabel("Record for every contact").selectOption("opted_in");
  await page.getByLabel("Consent wording the contacts agreed to").fill("Send me travel offers by email.");
  await page.getByLabel("Where and how it was collected").fill("Spring travel fair sign-up sheet");
  await expect(page.getByRole("button", { name: "Start import" })).toBeDisabled();
  await page.getByLabel(/I confirm these contacts agreed/).check();
  await page.getByRole("button", { name: "Start import" }).click();

  await expect(page.getByText("Completed", { exact: true })).toBeVisible({ timeout: 30_000 });
  const results = page.getByRole("region", { name: "Progress" });
  await expect(results.getByText("Created")).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Rows that failed" }).getByRole("cell", { name: "3", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Download rows that failed (CSV)" })).toBeVisible();

  // The imported contacts are subscribed, with the attestation as proof.
  await page.getByRole("link", { name: "Contacts" }).click();
  await page.getByRole("link", { name: "Lakshmi Nair" }).click();
  await expect(
    page.getByRole("region", { name: "Marketing consent" }).getByText("Subscribed", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove tag Spring fair" })).toBeVisible();

  // Merge the duplicate record into this contact, then undo it.
  const maintenance = page.getByRole("region", { name: "Duplicates and data requests" });
  await maintenance.getByLabel("Find duplicates").fill("l.nair");
  await maintenance.getByRole("button", { name: "Search" }).click();
  await maintenance.getByLabel(/l\.nair@example\.test/).check();
  page.once("dialog", (d) => void d.accept());
  await maintenance.getByRole("button", { name: "Merge 1 into this contact" }).click();
  await expect(page.getByText("Contacts merged.")).toBeVisible();
  await maintenance.getByRole("button", { name: "Undo merge" }).click();
  await expect(page.getByText("Merge undone. The merged contacts are back.")).toBeVisible();

  // Export contacts and download the file.
  await page.getByRole("link", { name: "Exports" }).click();
  await page.getByRole("button", { name: "Prepare export" }).click();
  await expect(page.getByText("Your export is being prepared.")).toBeVisible();
  const download = page.getByRole("link", { name: "Download" });
  await expect(download).toBeVisible({ timeout: 30_000 });
  const [file] = await Promise.all([page.waitForEvent("download"), download.click()]);
  expect(file.suggestedFilename()).toMatch(/^contacts-.*\.csv$/);
});
