import { expect, request, test } from "@playwright/test";
import { signUpWithOrganization } from "./helpers";

/**
 * Tracking API and contact activity (Phase 2 slice 2d): a server sends events with an API key, an
 * anonymous visitor is identified, and the contact's Activity section shows what they did.
 */
test("events sent with the tracking API appear on the contact's activity", async ({ page, baseURL }) => {
  await signUpWithOrganization(page, { name: "Divya Rao", org: "Malabar Books" });

  // An API key for the website's server, made by the signed-in owner.
  const csrf = decodeURIComponent((await page.context().cookies()).find((c) => c.name === "vm_csrf")!.value);
  const created = await page.request.post("/api/v1/api-keys", {
    headers: { "x-csrf-token": csrf },
    data: { name: "Website", permissions: ["events.track", "contacts.write"] },
  });
  expect(created.status()).toBe(201);
  const secret = (await created.json()).data.secret as string;
  const server = await request.newContext({
    baseURL,
    extraHTTPHeaders: { authorization: `Bearer ${secret}` },
  });

  // A visitor browses anonymously, then signs up.
  const track = await server.post("/api/v1/track", {
    data: { event: "book_previewed", anonymous_id: "browser-42", properties: { title: "Monsoon Tales" } },
  });
  expect(track.status()).toBe(202);
  const identify = await server.post("/api/v1/identify", {
    data: {
      anonymous_id: "browser-42",
      contact: { email: "reader@example.test" },
      traits: { first_name: "Riya" },
    },
  });
  expect((await identify.json()).data).toMatchObject({ created: true, events_linked: 1 });
  await server.post("/api/v1/track", {
    data: {
      event: "order_completed",
      contact: { email: "reader@example.test" },
      properties: { total: 499, currency: "INR" },
    },
  });
  await server.dispose();

  await page.goto("/audience/contacts");
  await page.getByRole("link", { name: "Riya" }).click();
  const activity = page.getByRole("region", { name: "Activity" });
  await expect(activity.getByText("order_completed")).toBeVisible();
  await expect(activity.getByText("book_previewed")).toBeVisible();
  await expect(activity.getByText("title: Monsoon Tales")).toBeVisible();
  await activity.getByLabel("Show activity").selectOption({ label: "Consent" });
  await expect(activity.getByText("No activity yet.")).toBeVisible();
});
