import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addMember, createTestEnv, data, expectStatus, ownerWithOrg, type TestEnv } from "./helpers.js";
import { testAppUrl } from "./env.js";

/** Consent ledger, subscription topics and suppressions (consent module, J5 groundwork). */
let env: TestEnv;
let o: Awaited<ReturnType<typeof ownerWithOrg>>;

beforeAll(async () => {
  env = await createTestEnv();
  o = await ownerWithOrg(env, "Consent Co");
});
afterAll(() => env.close());

const marketing = async (id: string) => data(await o.client.get(`/contacts/${id}`)).marketing.email;
const usage = async () => data(await o.client.get("/usage")).usage.marketable_contacts;

async function ledger(contactId: string | null, orgId = o.orgId) {
  const { rows } = await env.owner.query(
    "SELECT contact_id, channel, topic_id, status, basis, source, identifier_hash FROM consent_records WHERE organization_id = $1 AND ($2::uuid IS NULL OR contact_id = $2) ORDER BY occurred_at, id",
    [orgId, contactId],
  );
  return rows;
}

describe("channel consent", () => {
  it("needs a basis to opt in, records proof once and makes the contact marketable", async () => {
    const c = data(await o.client.post("/contacts", { email: "optin@example.test" }));
    const before = await usage();
    expectStatus(
      await o.client.post(`/contacts/${c.id}/consent`, { channel: "email", status: "opted_in" }),
      422,
    );
    const res = await o.client.post(`/contacts/${c.id}/consent`, {
      channel: "email",
      status: "opted_in",
      basis: "consent",
      note: "Signed up at the trade fair, paper form 42",
    });
    expectStatus(res, 200);
    expect(data(res).channels.email).toMatchObject({
      status: "opted_in",
      basis: "consent",
      marketable: true,
    });
    // The same change again adds nothing to the ledger.
    await o.client.post(`/contacts/${c.id}/consent`, {
      channel: "email",
      status: "opted_in",
      basis: "consent",
    });
    const rows = await ledger(c.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "opted_in", basis: "consent", source: "manual" });
    expect(rows[0].identifier_hash).toBeInstanceOf(Buffer);
    expect(await usage()).toBe(before + 1);

    const history = data(await o.client.get(`/contacts/${c.id}/consent`));
    expect(history.records[0].evidence).toEqual({ note: "Signed up at the trade fair, paper form 42" });
  });

  it("opting out withdraws marketability and announces the unsubscribe", async () => {
    const c = data(await o.client.post("/contacts", { email: "optout@example.test" }));
    await o.client.post(`/contacts/${c.id}/consent`, {
      channel: "email",
      status: "opted_in",
      basis: "consent",
    });
    await o.client.post(`/contacts/${c.id}/consent`, { channel: "email", status: "opted_out" });
    expect(await marketing(c.id)).toMatchObject({ status: "opted_out", basis: null, marketable: false });
    const { rows } = await env.owner.query(
      "SELECT payload FROM outbox_events WHERE organization_id = $1 AND event_type = 'contact.unsubscribed'",
      [o.orgId],
    );
    expect(rows.map((r) => r.payload)).toContainEqual({ contact_id: c.id, channel: "email", via: "manual" });
    expect((await ledger(c.id)).map((r) => r.status)).toEqual(["opted_in", "opted_out"]);
  });

  it("keeps the ledger append-only for the application, and after erasure", async () => {
    const c = data(await o.client.post("/contacts", { email: "proof@example.test" }));
    await o.client.post(`/contacts/${c.id}/consent`, {
      channel: "email",
      status: "opted_in",
      basis: "consent",
    });
    const pool = new pg.Pool({ connectionString: testAppUrl(), max: 1 });
    try {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.org_id', $1, true)", [o.orgId]);
        await expect(client.query("UPDATE consent_records SET status = 'opted_out'")).rejects.toThrow(
          /permission denied/,
        );
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    } finally {
      await pool.end();
    }
    expectStatus(await o.client.delete(`/contacts/${c.id}`), 204);
    const { rows } = await env.owner.query(
      "SELECT contact_id, status FROM consent_records WHERE organization_id = $1 AND contact_id IS NULL",
      [o.orgId],
    );
    expect(rows).toContainEqual({ contact_id: null, status: "opted_in" });
  });
});

