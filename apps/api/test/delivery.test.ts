import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { starterDocument } from "@veyra-marketing/content-model";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DeliveryService,
  PolicyService,
  SnsVerifier,
  nextStatus,
  parseSesEvent,
  pauseReason,
  quietUntil,
  type SnsMessage,
} from "../src/modules/messaging/index.js";
import { addMember, createTestEnv, data, expectStatus, ownerWithOrg, type TestEnv } from "./helpers.js";

/**
 * Delivery events, bounces and complaints to suppression, the sending policy (frequency cap, quiet
 * hours) and the automatic pause (Phase 3 slice 3b part 2).
 */

const TOPIC = "arn:aws:sns:ap-south-1:123456789012:veyra-ses-events";
const CERT_URL = "https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-abc.pem";
const keys = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

/** An SNS message signed the way SNS signs (SignatureVersion 2), with our test key. */
function snsMessage(over: Partial<SnsMessage> & { Message: string }, now = new Date()): SnsMessage {
  const m: SnsMessage = {
    Type: "Notification",
    MessageId: randomUUID(),
    TopicArn: TOPIC,
    Timestamp: now.toISOString(),
    SignatureVersion: "2",
    Signature: "",
    SigningCertURL: CERT_URL,
    ...over,
  };
  const fields =
    m.Type === "Notification"
      ? ["Message", "MessageId", "Timestamp", "TopicArn", "Type"]
      : ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"];
  const text = fields.map((k) => `${k}\n${(m as unknown as Record<string, string>)[k]}\n`).join("");
  return { ...m, Signature: sign("RSA-SHA256", Buffer.from(text), keys.privateKey).toString("base64") };
}

function readyDoc() {
  const d = starterDocument();
  for (const s of d.sections)
    for (const c of s.columns) {
      c.blocks = c.blocks.filter((b) => b.type !== "logo");
      for (const b of c.blocks) if (b.type === "button") b.url = "https://example.com/offer";
    }
  return d;
}

let env: TestEnv;
let o: Awaited<ReturnType<typeof ownerWithOrg>>;
let senderId: string;
let templateId: string;
const fetched: string[] = [];

beforeAll(async () => {
  env = await createTestEnv(
    { DNS_TEST_DOMAINS: "true", SES_EVENTS_TOPIC_ARN: TOPIC },
    {
      snsVerifier: new SnsVerifier(async (url) => {
        fetched.push(url);
        return keys.publicKey;
      }),
    },
  );
  o = await ownerWithOrg(env, "Delivery Co");
  await o.client.post("/sending-domains", { domain: "delivery-co.test" });
  senderId = data(
    await o.client.post("/sender-identities", {
      from_name: "D",
      from_email: "d@delivery-co.test",
      brand_id: null,
    }),
  ).id;
  templateId = data(
    await o.client.post("/email-templates", {
      name: "T",
      brand_id: o.defaultBrandId,
      subject: "S",
      document: readyDoc(),
    }),
  ).id;
});
afterAll(async () => env?.close());

/** A test email to a new member of the organization, sent to the test inbox. */
async function sentTest() {
  const member = await addMember(env, o.client, "viewer");
  const res = data(
    await o.client.post(`/email-templates/${templateId}/test-send`, {
      sender_identity_id: senderId,
      to: [member.email],
    }),
  );
  const id = res.messages[0].id as string;
  expect(await env.services.messaging.deliver(o.orgId, id, false)).toBe("accepted");
  const captured = data<any[]>(await o.client.get("/captured-emails")).find((c) => c.message_id === id);
  return { messageId: id, capturedId: captured.id as string, address: member.email };
}

