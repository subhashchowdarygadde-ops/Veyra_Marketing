import { expect, test } from "@playwright/test";
import { signUpWithOrganization } from "./helpers";

/**
 * Sending setup (Phase 3 slice 3b part 1): add a sending domain and see its DNS records, add a sender
 * address, send a test of a template, and find it in the test inbox (capture mode: nothing is
 * delivered). `.test` domains verify without DNS in this environment (DNS_TEST_DOMAINS).
 */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

test("sending domain, sender address, test send to the test inbox", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  const email = await signUpWithOrganization(page, { name: "Ravi Menon", org: "Malabar Teas" });

  // Sending domain: records to publish, verified (test domain).
  await page.goto("/settings/sending-domains");
  await expect(page.getByTestId("sending-mode")).toContainText("Test inbox");
  await page.getByLabel("Domain").fill("mail.malabar-teas.test");
  await page.getByRole("button", { name: "Add domain" }).click();
  const row = page.getByRole("row", { name: /mail\.malabar-teas\.test/ }).first();
  await expect(row).toContainText("Verified");
  await expect(page.getByText(/_domainkey\.mail\.malabar-teas\.test/)).toBeVisible();
  await expect(page.getByText("bounce.mail.malabar-teas.test").first()).toBeVisible();
  await expect(page.getByText(/feedback-smtp\.ap-south-1\.amazonses\.com/)).toBeVisible();

  // Sender address at that domain.
  await page.goto("/settings/senders");
  await page.getByLabel("From name").fill("Malabar Teas");
  await page.getByLabel("From address").fill("hello@mail.malabar-teas.test");
  await page.getByRole("button", { name: "Add sender address" }).click();
  await expect(page.getByRole("row", { name: /hello@mail\.malabar-teas\.test/ })).toContainText("Verified");

  // A ready template: brand logo, and a real link on the button.
  await page.goto("/content/brand-kits");
  await page.getByText("Upload logo").locator("input[type=file]").setInputFiles({
    name: "logo.png",
    mimeType: "image/png",
    buffer: PNG,
  });
  await expect(page.getByRole("img", { name: "Malabar Teas logo" })).toBeVisible();
  await page.getByRole("button", { name: "Save brand kit" }).click();
  await expect(page.getByText("Brand kit saved.")).toBeVisible();

  await page.goto("/content/templates");
  await page.getByRole("button", { name: "New template" }).click();
  await page.getByLabel("Name").fill("Harvest news");
  await page.getByRole("button", { name: "Create template" }).click();
  await expect(page.getByRole("heading", { name: "Harvest news" })).toBeVisible();
  await page.getByLabel("Subject line").fill("The first flush is here");
  await page
    .getByRole("button", { name: "Use a full address starting with https://, or mailto: or tel:" })
    .click();
  await page.getByLabel("Link", { exact: true }).fill("https://malabar-teas.example/first-flush");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  await expect(page.getByText("Ready", { exact: true })).toBeVisible();

  // Send a test to myself.
  await page.getByRole("button", { name: "Send test" }).click();
  const panel = page.getByRole("form", { name: "Send a test email" });
  await expect(panel.getByLabel("From")).toContainText("hello@mail.malabar-teas.test");
  await expect(panel.getByLabel("To")).toHaveValue(email);
  await panel.getByRole("button", { name: "Send test" }).click();
  await expect(panel.getByText(`Test sent to ${email}.`)).toBeVisible();

  // The worker sends it to the test inbox.
  await panel.getByRole("link", { name: "Test inbox" }).click();
  await expect(page.getByRole("heading", { name: "Test inbox" })).toBeVisible();
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("button", { name: /\[Test\] The first flush is here/ })).toBeVisible({
      timeout: 1000,
    });
  }).toPass({ timeout: 20_000 });
  await page.getByRole("button", { name: /\[Test\] The first flush is here/ }).click();
  await expect(page.getByTestId("captured-subject")).toHaveText("[Test] The first flush is here");
  await expect(page.getByText('"Malabar Teas" <hello@mail.malabar-teas.test>')).toBeVisible();
  const frame = page.frameLocator('iframe[title="Captured email"]');
  await expect(frame.getByRole("link", { name: "Learn more" })).toHaveAttribute(
    "href",
    "https://malabar-teas.example/first-flush",
  );
  await page.getByRole("tab", { name: "Plain text" }).click();
  await expect(page.locator(".preview-text")).toContainText("first-flush");
});
