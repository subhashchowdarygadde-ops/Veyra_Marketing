import { expect, test, type Page } from "@playwright/test";
import { PASSWORD, emailLink, unique } from "./helpers";

async function signUpAndConfirm(page: Page, name: string, email: string) {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("checkbox", { name: /I agree to the Terms of Service/ }).check();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();
  await page.goto(await emailLink(email, "email_verification"));
  await expect(page.getByText("Your email address is confirmed.")).toBeVisible();
}

test("an invited member limited to one brand sees only that brand", async ({ browser }) => {
  const owner = await browser.newPage();
  const ownerEmail = unique("owner");
  await signUpAndConfirm(owner, "Maya Chen", ownerEmail);
  await owner.getByRole("link", { name: "Continue" }).click();
  await owner.getByLabel("Organization name").fill("Harbor Group");
  await owner.getByLabel("Country").selectOption("SG");
  await owner.getByLabel("Currency").selectOption("SGD");
  await owner.getByLabel("Time zone").selectOption("Asia/Singapore");
  await owner.getByLabel("Default language").fill("en-SG");
  await owner.getByRole("checkbox", { name: /Data Processing Agreement/ }).check();
  await owner.getByRole("button", { name: "Create organization" }).click();
  await expect(owner.getByRole("heading", { name: /Welcome/ })).toBeVisible();

  await owner.goto("/settings/brands");
  await owner.getByLabel("New brand").fill("Harbor Coffee");
  await owner.getByRole("button", { name: "Add brand" }).click();
  await expect(owner.getByRole("cell", { name: "Harbor Coffee" })).toBeVisible();

  const memberEmail = unique("member");
  await owner.goto("/settings/members");
  await owner.getByLabel("Email").fill(memberEmail);
  await owner.getByLabel("Role").selectOption({ label: "Content Editor" });
  await owner.getByLabel("Only selected brands").check();
  await owner.getByRole("checkbox", { name: "Harbor Coffee" }).check();
  await owner.getByRole("button", { name: "Send invitation" }).click();
  await expect(owner.getByText(`Invitation sent to ${memberEmail}.`)).toBeVisible();

  const member = await browser.newContext().then((c) => c.newPage());
  await signUpAndConfirm(member, "Tom Lee", memberEmail);
  await member.goto(await emailLink(memberEmail, "invitation"));
  await expect(member.getByText("You were invited to join Harbor Group")).toBeVisible();
  await member.getByRole("button", { name: "Accept invitation" }).click();
  await expect(member.getByRole("heading", { name: "Welcome, Tom Lee" })).toBeVisible();

  await member.goto("/settings/brands");
  await expect(member.getByRole("cell", { name: "Harbor Coffee" })).toBeVisible();
  await expect(member.getByRole("cell", { name: /Harbor Group/ })).toHaveCount(0);
  await expect(member.getByRole("button", { name: "Add brand" })).toHaveCount(0);

  await owner.reload();
  await expect(owner.getByRole("row", { name: /Tom Lee/ })).toContainText("Harbor Coffee");
});