describe("subscription topics", () => {
  it("are subscribed by default on channel opt-in and must match the channel", async () => {
    const news = data(
      await o.client.post("/subscription-topics", {
        brand_id: o.defaultBrandId,
        name: "Monthly news",
        default_for_new: true,
      }),
    );
    const sms = data(
      await o.client.post("/subscription-topics", {
        brand_id: o.defaultBrandId,
        name: "Offers",
        channel: "sms",
      }),
    );
    expectStatus(
      await o.client.post("/subscription-topics", { brand_id: o.defaultBrandId, name: "monthly NEWS" }),
      409,
    );
    const c = data(await o.client.post("/contacts", { email: "topics@example.test", phone: "+14155550100" }));
    const state = data(
      await o.client.post(`/contacts/${c.id}/consent`, {
        channel: "email",
        status: "opted_in",
        basis: "consent",
      }),
    );
    expect(state.topics.find((t: any) => t.topic_id === news.id)).toMatchObject({ status: "opted_in" });
    expect(state.topics.find((t: any) => t.topic_id === sms.id)).toMatchObject({ status: "not_set" });
    expectStatus(
      await o.client.post(`/contacts/${c.id}/consent`, {
        channel: "email",
        topic_id: sms.id,
        status: "opted_in",
        basis: "consent",
      }),
      422,
    );
    // Opting out of one topic leaves the channel consent alone.
    const after = data(
      await o.client.post(`/contacts/${c.id}/consent`, {
        channel: "email",
        topic_id: news.id,
        status: "opted_out",
      }),
    );
    expect(after.channels.email.marketable).toBe(true);
    expect(after.topics.find((t: any) => t.topic_id === news.id).status).toBe("opted_out");
    // Archived topics accept no new opt-ins.
    expectStatus(await o.client.post(`/subscription-topics/${news.id}/archive`), 200);
    expectStatus(
      await o.client.post(`/contacts/${c.id}/consent`, {
        channel: "email",
        topic_id: news.id,
        status: "opted_in",
        basis: "consent",
      }),
      422,
    );
  });
});

describe("suppressions", () => {
  it("win over consent, survive erasure and can be removed with an audit trail", async () => {
    const c = data(await o.client.post("/contacts", { email: "Bounce.Me@example.test" }));
    await o.client.post(`/contacts/${c.id}/consent`, {
      channel: "email",
      status: "opted_in",
      basis: "consent",
    });
    const before = await usage();
    const s = await o.client.post("/suppressions", {
      channel: "email",
      identifier: "bounce.me@EXAMPLE.test",
      reason: "legal",
      note: "Court order",
    });
    expectStatus(s, 201);
    expect(data(s)).toMatchObject({
      contact_id: c.id,
      identifier_hint: "b***@example.test",
      reason: "legal",
    });
    expect(JSON.stringify(data(s))).not.toContain("bounce.me");
    expect(await marketing(c.id)).toMatchObject({ status: "opted_in", suppressed: true, marketable: false });
    expect(await usage()).toBe(before - 1);
    expectStatus(
      await o.client.post("/suppressions", { channel: "email", identifier: "bounce.me@example.test" }),
      409,
    );
    expectStatus(
      await o.client.post("/suppressions", {
        channel: "email",
        identifier: "x@example.test",
        reason: "hard_bounce",
      }),
      422,
    );
    expect(
      data(
        await o.client.post("/suppressions/check", {
          channel: "email",
          identifier: "BOUNCE.ME@example.test",
        }),
      ).suppressed,
    ).toBe(true);

    // Erase and re-create the contact: the address is still suppressed.
    expectStatus(await o.client.delete(`/contacts/${c.id}`), 204);
    const again = data(await o.client.post("/contacts", { email: "bounce.me@example.test" }));
    expect(again.marketing.email.suppressed).toBe(true);

    expectStatus(await o.client.delete(`/suppressions/${data(s).id}`), 204);
    expect((await marketing(again.id)).suppressed).toBe(false);
    const { rows } = await env.owner.query(
      "SELECT action FROM audit_logs WHERE organization_id = $1 AND subject_id = $2 ORDER BY occurred_at",
      [o.orgId, data(s).id],
    );
    expect(rows.map((r) => r.action)).toEqual(["suppression.created", "suppression.removed"]);
  });

  it("expire when they have an end date", async () => {
    const c = data(await o.client.post("/contacts", { phone: "+447700900123" }));
    await o.client.post("/suppressions", {
      channel: "sms",
      identifier: "+44 7700 900123",
      expires_at: new Date(env.clock.now().getTime() + 60_000).toISOString(),
    });
    const sms = async () => data(await o.client.get(`/contacts/${c.id}`)).marketing.sms;
    expect((await sms()).suppressed).toBe(true);
    env.clock.advance(120_000);
    expect((await sms()).suppressed).toBe(false);
    // An expired suppression gives way to a new one for the same number.
    expectStatus(await o.client.post("/suppressions", { channel: "sms", identifier: "+447700900123" }), 201);
  });

  it("are managed only with compliance permission", async () => {
    const cm = await addMember(env, o.client, "campaign_manager");
    expectStatus(await cm.client.get("/suppressions"), 200);
    expectStatus(
      await cm.client.post("/suppressions", { channel: "email", identifier: "cm@example.test" }),
      403,
    );
    expectStatus(
      await cm.client.post("/subscription-topics", { brand_id: o.defaultBrandId, name: "CM topic" }),
      403,
    );
  });
});
