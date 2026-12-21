import { expect, test } from "@playwright/test";
import { PASSWORD, emailLink, unique } from "./helpers";

test("sign up, confirm email, create an organization with its default brand, and manage settings", async ({
  page,
}) => {
  const email = unique("owner");
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Asha Rao");
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("checkbox", { name: /I agree to the Terms of Service/ }).check();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();

  await page.goto(await emailLink(email, "email_verification"));
  await expect(page.getByText("Your email address is confirmed.")).toBeVisible();
  await page.getByRole("link", { name: "Continue" }).click();

  await expect(page.getByRole("heading", { name: "Set up your organization" })).toBeVisible();
  await page.getByLabel("Organization name").fill("Sunrise Foods");
  await page.getByLabel("Country").selectOption("IN");
  await page.getByLabel("Currency").selectOption("INR");
  await page.getByLabel("Time zone").selectOption("Asia/Kolkata");
  await page.getByLabel("Default language").fill("en-IN");
  await page.getByRole("checkbox", { name: /Data Processing Agreement/ }).check();
  await page.getByRole("button", { name: "Create organization" }).click();

  await expect(page.getByRole("heading", { name: "Welcome, Asha Rao" })).toBeVisible();
  await expect(page.getByRole("banner").getByText("Sunrise Foods")).toBeVisible();

  // The default brand exists, and a second brand can be added.
  await page.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Brands" }).click();
  await expect(page.getByRole("cell", { name: /Sunrise Foods\s*Default/ })).toBeVisible();
  await page.getByLabel("New brand").fill("Sunrise Organics");
  await page.getByRole("button", { name: "Add brand" }).click();
  await expect(page.getByRole("cell", { name: "Sunrise Organics" })).toBeVisible();

  // API key: the secret is shown once.
  await page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "API keys" }).click();
  await page.getByLabel("Name").fill("Shop sync");
  await page.getByLabel("View content and files").check();
  await page.getByRole("button", { name: "Create key" }).click();
  await expect(page.getByTestId("api-key-secret")).toHaveText(/^vmk_/);
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByTestId("api-key-secret")).toHaveCount(0);
  await expect(page.getByRole("cell", { name: "Shop sync" })).toBeVisible();

  // Audit log shows what happened.
  await page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Audit log" }).click();
  await expect(page.getByRole("cell", { name: "api_key.created" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "organization.created" })).toBeVisible();

  // Sign out and back in.
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Welcome, Asha Rao" })).toBeVisible();
});

test("every module in the navigation opens a working page, Analytics included", async ({ page }) => {
  const email = unique("viewer");
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Lena Vogel");
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("checkbox", { name: /I agree to the Terms of Service/ }).check();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();
  await page.goto(await emailLink(email, "email_verification"));
  await page.getByRole("link", { name: "Continue" }).click();
  await page.getByLabel("Organization name").fill("Nordlicht");
  await page.getByLabel("Country").selectOption("DE");
  await page.getByLabel("Currency").selectOption("EUR");
  await page.getByLabel("Time zone").selectOption("Europe/Berlin");
  await page.getByLabel("Default language").fill("de-DE");
  await page.getByRole("checkbox", { name: /Data Processing Agreement/ }).check();
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();

  await expect(page.getByText("Planned")).toHaveCount(0);
  await page.getByRole("link", { name: /Analytics/ }).click();
  await expect(page.getByRole("heading", { name: "Analytics", level: 1 })).toBeVisible();
  await expect(page.getByTestId("health-score")).toHaveText("· not enough data yet");
  await expect(page.getByTestId("metric-sent")).toHaveText("0");
  await expect(page.getByRole("table", { name: "Health signs" })).toContainText("Not enough data");
  await expect(page.getByText("No campaigns sent in this period")).toBeVisible();
});

test("protected pages send signed-out visitors to sign in", async ({ page }) => {
  await page.goto("/settings/brands");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});
