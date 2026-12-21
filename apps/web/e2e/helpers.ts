import { expect, type Page } from "@playwright/test";
import pg from "pg";

/** Reads the newest system email to an address from the job queue (no mail server needed in tests). */
export async function emailLink(to: string, template: string): Promise<string> {
  const client = new pg.Client({ connectionString: process.env.E2E_DATABASE_OWNER_URL });
  await client.connect();
  try {
    const { rows } = await client.query<{ text: string }>(
      `SELECT j.payload->>'text' AS text FROM graphile_worker._private_jobs j
         JOIN graphile_worker._private_tasks t ON t.id = j.task_id
        WHERE t.identifier = 'system_email:send' AND j.payload->>'to' = $1 AND j.payload->>'template' = $2
        ORDER BY j.id DESC LIMIT 1`,
      [to, template],
    );
    const url = /(https?:\/\/\S+)/.exec(rows[0]?.text ?? "")?.[1];
    if (!url) throw new Error(`No ${template} email to ${to}`);
    return new URL(url).pathname + new URL(url).search;
  } finally {
    await client.end();
  }
}

export const unique = (label: string) =>
  `${label}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}@example.test`;
export const PASSWORD = "correct horse battery staple 42";

/** Signs up through the UI, verifies the email and creates an organization. */
export async function signUpWithOrganization(page: Page, opts: { name: string; org: string }) {
  const email = unique(opts.name.split(" ")[0]!.toLowerCase());
  await page.goto("/signup");
  await page.getByLabel("Your name").fill(opts.name);
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("checkbox", { name: /I agree to the Terms of Service/ }).check();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();
  await page.goto(await emailLink(email, "email_verification"));
  await page.getByRole("link", { name: "Continue" }).click();
  await page.getByLabel("Organization name").fill(opts.org);
  await page.getByLabel("Country").selectOption("IN");
  await page.getByLabel("Currency").selectOption("INR");
  await page.getByLabel("Time zone").selectOption("Asia/Kolkata");
  await page.getByLabel("Default language").fill("en-IN");
  await page.getByRole("checkbox", { name: /Data Processing Agreement/ }).check();
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  return email;
}