describe("simulated delivery events (capture mode)", () => {
  it("marks a message delivered only from a delivery event", async () => {
    const m = await sentTest();
    expect(data(await o.client.get(`/messages/${m.messageId}`)).status).toBe("accepted");
    const r = data(await o.client.post(`/captured-emails/${m.capturedId}/simulate`, { type: "delivered" }));
    expect(r.result).toBe("delivered");
    const message = data(await o.client.get(`/messages/${m.messageId}`));
    expect(message.status).toBe("delivered");
    expect(message.events.map((e: { type: string }) => e.type)).toEqual(["queued", "accepted", "delivered"]);
  });

  it("suppresses the address on a hard bounce, and never sends to it again", async () => {
    const m = await sentTest();
    const r = data(
      await o.client.post(`/captured-emails/${m.capturedId}/simulate`, { type: "bounced_hard" }),
    );
    expect(r.result).toBe("bounced_hard: suppressed");
    expect(data(await o.client.get(`/messages/${m.messageId}`))).toMatchObject({ status: "bounced_hard" });
    const check = data(
      await o.client.post("/suppressions/check", { channel: "email", identifier: m.address }),
    );
    expect(check).toMatchObject({ suppressed: true, suppression: { reason: "hard_bounce" } });
    expect(check.suppression.source_ref).toBe(`message:${m.messageId}`);

    // A later "delivered" does not undo the bounce; a second bounce adds no second suppression.
    await o.client.post(`/captured-emails/${m.capturedId}/simulate`, { type: "delivered" });
    expect(data(await o.client.get(`/messages/${m.messageId}`)).status).toBe("bounced_hard");
    expectStatus(
      await o.client.post(`/captured-emails/${m.capturedId}/simulate`, { type: "bounced_hard" }),
      200,
    );

    const again = data(
      await o.client.post(`/email-templates/${templateId}/test-send`, {
        sender_identity_id: senderId,
        to: [m.address],
      }),
    );
    expect(await env.services.messaging.deliver(o.orgId, again.messages[0].id, false)).toBe(
      "rejected (suppressed)",
    );
  });

  it("suppresses on a complaint", async () => {
    const m = await sentTest();
    await o.client.post(`/captured-emails/${m.capturedId}/simulate`, { type: "delivered" });
    await o.client.post(`/captured-emails/${m.capturedId}/simulate`, { type: "complained" });
    expect(data(await o.client.get(`/messages/${m.messageId}`)).status).toBe("complained");
    const check = data(
      await o.client.post("/suppressions/check", { channel: "email", identifier: m.address }),
    );
    expect(check.suppression.reason).toBe("complaint");
  });

  it("needs channels.manage", async () => {
    const m = await sentTest();
    const editor = await addMember(env, o.client, "content_editor");
    expectStatus(
      await editor.client.post(`/captured-emails/${m.capturedId}/simulate`, { type: "delivered" }),
      403,
    );
  });
});

