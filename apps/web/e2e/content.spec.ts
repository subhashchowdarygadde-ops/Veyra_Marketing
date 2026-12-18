import { expect, test, type Page } from "@playwright/test";
import { signUpWithOrganization } from "./helpers";

/**
 * Email content in the browser (Phase 3 slice 3a): set up the brand kit, build a template with the
 * block editor (click and drag), fix what it reports, save, and preview the rendered email.
 */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/** dnd-kit listens to pointer events: move in steps so it sees a drag. */
async function drag(page: Page, from: ReturnType<Page["locator"]>, to: ReturnType<Page["locator"]>) {
  await to.scrollIntoViewIfNeeded();
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 10, a.y + a.height / 2 + 10, { steps: 5 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 20 });
  await page.mouse.up();
}

test("brand kit, block editor, save and preview", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await signUpWithOrganization(page, { name: "Kavya Nair", org: "Kochi Spices" });

  // Brand kit: logo and colour.
  await page.goto("/content/brand-kits");
  await page.getByText("Upload logo").locator("input[type=file]").setInputFiles({
    name: "logo.png",
    mimeType: "image/png",
    buffer: PNG,
  });
  await expect(page.getByRole("img", { name: "Kochi Spices logo" })).toBeVisible();
  await page.getByLabel("Primary colour (buttons, links)", { exact: true }).fill("#b45309");
  await page.getByRole("button", { name: "Save brand kit" }).click();
  await expect(page.getByText("Brand kit saved.")).toBeVisible();

  // A new template starts from the brand's starter and says what is missing.
  await page.goto("/content/templates");
  await page.getByRole("button", { name: "New template" }).click();
  await page.getByLabel("Name").fill("Welcome");
  await page.getByRole("button", { name: "Create template" }).click();
  await expect(page.getByRole("heading", { name: "Welcome" })).toBeVisible();
  await expect(page.getByText("2 things need attention")).toBeVisible();

  await page.getByLabel("Subject line").fill("Welcome, ");
  await page.getByLabel("Insert variable into subject").selectOption({ label: "First name" });
  await expect(page.getByLabel("Subject line")).toHaveValue("Welcome, {{ contact.first_name }}");

  // Fix the button's link from the issue list, which selects the block.
  await page
    .getByRole("button", { name: "Use a full address starting with https://, or mailto: or tel:" })
    .click();
  await expect(page.getByRole("heading", { name: "Button" })).toBeVisible();
  await page.getByLabel("Link", { exact: true }).fill("https://kochi-spices.example/shop");
  await page.getByLabel("Button text").fill("Shop the harvest");

  // Add a divider by clicking (after the selected button), and a spacer by dragging into a new
  // two-column section.
  await page.getByRole("button", { name: "Add Divider block" }).click();
  await expect(page.getByRole("heading", { name: "Divider" })).toBeVisible();
  await page.getByRole("button", { name: "2 columns" }).click();
  await expect(page.getByText("Drop blocks here")).toHaveCount(2);
  await drag(
    page,
    page.getByRole("button", { name: "Add Spacer block" }),
    page.getByText("Drop blocks here").last(),
  );
  await expect(page.getByText("Space · 24px")).toBeVisible();
  await expect(page.getByText("Drop blocks here")).toHaveCount(1);

  // dnd-kit swallows clicks for 50 ms after a drag ends; a person never clicks that fast.
  await page.waitForTimeout(100);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  await expect(page.getByText("Ready", { exact: true })).toBeVisible();

  // Saved: still there after a reload.
  await page.reload();
  await expect(page.getByText("Shop the harvest")).toBeVisible();
  await expect(page.getByText("Space · 24px")).toBeVisible();

  // Preview: the rendered email with sample values, the brand's logo and the footer links.
  await page.getByRole("tab", { name: "Preview" }).click();
  await expect(page.getByTestId("preview-subject")).toHaveText("Welcome, Asha");
  const email = page.frameLocator('iframe[title="Email preview"]');
  await expect(email.getByText("Shop the harvest")).toBeVisible();
  await expect(email.getByText("Unsubscribe")).toBeVisible();
  await expect(email.getByRole("img", { name: "Kochi Spices" })).toBeVisible();
  await page.getByRole("button", { name: "Plain text" }).click();
  await expect(page.locator(".preview-text")).toContainText(
    "Shop the harvest [https://kochi-spices.example/shop]",
  );

  // Listed as ready.
  await page.goto("/content/templates");
  await expect(page.getByRole("row", { name: /Welcome/ })).toContainText("Ready");
});
