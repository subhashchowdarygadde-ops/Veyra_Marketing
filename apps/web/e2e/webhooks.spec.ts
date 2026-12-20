import { createHmac } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { signUpWithOrganization } from "./helpers";

/**
 * Outbound webhooks end to end (Phase 3 slice 3d part 2): add an endpoint, copy its secret, send a
 * test to a real receiver, check the signature, then a new contact is delivered by the worker.
 */
test("webhooks: endpoint, test delivery, signed event from the worker", async ({ page }) => {
  // The worker's fan-out runs once a minute.
  test.setTimeout(200_000);
  const received: { headers: IncomingHttpHeaders; body: string }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      received.push({ headers: req.headers, body });
      res.end("ok");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/veyra`;
  try {
    await page.setViewportSize({ width: 1400, height: 1000 });
    await signUpWithOrganization(page, { name: "Ravi Kumar", org: "Hook Labs" });
    await page.goto("/settings/webhooks");
    await expect(page.getByRole("heading", { name: "Webhooks" })).toBeVisible();
    await expect(page.getByText("No webhook endpoints yet.")).toBeVisible();

    const form = page.getByRole("form", { name: "Add endpoint" });
    await form.getByLabel("Endpoint address").fill(url);
    await form.getByLabel("Description (optional)").fill("CRM sync");
    await form.getByRole("radio", { name: /Only the events I choose/ }).check();
    await form.getByRole("checkbox", { name: "contact.created" }).check();
    await form.getByRole("button", { name: "Add endpoint" }).click();
    const secret = (await page.getByTestId("webhook-secret").textContent())!.trim();
    expect(secret).toMatch(/^whsec_/);
    await page.getByRole("button", { name: "Done" }).click();
    const row = page.getByRole("row", { name: /CRM sync/ });
    await expect(row).toContainText("contact.created");
    await expect(row).toContainText("No deliveries yet");

    // A test delivery, signed with the secret.
    await row.getByRole("button", { name: "Send test" }).click();
    await expect(row).toContainText("Working");
    expect(received).toHaveLength(1);
    const check = (r: (typeof received)[0]) => {
      const [t, v1] = String(r.headers["veyra-signature"]).split(",");
      const ts = t!.slice(2);
      return v1 === `v1=${createHmac("sha256", secret).update(`${ts}.${r.body}`).digest("hex")}`;
    };
    expect(check(received[0]!)).toBe(true);
    expect(JSON.parse(received[0]!.body).event_type).toBe("webhook.test");

    // A new contact: the worker delivers contact.created within a couple of minutes (fan-out runs
    // every minute).
    await page.goto("/audience/contacts");
    await page.getByRole("button", { name: "Add contact" }).click();
    await page.getByLabel("Email").fill("meera@example.test");
    await page.getByRole("button", { name: "Create contact" }).click();
    await expect(page).toHaveURL(/\/audience\/contacts\/[0-9a-f-]{36}/);
    await expect
      .poll(() => received.filter((r) => r.headers["veyra-event-type"] === "contact.created").length, {
        timeout: 150_000,
        intervals: [2000],
      })
      .toBe(1);
    const event = received.find((r) => r.headers["veyra-event-type"] === "contact.created")!;
    expect(check(event)).toBe(true);
    expect(JSON.parse(event.body)).toMatchObject({ source: "veyra-marketing", subject: { type: "contact" } });

    // The delivery log shows both.
    await page.goto("/settings/webhooks");
    await page
      .getByRole("row", { name: /CRM sync/ })
      .getByRole("button", { name: "Deliveries" })
      .click();
    const log = page.getByRole("table", { name: "Deliveries" });
    await expect(log.getByRole("row", { name: /contact\.created/ })).toContainText("Delivered");
    await expect(log.getByRole("row", { name: /webhook\.test/ })).toContainText("HTTP 200");
  } finally {
    await new Promise((r) => server.close(r));
  }
});