describe("SES events through SNS", () => {
  async function sesMessage(providerMessageId: string) {
    const id = randomUUID();
    await env.owner.query(
      `INSERT INTO messages (id, organization_id, category, source_type, to_address, idempotency_key, provider, provider_message_id, status)
       VALUES ($1, $2, 'test', 'test', $3, $4, 'ses', $5, 'accepted')`,
      [id, o.orgId, `ses.${id.slice(0, 8)}@example.test`, `k-${id}`, providerMessageId],
    );
    return id;
  }
  const post = (body: string) =>
    env.app.inject({
      method: "POST",
      url: "/api/v1/public/webhooks/ses",
      headers: { "content-type": "text/plain; charset=UTF-8" },
      payload: body,
    });

  it("verifies the signature, stores the event and applies it in the worker", async () => {
    const providerId = `0100-${randomUUID()}`;
    const messageId = await sesMessage(providerId);
    const event = {
      eventType: "Bounce",
      mail: { messageId: providerId, timestamp: new Date().toISOString() },
      bounce: {
        bounceType: "Permanent",
        bounceSubType: "NoEmail",
        timestamp: new Date().toISOString(),
        bouncedRecipients: [{ emailAddress: "x", diagnosticCode: "smtp; 550 5.1.1 user unknown" }],
      },
    };
    const res = await post(JSON.stringify(snsMessage({ Message: JSON.stringify(event) })));
    expect(res.statusCode).toBe(202);
    expect(fetched).toContain(CERT_URL);

    const { rows } = await env.owner.query(
      "SELECT id FROM inbound_webhooks WHERE provider = 'ses' ORDER BY received_at DESC LIMIT 1",
    );
    expect(await env.services.delivery.process(rows[0].id)).toBe("bounced_hard: suppressed");
    expect(await env.services.delivery.process(rows[0].id)).toBe("already processed");
    const m = data(await o.client.get(`/messages/${messageId}`));
    expect(m).toMatchObject({ status: "bounced_hard", status_reason: "NoEmail" });
    expect(m.events.at(-1)).toMatchObject({ type: "bounced_hard", data: { bounce_sub_type: "NoEmail" } });
  });

  it("refuses bad signatures, other topics, old messages and certificates from other hosts", async () => {
    const msg = JSON.stringify({ eventType: "Delivery", mail: { messageId: "x" }, delivery: {} });
    const good = snsMessage({ Message: msg });
    expect(
      (await post(JSON.stringify({ ...good, Message: msg.replace("Delivery", "Bounce") }))).statusCode,
    ).toBe(403);
    expect(
      (await post(JSON.stringify(snsMessage({ Message: msg, TopicArn: `${TOPIC}-other` })))).statusCode,
    ).toBe(403);
    const old = snsMessage({ Message: msg }, new Date(Date.now() - 3 * 60 * 60 * 1000));
    expect((await post(JSON.stringify(old))).statusCode).toBe(403);
    const evil = snsMessage({
      Message: msg,
      SigningCertURL: "https://sns.ap-south-1.amazonaws.com.evil.example/x.pem",
    });
    expect((await post(JSON.stringify(evil))).statusCode).toBe(403);
    expect((await post("not json")).statusCode).toBe(422);
  });

  it("confirms the subscription only at an SNS address", async () => {
    const confirmed: string[] = [];
    const delivery = new DeliveryService(
      env.db,
      env.clock,
      new PolicyService(env.db, env.clock),
      async () => false,
      new SnsVerifier(async () => keys.publicKey),
      { mode: "allowlist", sesEventsTopicArn: TOPIC },
      async (url) => void confirmed.push(url),
    );
    const sub = snsMessage({
      Type: "SubscriptionConfirmation",
      Message: "You have chosen to subscribe",
      SubscribeURL: "https://sns.ap-south-1.amazonaws.com/?Action=ConfirmSubscription&Token=t",
      Token: "t",
    });
    expect(await delivery.receiveSes(JSON.stringify(sub))).toBe("confirmed");
    expect(confirmed).toEqual([sub.SubscribeURL]);
    const elsewhere = snsMessage({
      Type: "SubscriptionConfirmation",
      Message: "x",
      SubscribeURL: "https://attacker.example/confirm",
      Token: "t",
    });
    await expect(delivery.receiveSes(JSON.stringify(elsewhere))).rejects.toThrow(/subscription/);
  });

  it("reads SES delivery, delay, complaint and reject events", () => {
    const mail = { messageId: "m1", timestamp: "2026-12-18T10:00:00Z" };
    expect(
      parseSesEvent({ eventType: "Delivery", mail, delivery: { timestamp: "2026-12-18T10:00:05Z" } }),
    ).toEqual([
      {
        providerMessageId: "m1",
        type: "delivered",
        occurredAt: new Date("2026-12-18T10:00:05Z"),
        detail: {},
      },
    ]);
    expect(parseSesEvent({ eventType: "Bounce", mail, bounce: { bounceType: "Transient" } })[0]!.type).toBe(
      "bounced_soft",
    );
    expect(parseSesEvent({ eventType: "Complaint", mail, complaint: {} })[0]!.type).toBe("complained");
    expect(parseSesEvent({ eventType: "Reject", mail, reject: { reason: "Bad content" } })[0]!.type).toBe(
      "rejected",
    );
    expect(parseSesEvent({ eventType: "DeliveryDelay", mail, deliveryDelay: {} })[0]!.type).toBe("deferred");
    expect(parseSesEvent({ eventType: "Open", mail })).toEqual([]);
    expect(parseSesEvent({ eventType: "Delivery" })).toEqual([]);
  });
});

