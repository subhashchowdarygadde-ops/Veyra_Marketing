import { chromium, expect, test } from "@playwright/test";
import { signUpWithOrganization } from "./helpers";

/**
 * Custom domains (Phase 5c): add and verify a domain (.test hosts verify without DNS in tests),
 * put a published landing page on it, and a visitor opens it at http://{domain}:3100/{address}
 * (the browser resolves the domain to this machine) and signs up on its form. The app's own screens
 * are not served on the domain.
 */
test("a landing page served on the organization's own domain", async ({ page }) => {
  await signUpWithOrganization(page, { name: "Tara Bose", org: "Hooghly Teas" });
  const HOST = "offers.hooghly.test";

  await page.goto("/forms-pages/domains");
  await expect(page.getByRole("heading", { name: "No domains yet" })).toBeVisible();
  await page.getByLabel("Domain").fill(HOST);
  await page.getByRole("button", { name: "Add domain" }).click();
  const card = page.getByLabel(HOST, { exact: true });
  await expect(card.getByText("Waiting for DNS")).toBeVisible();
  await expect(card.getByText(`_veyra-pages.${HOST}`)).toBeVisible();
  await card.getByRole("button", { name: "Verify" }).click();
  await expect(card.getByText("Verified")).toBeVisible();

  // A form and a page that uses it, through the API as the signed-in owner (the page editor is
  // covered by landing-pages.spec.ts).
  const csrf = decodeURIComponent((await page.context().cookies()).find((c) => c.name === "vm_csrf")!.value);
  const h = { "x-csrf-token": csrf };
  const brand = (await (await page.request.get("/api/v1/brands")).json()).data[0];
  const form = (
    await (
      await page.request.post("/api/v1/forms", {
        headers: h,
        data: {
          name: "Tea letter",
          brand_id: brand.id,
          definition: {
            title: "Get the tea letter",
            submit_label: "Sign up",
            fields: [{ id: "email", type: "email", label: "Email", required: true, maps_to: "email" }],
          },
        },
      })
    ).json()
  ).data;
  expect((await page.request.post(`/api/v1/forms/${form.id}/publish`, { headers: h })).status()).toBe(200);
  const created = (
    await (
      await page.request.post("/api/v1/landing-pages", {
        headers: h,
        data: { name: "Winter flush", brand_id: brand.id },
      })
    ).json()
  ).data;
  const lp = (await (await page.request.get(`/api/v1/landing-pages/${created.id}`)).json()).data;
  const doc = lp.document;
  for (const s of doc.sections)
    for (const c of s.columns) for (const b of c.blocks) if (b.type === "form") b.form_id = form.id;
  const saved = await page.request.patch(`/api/v1/landing-pages/${lp.id}`, {
    headers: h,
    data: { document: doc, title: "Winter flush teas" },
  });
  expect(saved.status()).toBe(200);
  expect((await page.request.post(`/api/v1/landing-pages/${lp.id}/publish`, { headers: h })).status()).toBe(
    200,
  );

  // Choose the domain in the editor.
  await page.goto(`/forms-pages/pages/${lp.id}`);
  await page.getByRole("tab", { name: "Address and search" }).click();
  await page.getByLabel("Domain").selectOption({ label: HOST });
  await page.getByRole("button", { name: "Save" }).first().click();
  await expect(page.getByText(`http://${HOST}/${lp.slug}`).first()).toBeVisible();

  const visitorBrowser = await chromium.launch({ args: [`--host-resolver-rules=MAP ${HOST} 127.0.0.1`] });
  try {
    const v = await visitorBrowser.newPage();
    await v.goto(`http://${HOST}:3100/${lp.slug}`);
    await expect(v).toHaveTitle("Winter flush teas");
    await v.getByLabel("Email *").fill("reader@hooghly.test");
    await v.waitForTimeout(1600);
    await v.getByRole("button", { name: "Sign up" }).click();
    await expect(v.getByText("Thank you. You are signed up.")).toBeVisible();

    // The app is not served on a customer's domain, and unknown pages are not found.
    expect((await v.goto(`http://${HOST}:3100/login`))?.status()).toBe(404);
    expect((await v.goto(`http://${HOST}:3100/no-such-page`))?.status()).toBe(404);
  } finally {
    await visitorBrowser.close();
  }
  // Nor is the internal route on the app's own host.
  expect((await page.request.get(`/d/${HOST}/${lp.slug}`)).status()).toBe(404);
});
