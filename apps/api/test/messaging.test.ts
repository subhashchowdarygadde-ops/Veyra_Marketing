import { starterDocument } from "@veyra-marketing/content-model";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  SesProvider,
  sendingSettingsFrom,
  type DnsLookup,
  type EmailProvider,
  type OutgoingEmail,
} from "../src/modules/messaging/index.js";
import { addMember, createTestEnv, data, expectStatus, ownerWithOrg, type TestEnv } from "./helpers.js";

/** Sending domains, sender addresses, test sends through the pipeline and the providers (slice 3b). */

/** DNS as a map: published records by name. */
class FakeDns implements DnsLookup {
  txtRecords = new Map<string, string[]>();
  mxRecords = new Map<string, { exchange: string; priority: number }[]>();
  async txt(name: string) {
    const r = this.txtRecords.get(name);
    if (!r) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
    return r;
  }
  async mx(name: string) {
    const r = this.mxRecords.get(name);
    if (!r) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
    return r;
  }
  /** Publishes what the settings page says to publish. */
  publish(records: { type: string; name: string; value: string; priority?: number; purpose: string }[]) {
    for (const r of records) {
      if (r.purpose === "dmarc") continue;
      if (r.type === "MX")
        this.mxRecords.set(r.name, [{ exchange: `${r.value}.`, priority: r.priority ?? 10 }]);
      // Long DKIM values arrive split into chunks, joined by the resolver.
      else this.txtRecords.set(r.name, [...(this.txtRecords.get(r.name) ?? []), r.value]);
    }
  }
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
const dns = new FakeDns();
let o: Awaited<ReturnType<typeof ownerWithOrg>>;

beforeAll(async () => {
  env = await createTestEnv({ DNS_TEST_DOMAINS: "true" }, { dns });
  o = await ownerWithOrg(env, "Sending Co");
});
afterAll(async () => env?.close());

describe("sending domains", () => {
  it("creates a DKIM key and the records to publish, and verifies them in DNS", async () => {
    const created = await o.client.post("/sending-domains", { domain: "Mail.Sending-Co.com" });
    expectStatus(created, 201);
    const d = data(created);
    expect(d).toMatchObject({
      domain: "mail.sending-co.com",
      status: "pending",
      dkim_status: "pending",
      mail_from_domain: "bounce.mail.sending-co.com",
    });
    expect(d).not.toHaveProperty("dkim_private_key");
    expect(d.records.map((r: { purpose: string }) => r.purpose)).toEqual([
      "dkim",
      "mail_from_mx",
      "mail_from_spf",
      "dmarc",
    ]);
    const mx = d.records.find((r: { purpose: string }) => r.purpose === "mail_from_mx");
    expect(mx.value).toBe("feedback-smtp.ap-south-1.amazonses.com");
    expect(d.records[0].name).toMatch(/^vm[0-9a-f]{8}\._domainkey\.mail\.sending-co\.com$/);
    expect(d.records[0].value).toMatch(/^v=DKIM1; k=rsa; p=[A-Za-z0-9+/=]{300,}$/);

    // The private key is stored sealed, never in plain text.
    const { rows } = await env.owner.query("SELECT dkim_private_key FROM sending_domains WHERE id = $1", [
      d.id,
    ]);
    expect(rows[0].dkim_private_key).toMatch(/^v1\./);
    expect(rows[0].dkim_private_key).not.toContain("PRIVATE KEY");

    dns.publish(d.records);
    const checked = data(await o.client.post(`/sending-domains/${d.id}/check`));
    expect(checked).toMatchObject({
      status: "verified",
      dkim_status: "verified",
      mail_from_status: "verified",
      dmarc_status: "pending",
      provider_status: "capture",
    });
    expect(checked.verified_at).toBeTruthy();

    dns.txtRecords.set(`_dmarc.mail.sending-co.com`, ["v=DMARC1; p=quarantine"]);
    expect(data(await o.client.post(`/sending-domains/${d.id}/check`)).dmarc_status).toBe("verified");

    // Records that disappear turn a verified domain to failed, so it cannot be sent from.
    dns.txtRecords.delete(d.records[0].name);
    expect(data(await o.client.post(`/sending-domains/${d.id}/check`))).toMatchObject({
      status: "failed",
      dkim_status: "pending",
    });
    dns.publish([d.records[0]]);
    expect(data(await o.client.post(`/sending-domains/${d.id}/check`)).status).toBe("verified");
  });

  it("refuses bad and duplicate domains, and a second SPF record", async () => {
    for (const domain of ["localhost", "10.0.0.1", "-bad.com", "a..com", "*.example.com"])
      expectStatus(await o.client.post("/sending-domains", { domain }), 422);
    expectStatus(await o.client.post("/sending-domains", { domain: "mail.sending-co.com" }), 409);

    const d = data(await o.client.post("/sending-domains", { domain: "two-spf.com" }));
    dns.publish(d.records);
    dns.txtRecords.set("bounce.two-spf.com", ["v=spf1 include:amazonses.com ~all", "v=spf1 -all"]);
    expect(data(await o.client.post(`/sending-domains/${d.id}/check`)).mail_from_status).toBe("pending");
  });

  it("verifies .test domains without DNS when DNS_TEST_DOMAINS is on", async () => {
    const d = data(await o.client.post("/sending-domains", { domain: "sending-co.test" }));
    expect(d).toMatchObject({ status: "verified", test_domain: true });
  });

  it("needs channels.manage to add or check domains; content editors can read them", async () => {
    const editor = await addMember(env, o.client, "content_editor");
    expectStatus(await editor.client.post("/sending-domains", { domain: "editor.com" }), 403);
    expect(data<unknown[]>(await editor.client.get("/sending-domains")).length).toBeGreaterThan(0);
    const list = data<{ id: string }[]>(await o.client.get("/sending-domains"));
    expectStatus(await editor.client.post(`/sending-domains/${list[0]!.id}/check`), 403);
  });
});

describe("sender addresses and test sends", () => {
  let templateId: string;
  let senderId: string;

  it("needs an address at a sending domain", async () => {
    expectStatus(
      await o.client.post("/sender-identities", {
        from_name: "Team",
        from_email: "team@unknown.com",
        brand_id: null,
      }),
      422,
    );
    const created = await o.client.post("/sender-identities", {
      from_name: 'Sending "Co"\nTeam',
      from_email: "News@Sending-Co.test",
      reply_to: "help@sending-co.test",
      brand_id: o.defaultBrandId,
    });
    expectStatus(created, 201);
    const s = data(created);
    expect(s).toMatchObject({
      from_name: "Sending CoTeam",
      from_email: "news@sending-co.test",
      domain: "sending-co.test",
      domain_status: "verified",
    });
    senderId = s.id;
    expectStatus(
      await o.client.post("/sender-identities", {
        from_name: "Again",
        from_email: "news@sending-co.test",
        brand_id: o.defaultBrandId,
      }),
      409,
    );
    // A domain in use by an active sender cannot be removed.
    const domains = data<{ id: string; domain: string }[]>(await o.client.get("/sending-domains"));
    const used = domains.find((d) => d.domain === "sending-co.test")!;
    expectStatus(await o.client.req("DELETE", `/sending-domains/${used.id}`), 409);
  });

  it("sends a template to members only, after its issues are fixed, through the test inbox", async () => {
    const t = data(await o.client.post("/email-templates", { name: "Welcome", brand_id: o.defaultBrandId }));
    templateId = t.id;
    // The starter template has an empty button link: no test until it is fixed.
    const blocked = await o.client.post(`/email-templates/${t.id}/test-send`, {
      sender_identity_id: senderId,
      to: [o.email],
    });
    expectStatus(blocked, 422);
    expectStatus(
      await o.client.patch(`/email-templates/${t.id}`, {
        subject: "Hello {{ contact.first_name }}",
        document: readyDoc(),
        version: t.version,
      }),
      200,
    );
    // Not a member: refused, so tests cannot be used to send to anyone.
    expectStatus(
      await o.client.post(`/email-templates/${t.id}/test-send`, {
        sender_identity_id: senderId,
        to: ["stranger@example.com"],
      }),
      422,
    );

    const sent = await o.client.post(`/email-templates/${t.id}/test-send`, {
      sender_identity_id: senderId,
      to: [o.email.toUpperCase()],
    });
    expectStatus(sent, 202);
    const { mode, messages } = data(sent);
    expect(mode).toBe("capture");
    expect(messages).toEqual([{ id: expect.any(String), to_address: o.email, status: "queued" }]);

    expect(await env.services.messaging.deliver(o.orgId, messages[0].id, false)).toBe("accepted");
    // A second run of the same job sends nothing.
    expect(await env.services.messaging.deliver(o.orgId, messages[0].id, false)).toBe("skipped");

    const inbox = data<any[]>(await o.client.get("/captured-emails"));
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({
      to_address: o.email,
      subject: "[Test] Hello Asha",
      from_header: '"Sending CoTeam" <news@sending-co.test>',
    });
    const email = data(await o.client.get(`/captured-emails/${inbox[0].id}`));
    expect(email.html).toContain("https://example.com/offer");
    expect(email.text).toContain("Hi Asha,");
    expect(email.reply_to).toBe("help@sending-co.test");
    expect(email.headers).toEqual({ "X-Veyra-Message-Id": messages[0].id });

    const message = data(await o.client.get(`/messages/${messages[0].id}`));
    expect(message).toMatchObject({ status: "accepted", provider: "capture", category: "test" });
    expect(message.events.map((e: { type: string }) => e.type)).toEqual(["queued", "accepted"]);
    // The content is not kept after sending.
    const { rows } = await env.owner.query(
      "SELECT count(*)::int AS n FROM message_payloads WHERE message_id = $1",
      [messages[0].id],
    );
    expect(rows[0].n).toBe(0);
  });

  it("never sends to a suppressed address", async () => {
    expectStatus(
      await o.client.post("/suppressions", { channel: "email", identifier: o.email, reason: "manual" }),
      201,
    );
    const sent = data(
      await o.client.post(`/email-templates/${templateId}/test-send`, {
        sender_identity_id: senderId,
        to: [o.email],
      }),
    );
    expect(await env.services.messaging.deliver(o.orgId, sent.messages[0].id, false)).toBe(
      "rejected (suppressed)",
    );
    expect(data(await o.client.get(`/messages/${sent.messages[0].id}`))).toMatchObject({
      status: "rejected",
      status_reason: "suppressed",
    });
  });

  it("refuses senders of unverified domains or archived ones", async () => {
    const d = data(await o.client.post("/sending-domains", { domain: "pending-co.com" }));
    const s = data(
      await o.client.post("/sender-identities", {
        from_name: "P",
        from_email: "p@pending-co.com",
        brand_id: null,
      }),
    );
    expect(s.domain_status).toBe("pending");
    const member = await addMember(env, o.client, "admin");
    const res = await o.client.post(`/email-templates/${templateId}/test-send`, {
      sender_identity_id: s.id,
      to: [member.email],
    });
    expectStatus(res, 422);
    expect(res.json().error.message).toContain("Verify the domain pending-co.com");
    expectStatus(await o.client.post(`/sender-identities/${senderId}/archive`), 200);
    expectStatus(
      await o.client.post(`/email-templates/${templateId}/test-send`, {
        sender_identity_id: senderId,
        to: [member.email],
      }),
      422,
    );
    expectStatus(await o.client.post(`/sender-identities/${senderId}/restore`), 200);
    expect(d.status).toBe("pending");
  });

  it("lists messages for members with channels.manage only", async () => {
    const page = await o.client.get("/messages?source_type=test");
    expect(data<unknown[]>(page).length).toBeGreaterThanOrEqual(2);
    const editor = await addMember(env, o.client, "content_editor");
    expectStatus(await editor.client.get("/messages"), 403);
    expect(data(await editor.client.get("/sending/status"))).toEqual({
      mode: "capture",
      provider: "capture",
      allowlist_size: 0,
    });
  });
});

describe("allowlist mode", () => {
  it("sends only to allow-listed addresses, through the configured provider", async () => {
    const sent: OutgoingEmail[] = [];
    const provider: EmailProvider = {
      name: "ses",
      registerDomain: async () => "pending",
      send: async (_tx, e) => {
        sent.push(e);
        return { status: "accepted", providerMessageId: `ses-${sent.length}` };
      },
    };
    const allowEnv = await createTestEnv(
      { DNS_TEST_DOMAINS: "true", SENDING_MODE: "allowlist", SENDING_ALLOWLIST: "@allowed.test" },
      { dns, emailProvider: provider },
    );
    try {
      const a = await ownerWithOrg(allowEnv, "Allow Co");
      const d = data(await a.client.post("/sending-domains", { domain: "allow-co.test" }));
      expect(d.provider_status).toBe("pending");
      const s = data(
        await a.client.post("/sender-identities", {
          from_name: "A",
          from_email: "a@allow-co.test",
          brand_id: null,
        }),
      );
      const t = data(
        await a.client.post("/email-templates", {
          name: "T",
          brand_id: a.defaultBrandId,
          subject: "S",
          document: readyDoc(),
        }),
      );
      const res = data(
        await a.client.post(`/email-templates/${t.id}/test-send`, {
          sender_identity_id: s.id,
          to: [a.email],
        }),
      );
      expect(res.mode).toBe("allowlist");
      expect(await allowEnv.services.messaging.deliver(a.orgId, res.messages[0].id, false)).toBe(
        "rejected (not_on_allowlist)",
      );
      expect(sent).toHaveLength(0);
    } finally {
      await allowEnv.close();
    }
  });

  it("refuses live sending and an allowlist mode without a list", () => {
    expect(() =>
      sendingSettingsFrom({ SENDING_MODE: "live", SENDING_ALLOWLIST: "", AWS_REGION: "ap-south-1" }),
    ).toThrow(/approval/);
    expect(() =>
      sendingSettingsFrom({ SENDING_MODE: "allowlist", SENDING_ALLOWLIST: "", AWS_REGION: "ap-south-1" }),
    ).toThrow(/SENDING_ALLOWLIST/);
    expect(() =>
      sendingSettingsFrom({ SENDING_MODE: "allowlist", SENDING_ALLOWLIST: "nope", AWS_REGION: "ap-south-1" }),
    ).toThrow(/not an address/);
    expect(
      sendingSettingsFrom({
        SENDING_MODE: "allowlist",
        SENDING_ALLOWLIST: "Me@Example.com, @team.example.com",
        AWS_REGION: "ap-south-1",
      }).allowlist,
    ).toEqual(["me@example.com", "@team.example.com"]);
  });
});

describe("SES adapter", () => {
  const email: OutgoingEmail = {
    organizationId: "11111111-1111-1111-1111-111111111111",
    messageId: "22222222-2222-2222-2222-222222222222",
    from: '"Team" <team@example.com>',
    to: "someone@example.com",
    replyTo: null,
    subject: "Hello",
    html: "<p>Hi</p>",
    text: "Hi",
    headers: { "X-Veyra-Message-Id": "22222222-2222-2222-2222-222222222222" },
  };

  it("sends raw MIME with tags, and tells rejections from retries", async () => {
    const calls: any[] = [];
    let fail: string | null = null;
    const ses = new SesProvider(
      { region: "ap-south-1", configurationSet: "veyra-events" },
      {
        send: async (cmd: any) => {
          calls.push(cmd.input);
          if (fail) throw Object.assign(new Error("nope"), { name: fail });
          return { MessageId: "0100-abc" };
        },
      },
    );
    expect(await ses.send(null, email)).toEqual({ status: "accepted", providerMessageId: "0100-abc" });
    const input = calls[0];
    expect(input.ConfigurationSetName).toBe("veyra-events");
    expect(input.EmailTags).toEqual([
      { Name: "organization_id", Value: email.organizationId },
      { Name: "message_id", Value: email.messageId },
    ]);
    const mime = Buffer.from(input.Content.Raw.Data).toString("utf8");
    expect(mime).toContain("Subject: Hello");
    expect(mime).toMatch(/X-Veyra-Message-Id: 22222222/i);
    expect(mime).toContain("multipart/alternative");

    fail = "TooManyRequestsException";
    expect((await ses.send(null, email)).status).toBe("retryable");
    fail = "MessageRejected";
    expect(await ses.send(null, email)).toMatchObject({
      status: "rejected",
      reason: "MessageRejected: nope",
    });
  });

  it("registers a domain with our DKIM key and the MAIL FROM domain", async () => {
    const { generateKeyPairSync } = await import("node:crypto");
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    const calls: { name: string; input: any }[] = [];
    const ses = new SesProvider(
      { region: "ap-south-1" },
      {
        send: async (cmd: any) => {
          calls.push({ name: cmd.constructor.name, input: cmd.input });
          if (cmd.constructor.name === "CreateEmailIdentityCommand")
            throw Object.assign(new Error("exists"), { name: "AlreadyExistsException" });
          return { VerificationStatus: "SUCCESS" };
        },
      },
    );
    const status = await ses.registerDomain({
      domain: "example.com",
      selector: "vm1234abcd",
      privateKey,
      mailFromDomain: "bounce.example.com",
    });
    expect(status).toBe("success");
    expect(calls.map((c) => c.name)).toEqual([
      "CreateEmailIdentityCommand",
      "PutEmailIdentityMailFromAttributesCommand",
      "GetEmailIdentityCommand",
    ]);
    expect(calls[0]!.input.DkimSigningAttributes.DomainSigningSelector).toBe("vm1234abcd");
    expect(calls[0]!.input.DkimSigningAttributes.DomainSigningPrivateKey).not.toContain("BEGIN");
    expect(calls[1]!.input).toMatchObject({ MailFromDomain: "bounce.example.com" });
  });
});