describe("sending policy", () => {
  async function marketingMessage(contactId: string) {
    const id = randomUUID();
    await env.owner.query(
      `INSERT INTO messages (id, organization_id, category, source_type, contact_id, to_address, idempotency_key)
       VALUES ($1, $2, 'marketing', 'campaign', $3, $4, $5)`,
      [id, o.orgId, contactId, `c.${id.slice(0, 8)}@example.test`, `k-${id}`],
    );
    await env.owner.query(
      `INSERT INTO message_payloads (message_id, organization_id, from_header, subject, html, text)
       VALUES ($1, $2, 'd@delivery-co.test', 'S', '<p>x</p>', 'x')`,
      [id, o.orgId],
    );
    return id;
  }

  it("has defaults and checks its input", async () => {
    const p = data(await o.client.get("/sending/policy"));
    expect(p).toMatchObject({
      frequency_cap_count: 3,
      frequency_cap_days: 7,
      quiet_hours_start: null,
      quiet_hours_end: null,
      paused_at: null,
      reputation: { window_days: 7, limits: { bounce_rate: 0.05, complaint_rate: 0.003 } },
    });
    const base = {
      frequency_cap_count: 2,
      frequency_cap_days: 7,
      quiet_hours_start: null,
      quiet_hours_end: null,
    };
    expectStatus(await o.client.req("PUT", "/sending/policy", { ...base, quiet_hours_start: "21:00" }), 422);
    expectStatus(
      await o.client.req("PUT", "/sending/policy", {
        ...base,
        quiet_hours_start: "25:00",
        quiet_hours_end: "08:00",
      }),
      422,
    );
    const editor = await addMember(env, o.client, "content_editor");
    expectStatus(await editor.client.req("PUT", "/sending/policy", base), 403);
    expect(data(await o.client.req("PUT", "/sending/policy", base)).frequency_cap_count).toBe(2);
  });

  it("caps marketing messages per contact, and holds them during quiet hours", async () => {
    const contact = data(await o.client.post("/contacts", { email: "capped@example.test" })).id;
    for (let i = 0; i < 2; i++)
      expect(await env.services.messaging.deliver(o.orgId, await marketingMessage(contact), false)).toBe(
        "accepted",
      );
    expect(await env.services.messaging.deliver(o.orgId, await marketingMessage(contact), false)).toBe(
      "rejected (frequency_cap)",
    );

    // Quiet hours around the current time in the organization's time zone (Europe/Berlin).
    const hour = Number(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/Berlin",
        hour: "2-digit",
        hourCycle: "h23",
      }).format(env.clock.now()),
    );
    const hh = (h: number) => `${String((h + 24) % 24).padStart(2, "0")}:00`;
    await o.client.req("PUT", "/sending/policy", {
      frequency_cap_count: null,
      frequency_cap_days: 7,
      quiet_hours_start: hh(hour),
      quiet_hours_end: hh(hour + 2),
    });
    const other = data(await o.client.post("/contacts", { email: "quiet@example.test" })).id;
    const held = await marketingMessage(other);
    expect(await env.services.messaging.deliver(o.orgId, held, false)).toMatch(
      /^deferred until .* \(quiet hours\)$/,
    );
    const m = data(await o.client.get(`/messages/${held}`));
    expect(m.status).toBe("queued");
    expect(m.events.at(-1)).toMatchObject({ type: "deferred", data: { reason: "quiet_hours" } });
    await o.client.req("PUT", "/sending/policy", {
      frequency_cap_count: 3,
      frequency_cap_days: 7,
      quiet_hours_start: null,
      quiet_hours_end: null,
    });
    // Test messages are never capped or held.
    expect((await sentTest()).messageId).toBeTruthy();
  });

  it("pauses marketing sending when hard bounces pass 5% over 7 days, until an operator resumes", async () => {
    const day = env.clock.now().toISOString().slice(0, 10);
    await env.owner.query(
      `INSERT INTO send_reputation_daily (organization_id, day, accepted, bounced_hard)
       VALUES ($1, $2, 200, 10)
       ON CONFLICT (organization_id, day) DO UPDATE SET accepted = send_reputation_daily.accepted + 200, bounced_hard = 10`,
      [o.orgId, day],
    );
    const m = await sentTest();
    const r = data(
      await o.client.post(`/captured-emails/${m.capturedId}/simulate`, { type: "bounced_hard" }),
    );
    expect(r.result).toBe("bounced_hard: suppressed; sending paused");
    const policy = data(await o.client.get("/sending/policy"));
    expect(policy.paused_at).toBeTruthy();
    expect(policy.pause_reason).toMatch(/^Hard bounces 5\.\d+% of \d+ emails in 7 days \(limit 5%\)$/);

    const contact = data(await o.client.post("/contacts", { email: "paused@example.test" })).id;
    expect(await env.services.messaging.deliver(o.orgId, await marketingMessage(contact), false)).toBe(
      "rejected (sending_paused)",
    );
    // Test sends to the team still work while paused.
    expect((await sentTest()).messageId).toBeTruthy();

    await env.services.policies.resume(o.orgId, "Bad list removed after review");
    expect(data(await o.client.get("/sending/policy")).paused_at).toBeNull();
    const audit = data<any[]>(await o.client.get("/audit-logs"));
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["sending.paused", "sending.resumed"]));
  });
});

