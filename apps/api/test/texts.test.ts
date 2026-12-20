import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addMember, createTestEnv, data, expectStatus, ownerWithOrg, type TestEnv } from "./helpers.js";

/** SMS and WhatsApp text templates (Phase 6): checks, preview, test sends into the test inbox only. */
let env: TestEnv;
let o: Awaited<ReturnType<typeof ownerWithOrg>>;

beforeAll(async () => {
  env = await createTestEnv();
  o = await ownerWithOrg(env, "Texts Co");
});
afterAll(() => env.close());

describe("text templates", () => {
  it("checks an SMS for its opt-out, personalization and parts", async () => {
    const created = await o.client.post("/text-templates", {
      brand_id: o.defaultBrandId,
      channel: "sms",
      name: "Weekend sale",
      body: "Hi {{ contact.first_name }}, 20% off this weekend at {{ brand.name }}",
    });
    expectStatus(created, 201);
    const t = data(created);
    expect(t.whatsapp_category).toBeNull();
    expect(t.issues.map((i: any) => i.code)).toEqual(["opt_out_missing"]);
    expect(t.text).toMatch(/^Hi \S+, 20% off this weekend at /);
    expect(t.length).toMatchObject({ encoding: "gsm7", parts: 1 });

    const bad = data(
      await o.client.patch(`/text-templates/${t.id}`, { body: "Hi {{ contact.password }} STOP" }),
    );
    expect(bad.issues[0]).toMatchObject({ code: "personalization" });

    const fixed = data(
      await o.client.patch(`/text-templates/${t.id}`, {
        body: "Hi {{ contact.first_name }}, 20% off 🎉 Reply STOP to opt out",
        version: bad.version,
      }),
    );
    expect(fixed.issues).toEqual([]);
    expect(fixed.issue_count).toBe(0);
    expect(fixed.length.encoding).toBe("ucs2");
    expectStatus(await o.client.patch(`/text-templates/${t.id}`, { body: "x", version: 1 }), 409);

    const preview = data(
      await o.client.post("/text-preview", {
        brand_id: o.defaultBrandId,
        channel: "sms",
        body: "a".repeat(161),
      }),
    );
    expect(preview.length.parts).toBe(2);
  });

  it("test-sends only into the test inbox, never to a phone", async () => {
    const wa = data(
      await o.client.post("/text-templates", {
        brand_id: o.defaultBrandId,
        channel: "whatsapp",
        name: "Order update",
        body: "Hello {{ contact.first_name }}, your order is ready",
        whatsapp_category: "utility",
        language: "en_GB",
      }),
    );
    expect(wa).toMatchObject({ whatsapp_category: "utility", language: "en_GB", issues: [] });
    expectStatus(await o.client.post(`/text-templates/${wa.id}/test-send`, { to_phone: "98765 43210" }), 422);
    const sent = data(
      await o.client.post(`/text-templates/${wa.id}/test-send`, { to_phone: "+919876543210" }),
    );
    expect(sent.delivered).toBe(false);
    const inbox = data<any[]>(await o.client.get("/captured-texts"));
    expect(inbox[0]).toMatchObject({ channel: "whatsapp", to_phone: "+919876543210", parts: null });
    expect(inbox[0].body).toMatch(/^Hello \S+, your order is ready$/);

    const sms = data(
      await o.client.post("/text-templates", {
        brand_id: o.defaultBrandId,
        channel: "sms",
        name: "No opt-out",
        body: "Hi",
      }),
    );
    expectStatus(
      await o.client.post(`/text-templates/${sms.id}/test-send`, { to_phone: "+919876543210" }),
      422,
    );
  });

  it("keeps names unique per brand and channel, archives, and follows permissions", async () => {
    const t = data(
      await o.client.post("/text-templates", {
        brand_id: o.defaultBrandId,
        channel: "sms",
        name: "Reminder",
      }),
    );
    expectStatus(
      await o.client.post("/text-templates", {
        brand_id: o.defaultBrandId,
        channel: "sms",
        name: "reminder",
      }),
      409,
    );
    expectStatus(
      await o.client.post("/text-templates", {
        brand_id: o.defaultBrandId,
        channel: "whatsapp",
        name: "Reminder",
      }),
      201,
    );
    expectStatus(await o.client.patch(`/text-templates/${t.id}`, { whatsapp_category: "marketing" }), 422);
    await o.client.post(`/text-templates/${t.id}/archive`);
    expect(data<any[]>(await o.client.get("/text-templates?channel=sms")).map((x) => x.id)).not.toContain(
      t.id,
    );
    expect(data<any[]>(await o.client.get("/text-templates?archived=true")).map((x) => x.id)).toContain(t.id);

    const viewer = await addMember(env, o.client, "viewer");
    expectStatus(await viewer.client.get("/text-templates"), 200);
    expectStatus(
      await viewer.client.post("/text-templates", { brand_id: o.defaultBrandId, channel: "sms", name: "V" }),
      403,
    );
    expectStatus(
      await viewer.client.post(`/text-templates/${t.id}/test-send`, { to_phone: "+919876543210" }),
      403,
    );

    const other = data(await o.client.post("/brands", { name: "Second" })).id as string;
    const hidden = data(
      await o.client.post("/text-templates", { brand_id: other, channel: "sms", name: "Other brand" }),
    );
    const limited = await addMember(env, o.client, "content_editor", {
      brand_access: "selected",
      brand_ids: [o.defaultBrandId],
    });
    expectStatus(await limited.client.get(`/text-templates/${hidden.id}`), 404);
    expect(data<any[]>(await limited.client.get("/text-templates")).map((x) => x.id)).not.toContain(
      hidden.id,
    );
  });
});
