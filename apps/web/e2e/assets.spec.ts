import { expect, test } from "@playwright/test";
import { signUpWithOrganization } from "./helpers";

// A 1 × 1 PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/**
 * Asset library (Phase 6, Content Studio): upload, describe and file images, find them again, see
 * where one is used, and delete only what nothing uses.
 */
test("upload, organize, find and safely delete assets", async ({ page }) => {
  await signUpWithOrganization(page, { name: "Leela Nair", org: "Malabar Crafts" });
  await page.goto("/content/assets");
  await expect(page.getByRole("heading", { name: "No files here" })).toBeVisible();

  await page.getByPlaceholder("New folder").fill("Festive");
  await page.getByRole("button", { name: "Add folder" }).click();
  await expect(page.getByRole("button", { name: "Festive", exact: true })).toBeVisible();

  await page.locator('input[type="file"]').setInputFiles([
    { name: "lamp.png", mimeType: "image/png", buffer: PNG },
    { name: "logo.png", mimeType: "image/png", buffer: PNG },
  ]);
  const files = page.getByRole("region", { name: "Files" });
  await expect(files.getByRole("button", { name: /lamp/ })).toBeVisible();
  await expect(files.getByRole("button", { name: /logo/ })).toBeVisible();
  await expect(files.getByText("1 × 1 ·").first()).toBeVisible();

  await files.getByRole("button", { name: /lamp/ }).click();
  const details = page.getByRole("complementary", { name: "File details" });
  await details.getByLabel("Name").fill("Diwali lamp");
  await details.getByLabel("Alt text").fill("A lit clay lamp");
  await details.getByLabel("Tags").fill("festive, diwali");
  await details.getByLabel("Folder").selectOption({ label: "Festive" });
  await details.getByRole("button", { name: "Save" }).click();
  await expect(details.getByRole("status")).toHaveText("Saved");

  await page.getByRole("button", { name: "Festive", exact: true }).click();
  await expect(files.getByRole("button")).toHaveCount(1);
  await page.getByRole("button", { name: "All files" }).click();
  await page.getByLabel("Search").fill("clay");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(files.getByRole("button")).toHaveCount(1);
  await expect(files.getByRole("button", { name: /Diwali lamp/ })).toBeVisible();

  // The logo is used by the brand kit, so it cannot be deleted; the lamp can.
  await page.getByLabel("Search").fill("");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const csrf = decodeURIComponent((await page.context().cookies()).find((c) => c.name === "vm_csrf")!.value);
  const brand = (await (await page.request.get("/api/v1/brands")).json()).data[0];
  const all = (await (await page.request.get("/api/v1/assets")).json()).data as {
    id: string;
    name: string;
  }[];
  const logo = all.find((a) => a.name === "logo")!;
  expect(
    (
      await page.request.put(`/api/v1/brands/${brand.id}/kit`, {
        headers: { "x-csrf-token": csrf },
        data: { logo_file_id: logo.id },
      })
    ).status(),
  ).toBe(200);
  await files.getByRole("button", { name: /^logo/ }).click();
  await expect(details.getByText("Brand kit")).toBeVisible();
  await expect(details.getByRole("button", { name: "Delete file" })).toBeDisabled();

  await files.getByRole("button", { name: /Diwali lamp/ }).click();
  await expect(details.getByText("Not used anywhere.")).toBeVisible();
  await details.getByRole("button", { name: "Delete file" }).click();
  await expect(files.getByRole("button", { name: /Diwali lamp/ })).toHaveCount(0);
});