describe("rules", () => {
  it("never moves a final outcome back", () => {
    expect(nextStatus("accepted", "delivered")).toBe("delivered");
    expect(nextStatus("bounced_hard", "delivered")).toBe("bounced_hard");
    expect(nextStatus("delivered", "complained")).toBe("complained");
    expect(nextStatus("delivered", "deferred")).toBe("delivered");
    expect(nextStatus("deferred", "delivered")).toBe("delivered");
  });

  it("finds quiet hours across midnight in the contact's time zone", () => {
    const q = { start: "21:00", end: "08:00" };
    // 22:30 in Kolkata (UTC+5:30) is 17:00 UTC: quiet until 08:00 local = 02:30 UTC (+1 minute).
    expect(quietUntil(new Date("2026-12-18T17:00:00Z"), "Asia/Kolkata", q)).toEqual(
      new Date("2026-12-19T02:31:00Z"),
    );
    expect(quietUntil(new Date("2026-12-18T06:00:00Z"), "Asia/Kolkata", q)).toBeNull();
    expect(
      quietUntil(new Date("2026-12-18T06:00:00Z"), "Not/AZone", { start: "05:00", end: "07:00" }),
    ).toEqual(new Date("2026-12-18T07:01:00Z"));
  });

  it("pauses only above the limits and a minimum volume", () => {
    expect(pauseReason({ accepted: 50, delivered: 0, bounced_hard: 40, complained: 0 })).toBeNull();
    expect(pauseReason({ accepted: 1000, delivered: 0, bounced_hard: 50, complained: 3 })).toBeNull();
    expect(pauseReason({ accepted: 1000, delivered: 0, bounced_hard: 51, complained: 0 })).toMatch(
      /Hard bounces/,
    );
    expect(pauseReason({ accepted: 1000, delivered: 0, bounced_hard: 0, complained: 4 })).toMatch(
      /Complaints/,
    );
  });
});
