import { createHmac } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  checkUrl,
  createWebhookSender,
  isPrivateAddress,
  nextAttempt,
  signature,
  wants,
} from "../src/modules/integrations/index.js";
import { addMember, createTestEnv, data, expectStatus, ownerWithOrg, type TestEnv } from "./helpers.js";

/**
 * Outbound webhooks (Phase 3 slice 3d part 2, INT-03): endpoints and secrets, fan-out of outbox
 * events, signed delivery to a real local HTTP server, retries for 72 hours, the delivery log,
 * replay, test deliveries, and the SSRF guard.
 */

interface Received {
  headers: IncomingHttpHeaders;
  body: string;
}

let env: TestEnv;
let server: Server;
let base: string;
const received: Received[] = [];
/** What the receiving server answers next. */
let answer = 200;

beforeAll(async () => {
  env = await createTestEnv({ WEBHOOKS_ALLOW_PRIVATE: "true" });
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      received.push({ headers: req.headers, body });
      res.statusCode = answer;
      res.end(answer < 300 ? "ok" : "try later");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((r) => server?.close(r));
  await env?.close();
});

function verify(r: Received, secret: string) {
  const [t, v1] = String(r.headers["veyra-signature"]).split(",");
  const ts = Number(t!.slice(2));
  const expected = createHmac("sha256", secret).update(`${ts}.${r.body}`).digest("hex");
  return v1 === `v1=${expected}` && String(ts) === r.headers["veyra-timestamp"];
}

