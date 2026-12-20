import { expect, test } from "@playwright/test";
import { signUpWithOrganization } from "./helpers";

/**
 * Landing pages in the browser (Phase 5 slice 5a, LP-01): build a page with a form, publish it, and
 * a visitor without an account sees it with its search tags and signs up on it. Changes stay private
 * until they are published again.
 */
test("build, publish and use a landing page with a form", async ({ page, browser }) => {
  await signUpWithOrganization(page, { name: "Asha Menon", org: "Kerala Coffee" });

  // A published form to put on the page.
  await page.goto("/forms-pages");
  await page.getByRole("button", { name: "New form" }).click();
  await page.getByLabel("Name").fill("Tasting sign-up");
  await page.getByRole("button", { name: "Create form" }).click();
  await expect(page.getByRole("heading", { name: "Tasting sign-up" })).toBeVisible();
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText("Version 1 is live")).toBeVisible();

  await page.getByRole("link", { name: "Landing pages" }).click();
  await expect(page.getByRole("heading", { name: "No landing pages yet" })).toBeVisible();
  await page.getByRole("button", { name: "New landing page" }).click();
  await page.getByLabel("Name").fill("Monsoon Tasting");
  await page.getByRole("button", { name: "Create page" }).click();
  await expect(page.getByRole("heading", { name: "Monsoon Tasting" })).toBeVisible();
  await expect(page.getByText("Draft")).toBeVisible();

  // The new page only lacks its form; the issue list selects the form block.
  await page.getByRole("button", { name: "Choose a form" }).click();
  await page.getByLabel("Form", { exact: true }).selectOption({ label: "Tasting sign-up" });
  await page.getByRole("button", { name: "Heading", exact: true }).click();
  await page
    .getByRole("complementary", { name: "Properties" })
    .getByLabel("Text", { exact: true })
    .fill("Taste the monsoon harvest");
  await page.getByRole("tab", { name: "Address and search" }).click();
  await page.getByLabel("Page title").fill("Monsoon tasting | Kerala Coffee");
  await page.getByLabel("Description").fill("Join a tasting of this year's monsoon coffees.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved.")).toBeVisible();

  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByText("Published. Visitors now see this version.")).toBeVisible();
  const liveUrl = await page.getByRole("link", { name: "View live page" }).getAttribute("href");
  expect(liveUrl).toMatch(/\/p\/kerala-coffee[a-z0-9-]*\/monsoon-tasting$/);

  // A visitor without an account.
  // Headless browsers are not counted as visitors; this one presents itself as a desktop browser.
  const visitor = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  });
  const v = await visitor.newPage();
  await v.goto(liveUrl!);
  await expect(v).toHaveTitle("Monsoon tasting | Kerala Coffee");
  await expect(v.locator('meta[name="description"]')).toHaveAttribute(
    "content",
    "Join a tasting of this year's monsoon coffees.",
  );
  await expect(v.locator('meta[property="og:title"]')).toHaveAttribute(
    "content",
    "Monsoon tasting | Kerala Coffee",
  );
  await expect(v.getByRole("heading", { name: "Taste the monsoon harvest" })).toBeVisible();
  await v.getByLabel("Email *").fill("visitor@kerala-coffee.test");
  await v.waitForTimeout(1600);
  await v.getByRole("button", { name: "Sign up" }).click();
  await expect(v.getByRole("status")).toHaveText("Thank you. You are signed up.");

  // The visit and the sign-up show in the page's analytics (counted without cookies).
  expect((await visitor.cookies()).filter((c) => !c.name.startsWith("__next"))).toEqual([]);
  await page.getByRole("tab", { name: "Analytics" }).click();
  const totals = page.getByTestId("page-totals");
  await expect(totals).toContainText("Views1");
  await expect(totals).toContainText("Form submissions1");
  await expect(totals).toContainText("Conversion100.0%");

  // An edit is private until it is published.
  await page.getByRole("tab", { name: "Content" }).click();
  await page.getByRole("button", { name: "Heading", exact: true }).click();
  await page
    .getByRole("complementary", { name: "Properties" })
    .getByLabel("Text", { exact: true })
    .fill("Second edition");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Live, with unpublished changes")).toBeVisible();
  await v.reload();
  await expect(v.getByRole("heading", { name: "Taste the monsoon harvest" })).toBeVisible();

  // Taken offline, the page is gone for visitors.
  await page.getByRole("button", { name: "Take offline" }).click();
  await expect(page.getByText("The page is offline.")).toBeVisible();
  const gone = await v.goto(liveUrl!);
  expect(gone?.status()).toBe(404);
  await visitor.close();

  // The submission reached the audience.
  await page.goto("/audience/contacts");
  await expect(page.getByRole("link", { name: "visitor@kerala-coffee.test" })).toBeVisible();
});
