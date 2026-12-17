import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { signUpWithOrganization } from "./helpers";

/**
 * Forms in the browser (Phase 2 slice 2d): build and publish a form, a visitor signs up on the
 * hosted page without an account, the submission and consent show in the app, and the contact
 * changes their mind in the preference centre.
 */
test("build, publish and use a sign-up form, then manage preferences", async ({ page, browser }) => {
  await signUpWithOrganization(page, { name: "Meera Iyer", org: "Chennai Teas" });

  await page.goto("/forms-pages");
  await expect(page.getByRole("heading", { name: "No forms yet" })).toBeVisible();
  await page.getByRole("button", { name: "New form" }).click();
  await page.getByLabel("Name").fill("Newsletter sign-up");
  await page.getByRole("button", { name: "Create form" }).click();
  await expect(page.getByRole("heading", { name: "Newsletter sign-up" })).toBeVisible();

  const builder = page.getByRole("form", { name: "Form builder" });
  await builder.getByLabel("Heading").fill("Get our tea letter");
  await builder.getByLabel("Field type").selectOption("text");
  await builder.getByRole("button", { name: "Add field" }).click();
  await builder.getByLabel("Label").nth(1).fill("First name");
  await builder.getByLabel("Save to contact field").selectOption("first_name");
  await builder.getByLabel("Field type").selectOption("consent");
  await builder.getByRole("button", { name: "Add field" }).click();
  await builder.getByLabel("Sites that may embed this form").fill("http://localhost:3101");
  await builder.getByRole("button", { name: "Save changes" }).click();
  await expect(builder.getByRole("status")).toContainText("Saved");

  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText("Version 1 is live")).toBeVisible();
  await page.getByRole("tab", { name: "Share" }).click();
  const hosted = await page.getByRole("link", { name: /\/f\// }).getAttribute("href");
  await expect(page.getByLabel("Embed code")).toHaveValue(/src="http:\/\/localhost:3100\/embed\.js"/);
  const snippet = await page.getByLabel("Embed code").inputValue();
  expect(snippet).toContain("data-veyra-form=");

  // Embedded on the customer's own site (another origin, served here on localhost:3101), and
  // refused on a site that is not listed (localhost:3102).
  for (const [port, works] of [
    [3101, true],
    [3102, false],
  ] as const) {
    const site = createServer((_req, res) => {
      res.setHeader("content-type", "text/html");
      res.end(`<!doctype html><title>Shop</title><main>${snippet}</main>`);
    });
    // All interfaces, so "localhost" works whether it resolves to IPv4 or IPv6.
    await new Promise<void>((resolve) => site.listen(port, resolve));
    const ctx = await browser.newContext();
    const shop = await ctx.newPage();
    // Browser messages (such as a refused CORS request) show in the test output if this step fails.
    shop.on("console", (m) => console.log(`[shop ${port}] ${m.text()}`));
    shop.on("requestfailed", (r) =>
      console.log(`[shop ${port}] failed ${r.url()}: ${r.failure()?.errorText}`),
    );
    shop.on("response", (r) =>
      console.log(`[shop ${port}] ${r.status()} ${r.request().method()} ${r.url()}`),
    );
    await shop.goto(`http://localhost:${(site.address() as AddressInfo).port}/`);
    // The embed replaces the placeholder with the form or a message.
    await expect.poll(() => shop.locator("main").innerText(), { timeout: 10_000 }).not.toBe("");
    console.log(`[shop ${port}] shows: ${await shop.locator("main").innerText()}`);
    if (works) {
      await shop.getByLabel("Email *").fill("embed@chennai.test");
      await shop.waitForTimeout(1600);
      await shop.getByRole("button", { name: "Sign up" }).click();
      await expect(shop.getByRole("status")).toHaveText("Thank you. You are signed up.");
    } else {
      await expect(shop.getByText("This form is not available.")).toBeVisible();
    }
    await ctx.close();
    await new Promise((resolve) => site.close(resolve));
  }

  // A visitor without an account.
  const visitor = await browser.newContext();
  const v = await visitor.newPage();
  await v.goto(hosted!);
  await expect(v.getByRole("heading", { name: "Get our tea letter" })).toBeVisible();
  await v.getByRole("button", { name: "Sign up" }).click();
  await expect(v.getByRole("alert").first()).toBeVisible();
  await v.getByLabel("Email *").fill("ravi@chennai.test");
  await v.getByLabel("First name").fill("Ravi");
  await v.getByLabel("Yes, send me news and offers by email.").check();
  await v.waitForTimeout(1600); // people take longer than 1.5 s; faster submissions count as bots
  await v.getByRole("button", { name: "Sign up" }).click();
  await expect(v.getByText("Thank you. You are signed up.")).toBeVisible();
  await visitor.close();

  await page.reload();
  await page.getByRole("tab", { name: "Submissions" }).click();
  await expect(page.getByRole("cell", { name: "embed@chennai.test" })).toBeVisible();
  const ravi = page.getByRole("row").filter({ hasText: "ravi@chennai.test" });
  await ravi.getByRole("link", { name: "Open" }).click();
  await expect(page.getByRole("heading", { name: "Ravi" })).toBeVisible();
  const consent = page.getByRole("region", { name: "Marketing consent" });
  await expect(consent.getByText("Subscribed").first()).toBeVisible();

  // Preference centre: the contact unsubscribes.
  await consent.getByRole("button", { name: "Get preference centre link" }).click();
  const url = await consent.getByLabel(/Preference centre link/).inputValue();
  const person = await browser.newContext();
  const p = await person.newPage();
  await p.goto(url);
  await expect(p.getByRole("heading", { name: "Your preferences" })).toBeVisible();
  await expect(p.getByLabel("Marketing messages by email")).toBeChecked();
  await p.getByRole("button", { name: "Unsubscribe from everything" }).click();
  await p.getByRole("button", { name: "Save preferences" }).click();
  await expect(p.getByText("Your preferences are saved.")).toBeVisible();
  await expect(p.getByLabel("Marketing messages by email")).not.toBeChecked();
  await person.close();

  await page.reload();
  await expect(
    page.getByRole("region", { name: "Marketing consent" }).getByText("Unsubscribed").first(),
  ).toBeVisible();
});