describe("webhook rules", () => {
  it("accepts only https addresses on public host names", () => {
    expect(checkUrl("https://hooks.example.com/veyra", { allowHttp: false })).toBeNull();
    expect(checkUrl("http://hooks.example.com/veyra", { allowHttp: false })).toMatch(/https/);
    expect(checkUrl("https://127.0.0.1/x", { allowHttp: false })).toMatch(/public host name/);
    expect(checkUrl("https://localhost/x", { allowHttp: false })).toMatch(/public host name/);
    expect(checkUrl("https://user:pw@hooks.example.com/", { allowHttp: false })).toMatch(/credentials/);
    expect(checkUrl("not a url", { allowHttp: false })).toMatch(/full address/);
  });

  it("treats private, loopback, metadata and reserved addresses as private", () => {
    for (const ip of [
      "10.1.2.3",
      "127.0.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "192.168.1.1",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "::1",
      "fd00::1",
      "fe80::1",
      "::ffff:10.0.0.1",
    ])
      expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["93.184.216.34", "8.8.8.8", "2606:4700:4700::1111", "172.32.0.1"])
      expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it("retries with back-off for 72 hours, then gives up", () => {
    const created = new Date("2027-01-01T00:00:00Z");
    expect(nextAttempt(created, 1, created)!.getTime() - created.getTime()).toBe(60_000);
    expect(nextAttempt(created, 4, created)!.getTime() - created.getTime()).toBe(3_600_000);
    const late = new Date(created.getTime() + 71 * 3_600_000);
    expect(nextAttempt(created, 9, late)).toBeNull();
  });

  it("signs the timestamp and body, and matches subscribed event types", () => {
    expect(signature("whsec_x", 1700000000, "{}")).toBe(
      `t=1700000000,v1=${createHmac("sha256", "whsec_x").update("1700000000.{}").digest("hex")}`,
    );
    expect(wants(["*"], "contact.created")).toBe(true);
    expect(wants(["form.submitted"], "contact.created")).toBe(false);
  });

  it("refuses to send to private addresses unless allowed (SSRF)", async () => {
    const strict = createWebhookSender({ allowPrivate: false });
    const r = await strict(`${base}/hook`, "{}", {});
    expect(r.status).toBeNull();
    expect(r.error).toMatch(/private address/);
    const before = received.length;
    expect(received.length).toBe(before);
  });
});

describe("webhook endpoints and deliveries", () => {
  it("INT-03: delivers subscribed events, signed, from when the endpoint was created", async () => {
    const o = await ownerWithOrg(env, "Hooks Co");
    // Before the endpoint exists: not delivered.
    expectStatus(await o.client.post("/contacts", { email: "early@example.test" }), 201);

    expectStatus(
      await o.client.post("/webhook-endpoints", { url: `${base}/hook`, event_types: ["no.such_event"] }),
      422,
    );
    const types = data<string[]>(await o.client.get("/webhook-event-types"));
    expect(types).toContain("contact.created");
    expect(types).toContain("message.clicked");
    const created = await o.client.post("/webhook-endpoints", {
      url: `${base}/hook`,
      description: "CRM sync",
      event_types: ["contact.created"],
    });
    expectStatus(created, 201);
    const ep = data(created);
    expect(ep.secret).toMatch(/^whsec_/);
    expect(ep.secret_hint).toBe(ep.secret.slice(-4));
    const listed = data<any[]>(await o.client.get("/webhook-endpoints"));
    expect(listed).toHaveLength(1);
    expect(listed[0].secret).toBeUndefined();
    const stored = await env.owner.query("SELECT secret_sealed FROM webhook_endpoints WHERE id = $1", [
      ep.id,
    ]);
    expect(stored.rows[0].secret_sealed).not.toContain(ep.secret);

    const contact = data(
      await o.client.post("/contacts", { email: "asha@example.test", first_name: "Asha" }),
    );
    expectStatus(await o.client.post("/lists", { name: "Not subscribed", brand_id: null }), 201);

    expect(await env.services.webhooks.fanOut()).toBeGreaterThanOrEqual(1);
    // Running again finds nothing new (every event is consumed once).
    expect(await env.services.webhooks.fanOut()).toBe(0);
    const log = data<any[]>(await o.client.get(`/webhook-endpoints/${ep.id}/deliveries`));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ event_type: "contact.created", status: "pending", attempts: 0 });
    const job = await env.owner.query("SELECT 1 FROM graphile_worker.jobs WHERE key = $1", [
      `webhook-delivery:${log[0].id}`,
    ]);
    expect(job.rowCount).toBe(1);

    answer = 200;
    const before = received.length;
    expect(await env.services.webhooks.deliver(o.orgId, log[0].id)).toBe("succeeded (200)");
    const got = received[before]!;
    expect(verify(got, ep.secret)).toBe(true);
    expect(got.headers["veyra-event-type"]).toBe("contact.created");
    expect(got.headers["content-type"]).toBe("application/json");
    const body = JSON.parse(got.body);
    expect(body).toMatchObject({
      event_type: "contact.created",
      event_version: 1,
      source: "veyra-marketing",
      org_id: o.orgId,
      subject: { type: "contact", id: contact.id },
    });
    expect(got.headers["veyra-event-id"]).toBe(body.event_id);
    // A delivery that succeeded is not sent again.
    expect(await env.services.webhooks.deliver(o.orgId, log[0].id)).toBe("skipped");
    const one = data(await o.client.get(`/webhook-deliveries/${log[0].id}`));
    expect(one).toMatchObject({ status: "succeeded", attempts: 1, last_status: 200, last_response: "ok" });
    expect(one.body.event_id).toBe(body.event_id);
    const health = data(await o.client.get(`/webhook-endpoints/${ep.id}`));
    expect(health.last_success_at).not.toBeNull();
  });

  it("retries failures with back-off, fails after 72 hours, and can be replayed", async () => {
    const o = await ownerWithOrg(env, "Retry Co");
    const ep = data(await o.client.post("/webhook-endpoints", { url: `${base}/flaky`, event_types: ["*"] }));
    expectStatus(await o.client.post("/contacts", { email: "retry@example.test" }), 201);
    await env.services.webhooks.fanOut();
    const [d] = data<any[]>(await o.client.get(`/webhook-endpoints/${ep.id}/deliveries`));

    answer = 500;
    expect(await env.services.webhooks.deliver(o.orgId, d.id)).toBe("retrying (500)");
    const retry = await env.owner.query(
      "SELECT status, attempts, next_attempt_at, last_error FROM webhook_deliveries WHERE id = $1",
      [d.id],
    );
    expect(retry.rows[0]).toMatchObject({ status: "retrying", attempts: 1, last_error: "Answered 500" });
    expect(new Date(retry.rows[0].next_attempt_at).getTime() - env.clock.now().getTime()).toBeLessThanOrEqual(
      60_000,
    );
    const job = await env.owner.query("SELECT run_at FROM graphile_worker.jobs WHERE key = $1", [
      `webhook-delivery:${d.id}`,
    ]);
    expect(new Date(job.rows[0].run_at).getTime()).toBe(new Date(retry.rows[0].next_attempt_at).getTime());

    // Past the 72 hours the delivery has failed for good (the event is made older, rather than moving
    // the clock, which would end the session).
    await env.owner.query(
      "UPDATE webhook_deliveries SET created_at = created_at - interval '73 hours' WHERE id = $1",
      [d.id],
    );
    expect(await env.services.webhooks.deliver(o.orgId, d.id)).toBe("failed (500)");
    const ep2 = await env.owner.query(
      "SELECT consecutive_failures, status FROM webhook_endpoints WHERE id = $1",
      [ep.id],
    );
    // Nothing reached the endpoint for 72 hours, so it is switched off.
    expect(ep2.rows[0]).toMatchObject({ consecutive_failures: 1, status: "disabled" });
    const auditRows = await env.owner.query(
      "SELECT 1 FROM audit_logs WHERE action = 'webhook_endpoint.auto_disabled' AND subject_id = $1",
      [ep.id],
    );
    expect(auditRows.rowCount).toBe(1);
    expect(
      data<any[]>(await o.client.get(`/webhook-endpoints/${ep.id}/deliveries?status=failed`)),
    ).toHaveLength(1);

    // The endpoint is fixed and enabled again: replay sends it at once.
    answer = 204;
    expect(data(await o.client.patch(`/webhook-endpoints/${ep.id}`, { status: "active" }))).toMatchObject({
      status: "active",
      consecutive_failures: 0,
    });
    const replayed = data(await o.client.post(`/webhook-deliveries/${d.id}/replay`));
    expect(replayed).toMatchObject({ status: "succeeded", attempts: 1, last_status: 204 });
    const ep3 = await env.owner.query("SELECT consecutive_failures FROM webhook_endpoints WHERE id = $1", [
      ep.id,
    ]);
    expect(ep3.rows[0].consecutive_failures).toBe(0);
  });

  it("sends tests, rotates the secret, and pauses deliveries while disabled", async () => {
    const o = await ownerWithOrg(env, "Test Hook Co");
    const ep = data(
      await o.client.post("/webhook-endpoints", { url: `${base}/test`, event_types: ["contact.created"] }),
    );
    answer = 200;
    let before = received.length;
    const t = data(await o.client.post(`/webhook-endpoints/${ep.id}/test`));
    expect(t).toMatchObject({ event_type: "webhook.test", status: "succeeded" });
    expect(JSON.parse(received[before]!.body).event_type).toBe("webhook.test");
    expect(verify(received[before]!, ep.secret)).toBe(true);

    const rotated = data(await o.client.post(`/webhook-endpoints/${ep.id}/rotate-secret`));
    expect(rotated.secret).not.toBe(ep.secret);
    before = received.length;
    await o.client.post(`/webhook-endpoints/${ep.id}/test`);
    expect(verify(received[before]!, rotated.secret)).toBe(true);
    expect(verify(received[before]!, ep.secret)).toBe(false);

    const disabled = data(await o.client.patch(`/webhook-endpoints/${ep.id}`, { status: "disabled" }));
    expect(disabled.status).toBe("disabled");
    expectStatus(await o.client.post("/contacts", { email: "paused@example.test" }), 201);
    // Disabled endpoints get no new deliveries.
    await env.services.webhooks.fanOut();
    const log = data<any[]>(await o.client.get(`/webhook-endpoints/${ep.id}/deliveries`));
    expect(log.filter((x) => x.event_type === "contact.created")).toHaveLength(0);

    expectStatus(await o.client.delete(`/webhook-endpoints/${ep.id}`), 204);
    expectStatus(await o.client.get(`/webhook-endpoints/${ep.id}`), 404);
  });

  it("needs developers.manage and every brand", async () => {
    const o = await ownerWithOrg(env, "Perm Hook Co");
    const manager = await addMember(env, o.client, "marketing_manager");
    expectStatus(await manager.client.get("/webhook-endpoints"), 403);
    expectStatus(
      await manager.client.post("/webhook-endpoints", { url: `${base}/x`, event_types: ["*"] }),
      403,
    );
  });
});
