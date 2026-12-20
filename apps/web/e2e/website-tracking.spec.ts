import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { signUpWithOrganization } from "./helpers";

/**
 * Website tracking (Phase 5b): add a website in Settings, put the snippet on the customer's own
 * site (another origin), nothing is sent before the visitor consents, page views are recorded after,
 * and a VEYRA form on the same site joins them to the new contact's activity.
 */
test("the tracking snippet waits for consent and joins page views to the contact", async ({
  page,
  browser,
}) => {
  await signUpWithOrganization(page, { name: "Asha Menon", org: "Kerala Crafts" });
  const SHOP = "http://localhost:3103";

  await page.goto("/settings/website-tracking");
  await expect(page.getByRole("heading", { name: "No websites yet" })).toBeVisible();
  await page.getByLabel("Name").fill("Shop");
  await page.getByLabel("Site addresses").fill(SHOP);
  await page.getByRole("button", { name: "Add website" }).click();
  const card = page.getByLabel("Shop", { exact: true });
  await expect(card.getByText("Ask first")).toBeVisible();
  const snippet = await card.getByLabel("Paste before </head> on every page").inputValue();
  expect(snippet).toMatch(/src="http:\/\/localhost:3100\/t\.js" data-key="vms_[^"]+" data-consent="opt_in"/);

  // A published form that may be embedded on the shop.
  const csrf = decodeURIComponent((await page.context().cookies()).find((c) => c.name === "vm_csrf")!.value);
  const brands = (await (await page.request.get("/api/v1/brands")).json()).data;
  const form = (
    await (
      await page.request.post("/api/v1/forms", {
        headers: { "x-csrf-token": csrf },
        data: {
          name: "Shop sign-up",
          brand_id: brands[0].id,
          definition: {
            title: "Join",
            submit_label: "Sign up",
            fields: [{ id: "email", type: "email", label: "Email", required: true, maps_to: "email" }],
          },
          settings: { allowed_origins: [SHOP] },
        },
      })
    ).json()
  ).data;
  expect(
    (
      await page.request.post(`/api/v1/forms/${form.id}/publish`, { headers: { "x-csrf-token": csrf } })
    ).status(),
  ).toBe(200);

  const site = createServer((req, res) => {
    res.setHeader("content-type", "text/html");
    const title = req.url?.startsWith("/pricing") ? "Pricing" : "Home";
    res.end(`<!doctype html><html><head><title>${title}</title>${snippet}</head><body>
      <button onclick="veyra('consent','granted')">Accept cookies</button>
      <a href="/pricing?utm_source=newsletter">Pricing</a>
      <div data-veyra-form="${form.public_key}"></div>
      <script src="http://localhost:3100/embed.js" async></script></body></html>`);
  });
  await new Promise<void>((resolve) => site.listen(3103, resolve));
  try {
    const ctx = await browser.newContext();
    const shop = await ctx.newPage();
    const sent: string[] = [];
    shop.on("request", (r) => {
      if (r.url().includes("/public/collect/") && r.method() === "POST") sent.push(r.postData() ?? "");
    });
    await shop.goto(`http://localhost:${(site.address() as AddressInfo).port}/`);
    await shop.waitForTimeout(800);
    expect(sent).toHaveLength(0);
    expect((await ctx.cookies()).find((c) => c.name === "_vm_aid")).toBeUndefined();

    const recorded = shop.waitForResponse(
      (r) => r.url().includes("/public/collect/") && r.request().method() === "POST",
    );
    await shop.getByRole("button", { name: "Accept cookies" }).click();
    expect((await recorded).status()).toBe(204);
    expect((await ctx.cookies()).find((c) => c.name === "_vm_aid")).toBeDefined();

    const second = shop.waitForResponse(
      (r) => r.url().includes("/public/collect/") && r.request().method() === "POST",
    );
    await shop.getByRole("link", { name: "Pricing" }).click();
    expect((await second).status()).toBe(204);

    await shop.getByLabel("Email *").fill("visitor@keralacrafts.test");
    await shop.waitForTimeout(1600);
    await shop.getByRole("button", { name: "Sign up" }).click();
    await expect(shop.getByRole("status")).toBeVisible();
    await ctx.close();
  } finally {
    await new Promise((resolve) => site.close(resolve));
  }

  await page.reload();
  await expect(page.getByLabel("Shop", { exact: true })).toContainText("2 events");
  await page.goto("/audience/contacts");
  await page.getByRole("link", { name: "visitor@keralacrafts.test" }).click();
  await expect(page.getByText("Visited a page").first()).toBeVisible();
  await expect(page.getByText("Pricing · /pricing").first()).toBeVisible();
});
