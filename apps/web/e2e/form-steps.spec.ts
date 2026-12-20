import { expect, test } from "@playwright/test";
import { signUpWithOrganization } from "./helpers";

/**
 * Multi-step and conditional forms (Phase 5c): the builder splits a form into steps and shows a
 * field only for one answer; visitors step through it and the hidden field is neither required nor
 * saved.
 */
test("a two-step form with a field shown only for businesses", async ({ page, browser }) => {
  await signUpWithOrganization(page, { name: "Nila Das", org: "Bengal Looms" });
  await page.goto("/forms-pages");
  await page.getByRole("button", { name: "New form" }).click();
  await page.getByLabel("Name").fill("Wholesale enquiry");
  await page.getByRole("button", { name: "Create form" }).click();

  const builder = page.getByRole("form", { name: "Form builder" });
  await builder.getByLabel("Field type").selectOption("radio");
  await builder.getByRole("button", { name: "Add field" }).click();
  await builder.getByLabel("Label").nth(1).fill("You are");
  await builder.getByLabel("Choices").fill("person | A person\nbusiness | A business");
  await builder.getByLabel("Field type").selectOption("text");
  await builder.getByRole("button", { name: "Add field" }).click();
  await builder.getByLabel("Label").nth(2).fill("Company");
  await builder.getByLabel("Start a new step with this field").nth(1).check();
  await builder.getByLabel("Show only when").selectOption({ label: "You are" });
  await builder.getByRole("checkbox", { name: "A business" }).check();
  await builder.getByRole("checkbox", { name: "Required" }).nth(2).check();
  await builder.getByLabel("Step 2 title").fill("Your company");
  await builder.getByRole("button", { name: "Save changes" }).click();
  await expect(builder.getByRole("status")).toContainText("Saved");
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText("Version 1 is live")).toBeVisible();
  await page.getByRole("tab", { name: "Share" }).click();
  const hosted = await page.getByRole("link", { name: /\/f\// }).getAttribute("href");

  const visitor = await browser.newContext();
  const v = await visitor.newPage();
  await v.goto(hosted!);
  await expect(v.getByText("Step 1 of 2")).toBeVisible();
  await expect(v.getByLabel("Company *")).toHaveCount(0);
  await v.getByRole("button", { name: "Next" }).click();
  await expect(v.getByText("This field is required").first()).toBeVisible();
  await v.getByLabel("Email *").fill("buyer@looms.test");
  await v.getByLabel("A business").check();
  await v.getByRole("button", { name: "Next" }).click();
  await expect(v.getByText("Step 2 of 2: Your company")).toBeVisible();
  await v.getByLabel("Company *").fill("Looms Wholesale");
  await v.waitForTimeout(1600);
  await v.getByRole("button", { name: "Sign up" }).click();
  await expect(v.getByText("Thank you. You are signed up.")).toBeVisible();

  // A person never sees the company question and is not asked for it.
  const v2 = await visitor.newPage();
  await v2.goto(hosted!);
  await v2.getByLabel("Email *").fill("someone@looms.test");
  await v2.getByLabel("A person").check();
  await v2.getByRole("button", { name: "Next" }).click();
  await expect(v2.getByText("Step 2 of 2: Your company")).toBeVisible();
  await expect(v2.getByLabel("Company *")).toHaveCount(0);
  await v2.waitForTimeout(1600);
  await v2.getByRole("button", { name: "Sign up" }).click();
  await expect(v2.getByText("Thank you. You are signed up.")).toBeVisible();
  await visitor.close();

  await page.reload();
  await page.getByRole("tab", { name: "Submissions" }).click();
  await expect(page.getByRole("cell", { name: "Looms Wholesale" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "someone@looms.test" })).toBeVisible();
});
