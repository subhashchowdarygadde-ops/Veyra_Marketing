import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  Client,
  addMember,
  createTestEnv,
  data,
  expectStatus,
  lastEmail,
  ownerWithOrg,
  tokenFrom,
  type TestEnv,
} from "./helpers.js";

/** Forms, public submissions, double opt-in and the preference centre (Phase 2 slice 2d). */
let env: TestEnv;
let o: Awaited<ReturnType<typeof ownerWithOrg>>;
let anon: Client;
let listId: string;
let tagId: string;
let topicId: string;

const WEB = "http://localhost:3000";

const definition = (extra: object[] = []) => ({
  title: "Newsletter",
  submit_label: "Subscribe",
  fields: [
    { id: "email", type: "email", label: "Email", required: true, maps_to: "email" },
    { id: "first_name", type: "text", label: "First name", maps_to: "first_name" },
    {
      id: "country",
      type: "select",
      label: "Country",
      maps_to: "country",
      options: [
        { value: "DE", label: "Germany" },
        { value: "IN", label: "India" },
      ],
    },
    { id: "campaign", type: "hidden", label: "Campaign", maps_to: "job_title", default_value: "spring" },
    {
      id: "news",
      type: "consent",
      label: "News",
      consent: { channel: "email", topic_id: topicId, text: "Send me the monthly newsletter." },
    },
    ...extra,
  ],
});

async function publishedForm(settings: object = {}, name = `Form ${Math.random()}`) {
  const created = await o.client.post("/forms", {
    name,
    brand_id: o.defaultBrandId,
    definition: definition(),
    settings: { list_ids: [listId], tag_ids: [tagId], ...settings },
  });
  expectStatus(created, 201);
  const form = data(created);
  expectStatus(await o.client.post(`/forms/${form.id}/publish`), 200);
  return form as { id: string; public_key: string };
}

const submit = (key: string, values: object, extra: object = {}, headers: Record<string, string> = {}) =>
  anon.req("POST", `/public/forms/${key}/submit`, { values, elapsed_ms: 5000, ...extra }, headers);

const contactByEmail = async (email: string) =>
  data<any[]>(await o.client.get(`/contacts?q=${encodeURIComponent(email)}`))[0];

const consentOf = async (id: string) => data(await o.client.get(`/contacts/${id}/consent`));

beforeAll(async () => {
  env = await createTestEnv();
  o = await ownerWithOrg(env, "Forms Co");
  anon = new Client(env.app);
  listId = data(await o.client.post("/lists", { name: "Newsletter", brand_id: o.defaultBrandId })).id;
  tagId = data(await o.client.post("/tags", { name: "web-signup" })).id;
  topicId = data(
    await o.client.post("/subscription-topics", {
      brand_id: o.defaultBrandId,
      channel: "email",
      name: "Monthly news",
    }),
  ).id;
});
afterAll(() => env.close());

describe("building forms", () => {
  it("creates a draft with a default email field, then publishes it", async () => {
    const res = await o.client.post("/forms", { name: "Footer", brand_id: o.defaultBrandId });
    expectStatus(res, 201);
    const form = data(res);
    expect(form).toMatchObject({ status: "draft", published_version: null, has_changes: true });
    expect(form.public_key).toMatch(/^[A-Za-z0-9_-]{16,40}$/);
    expect(form.definition.fields).toHaveLength(1);

    const published = data(await o.client.post(`/forms/${form.id}/publish`));
    expect(published).toMatchObject({ status: "published", published_version: 1, has_changes: false });
    const edited = data(
      await o.client.patch(`/forms/${form.id}`, { settings: { success_message: "Thanks!" } }),
    );
    expect(edited).toMatchObject({ has_changes: true, published_version: 1 });
    expect(edited.settings).toMatchObject({ success_message: "Thanks!", double_opt_in: "off" });
    // Stale version
    expectStatus(await o.client.patch(`/forms/${form.id}`, { name: "X", version: 1 }), 409);
    // Duplicate name in the brand
    expectStatus(await o.client.post("/forms", { name: "footer", brand_id: o.defaultBrandId }), 409);
  });

  it("checks the form's structure and what it refers to", async () => {
    const bad = await o.client.post("/forms", {
      name: "Bad",
      brand_id: o.defaultBrandId,
      definition: {
        submit_label: "Go",
        fields: [
          { id: "Name", type: "text", label: "Name", maps_to: "first_name" },
          { id: "c", type: "consent", label: "SMS", maps_to: "email", consent: { channel: "sms", text: "" } },
          { id: "x", type: "text", label: "X", maps_to: "attributes.nope" },
        ],
      },
      settings: {
        list_ids: ["00000000-0000-4000-8000-000000000000"],
        allowed_origins: ["http://example.com/path"],
      },
    });
    expectStatus(bad, 422);
    const fields = (bad.json() as any).error.details.map((d: any) => d.field);
    expect(fields).toEqual(
      expect.arrayContaining([
        "definition.fields.0.id",
        "definition.fields.1.maps_to",
        "definition.fields.1.consent.text",
        "definition.fields.2.maps_to",
        "definition.fields",
        "settings.allowed_origins.0",
        "settings.list_ids",
      ]),
    );
  });

  it("follows roles: content editors build, viewers only read", async () => {
    const editor = await addMember(env, o.client, "content_editor");
    const viewer = await addMember(env, o.client, "viewer");
    const created = await editor.client.post("/forms", { name: "Editor form", brand_id: o.defaultBrandId });
    expectStatus(created, 201);
    const id = data(created).id;
    expectStatus(await editor.client.post(`/forms/${id}/publish`), 403);
    expectStatus(await viewer.client.get(`/forms/${id}`), 200);
    expectStatus(await viewer.client.patch(`/forms/${id}`, { name: "Viewer" }), 403);
    expect(data<any[]>(await viewer.client.get("/forms")).some((f) => f.id === id)).toBe(true);
  });

  it("archives and restores; an archived form takes no edits", async () => {
    const id = data(await o.client.post("/forms", { name: "Old", brand_id: o.defaultBrandId })).id;
    expect(data(await o.client.post(`/forms/${id}/archive`)).status).toBe("archived");
    expect(data<any[]>(await o.client.get("/forms")).some((f) => f.id === id)).toBe(false);
    expectStatus(await o.client.patch(`/forms/${id}`, { name: "New" }), 409);
    expect(data(await o.client.post(`/forms/${id}/restore`)).status).toBe("draft");
  });
});

describe("public form", () => {
  it("serves only published forms, without what saves where", async () => {
    const draft = data(await o.client.post("/forms", { name: "Draft only", brand_id: o.defaultBrandId }));
    expectStatus(await anon.get(`/public/forms/${draft.public_key}`), 404);
    expectStatus(await anon.get("/public/forms/not-a-key"), 404);

    const form = await publishedForm();
    const res = await anon.get(`/public/forms/${form.public_key}`);
    expectStatus(res, 200);
    const def = data(res);
    expect(def.brand).toBeTruthy();
    expect(def.fields.map((f: any) => f.id)).toEqual(["email", "first_name", "country", "news"]);
    expect(JSON.stringify(def)).not.toContain("maps_to");
    expect(def.fields[3]).toMatchObject({ type: "consent", consent_text: "Send me the monthly newsletter." });
    expect(data(await o.client.get(`/forms/${form.id}`)).view_count).toBe(1);

    expectStatus(await o.client.post(`/forms/${form.id}/unpublish`), 200);
    expectStatus(await anon.get(`/public/forms/${form.public_key}`), 404);
  });

  it("creates the contact, applies lists and tags, and records consent at once", async () => {
    const form = await publishedForm();
    const res = await submit(
      form.public_key,
      { email: "Lena@Forms.test", first_name: "Lena", country: "DE", news: true, campaign: "ignored" },
      { utm: { utm_source: "newsletter" }, page_url: "https://www.example.com/signup" },
    );
    expectStatus(res, 200);
    expect(data(res)).toMatchObject({ status: "accepted", message: "Thank you. You are signed up." });

    const c = await contactByEmail("lena@forms.test");
    expect(c).toMatchObject({ first_name: "Lena", country: "DE", job_title: "spring", source: "form" });
    const detail = data(await o.client.get(`/contacts/${c.id}`));
    expect(detail.tags.map((t: any) => t.id)).toContain(tagId);
    expect(detail.lists.map((l: any) => l.id)).toContain(listId);
    const consent = await consentOf(c.id);
    expect(consent.channels.email.status).toBe("opted_in");
    expect(consent.records[0]).toMatchObject({ source: "form", source_ref: form.id, actor_type: "contact" });
    expect(consent.records.find((r: any) => r.topic_id === topicId)?.evidence).toMatchObject({
      form_id: form.id,
      consent_text: "Send me the monthly newsletter.",
      page_url: "https://www.example.com/signup",
    });

    const subs = data<any[]>(await o.client.get(`/forms/${form.id}/submissions`));
    expect(subs).toHaveLength(1);
    expect(subs[0]).toMatchObject({
      status: "accepted",
      contact_id: c.id,
      utm: { utm_source: "newsletter" },
    });
    expect(subs[0].data).toMatchObject({ email: "Lena@Forms.test", news: true, campaign: "spring" });
    expect(data(await o.client.get(`/forms/${form.id}`)).submission_count).toBe(1);

    // Timeline (projected from the outbox)
    await env.services.tracking.projectTimeline();
    const timeline = data<any[]>(await o.client.get(`/contacts/${c.id}/timeline`));
    expect(timeline.some((e) => e.type === "form.submitted")).toBe(true);
  });

  it("only fills in what an existing contact lacks", async () => {
    const existing = data(
      await o.client.post("/contacts", { email: "max@forms.test", first_name: "Max", country: "IN" }),
    );
    const form = await publishedForm();
    expectStatus(
      await submit(form.public_key, { email: "max@forms.test", first_name: "Hacker", country: "DE" }),
      200,
    );
    const after = data(await o.client.get(`/contacts/${existing.id}`));
    expect(after).toMatchObject({ first_name: "Max", country: "IN", job_title: "spring", source: "manual" });
  });

  it("answers bad input with 422 and saves nothing", async () => {
    const form = await publishedForm();
    const res = await submit(form.public_key, { first_name: "No email", country: "FR" });
    expectStatus(res, 422);
    const fields = (res.json() as any).error.details.map((d: any) => d.field);
    expect(fields).toEqual(expect.arrayContaining(["email", "country"]));
    expectStatus(await submit(form.public_key, { email: "not-an-email" }), 422);
    expect(data<any[]>(await o.client.get(`/forms/${form.id}/submissions`))).toHaveLength(0);
  });

  it("stores spam quietly and creates no contact", async () => {
    const form = await publishedForm();
    const bot = await submit(form.public_key, { email: "bot@forms.test" }, { _hp: "http://spam" });
    expectStatus(bot, 200);
    expect(data(bot).status).toBe("accepted");
    expectStatus(await submit(form.public_key, { email: "fast@forms.test" }, { elapsed_ms: 200 }), 200);
    expect(await contactByEmail("bot@forms.test")).toBeUndefined();
    expect(await contactByEmail("fast@forms.test")).toBeUndefined();
    expect(data<any[]>(await o.client.get(`/forms/${form.id}/submissions`))).toHaveLength(0);
    const spam = data<any[]>(await o.client.get(`/forms/${form.id}/submissions?include_spam=true`));
    expect(spam.map((s) => s.spam_reason).sort()).toEqual(["honeypot", "too_fast"]);
  });

  it("ignores the session cookie of a signed-in visitor", async () => {
    const form = await publishedForm();
    // The owner's browser carries a session cookie; no CSRF header is needed and no member acts.
    const res = await o.client.req(
      "POST",
      `/public/forms/${form.public_key}/submit`,
      { values: { email: "visitor@forms.test" }, elapsed_ms: 5000 },
      { "x-csrf-token": "wrong" },
    );
    expectStatus(res, 200);
    expect((await contactByEmail("visitor@forms.test")).source).toBe("form");
  });

  it("allows embedding only from the form's sites", async () => {
    const form = await publishedForm({ allowed_origins: ["https://www.example.com"] });
    const pre = await env.app.inject({
      method: "OPTIONS",
      url: `/api/v1/public/forms/${form.public_key}/submit`,
      headers: { origin: "https://www.example.com", "access-control-request-method": "POST" },
    });
    expect(pre.statusCode).toBe(204);
    expect(pre.headers["access-control-allow-origin"]).toBe("https://www.example.com");

    const ok = await submit(
      form.public_key,
      { email: "embed@forms.test" },
      {},
      { origin: "https://www.example.com" },
    );
    expectStatus(ok, 200);
    expect(ok.headers["access-control-allow-origin"]).toBe("https://www.example.com");

    const evil = await submit(
      form.public_key,
      { email: "evil@forms.test" },
      {},
      { origin: "https://evil.test" },
    );
    expectStatus(evil, 403);
    expect(evil.headers["access-control-allow-origin"]).toBeUndefined();
    // The hosted page's own origin always works.
    expectStatus(await submit(form.public_key, { email: "hosted@forms.test" }, {}, { origin: WEB }), 200);
  });

  it("exports submissions as formula-safe CSV", async () => {
    const form = await publishedForm();
    await submit(form.public_key, { email: "csv@forms.test", first_name: '=HYPERLINK("x")' });
    const res = await o.client.get(`/forms/${form.id}/submissions/export`);
    expectStatus(res, 200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.body).toContain("csv@forms.test");
    expect(res.body).toContain("'=HYPERLINK");
  });
});

describe("double opt-in", () => {
  it("records consent only after the person confirms by email", async () => {
    const form = await publishedForm({ double_opt_in: "countries", double_opt_in_countries: ["DE"] });
    // India: no confirmation needed.
    expect(
      data(await submit(form.public_key, { email: "ravi@forms.test", country: "IN", news: true })).status,
    ).toBe("accepted");
    // Germany: confirmation first.
    const res = await submit(form.public_key, { email: "jonas@forms.test", country: "DE", news: true });
    expectStatus(res, 200);
    expect(data(res).status).toBe("confirmation_sent");
    const c = await contactByEmail("jonas@forms.test");
    expect((await consentOf(c.id)).channels.email.status).not.toBe("opted_in");
    expect(data(await o.client.get(`/contacts/${c.id}`)).lists.map((l: any) => l.id)).toContain(listId);
    const subs = data<any[]>(await o.client.get(`/forms/${form.id}/submissions`));
    expect(subs.find((s) => s.contact_id === c.id).status).toBe("pending_confirmation");

    const token = tokenFrom(await lastEmail(env, "jonas@forms.test", "double_opt_in"));
    expectStatus(await anon.post("/public/double-opt-in", { token: "x".repeat(43) }), 404);
    const confirmed = await anon.post("/public/double-opt-in", { token });
    expectStatus(confirmed, 200);
    expect(data(confirmed)).toMatchObject({ confirmed: true, already: false });
    expect(data(confirmed).preferences_url).toContain("/preferences?token=");

    const consent = await consentOf(c.id);
    expect(consent.channels.email.status).toBe("opted_in");
    expect(consent.records.find((r: any) => r.topic_id === topicId)).toMatchObject({
      source: "double_opt_in",
      evidence: expect.objectContaining({ form_id: form.id, confirmed_at: expect.any(String) }),
    });
    const ids = await env.owner.query(
      "SELECT verified_at FROM contact_identifiers WHERE contact_id = $1 AND type = 'email'",
      [c.id],
    );
    expect(ids.rows[0].verified_at).toBeTruthy();
    const after = data<any[]>(await o.client.get(`/forms/${form.id}/submissions`));
    expect(after.find((s) => s.contact_id === c.id)).toMatchObject({ status: "confirmed" });

    // Clicking again is harmless.
    expect(data(await anon.post("/public/double-opt-in", { token })).already).toBe(true);
  });

  it("expires confirmation links after seven days", async () => {
    const form = await publishedForm({ double_opt_in: "on" });
    await submit(form.public_key, { email: "late@forms.test", news: true });
    const token = tokenFrom(await lastEmail(env, "late@forms.test", "double_opt_in"));
    env.clock.advance(8 * 86_400_000);
    try {
      expectStatus(await anon.post("/public/double-opt-in", { token }), 404);
    } finally {
      env.clock.advance(-8 * 86_400_000);
    }
  });
});

describe("preference centre", () => {
  it("lets a contact change their subscriptions with a signed link", async () => {
    const c = data(await o.client.post("/contacts", { email: "pref@forms.test", first_name: "Pia" }));
    expectStatus(
      await o.client.post(`/contacts/${c.id}/consent`, {
        channel: "email",
        status: "opted_in",
        basis: "consent",
      }),
      200,
    );
    const link = await o.client.post(`/contacts/${c.id}/preference-link`, { brand_id: o.defaultBrandId });
    expectStatus(link, 201);
    const token = new URL(data(link).url).searchParams.get("token")!;

    const view = data(await anon.post("/public/preferences/view", { token }));
    expect(view).toMatchObject({ organization: "Forms Co", first_name: "Pia" });
    expect(view.email).not.toContain("pref@");
    expect(view.channels.email.status).toBe("opted_in");
    expect(view.topics.map((t: any) => t.id)).toContain(topicId);

    const updated = await anon.post("/public/preferences", { token, topics: { [topicId]: "opted_in" } });
    expectStatus(updated, 200);
    expect(data(updated).topics.find((t: any) => t.id === topicId).status).toBe("opted_in");
    const out = data(await anon.post("/public/preferences", { token, channels: { email: "opted_out" } }));
    expect(out.channels.email.status).toBe("opted_out");
    const consent = await consentOf(c.id);
    expect(consent.channels.email.status).toBe("opted_out");
    expect(consent.records[0]).toMatchObject({
      source: "preference_centre",
      actor_type: "contact",
      actor_id: c.id,
    });

    // Tampered or expired links do nothing.
    const [payload, sig] = token.split(".");
    const forged = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(payload!, "base64url").toString()), c: o.orgId }),
    ).toString("base64url");
    expectStatus(await anon.post("/public/preferences/view", { token: `${forged}.${sig}` }), 404);
    env.clock.advance(31 * 86_400_000);
    try {
      expectStatus(await anon.post("/public/preferences/view", { token }), 404);
    } finally {
      env.clock.advance(-31 * 86_400_000);
    }
  });

  it("needs compliance.manage to create links", async () => {
    const editor = await addMember(env, o.client, "campaign_manager");
    const c = data(await o.client.post("/contacts", { email: "pref2@forms.test" }));
    expectStatus(await editor.client.post(`/contacts/${c.id}/preference-link`, { brand_id: null }), 403);
  });
});

describe("isolation", () => {
  it("keeps forms and submissions inside the organization", async () => {
    const form = await publishedForm();
    const other = await ownerWithOrg(env, "Other Co");
    expectStatus(await other.client.get(`/forms/${form.id}`), 404);
    expectStatus(await other.client.get(`/forms/${form.id}/submissions`), 404);
    expect(data<any[]>(await other.client.get("/forms"))).toHaveLength(0);
    // Their form cannot use our lists.
    const bad = await other.client.post("/forms", {
      name: "Steal",
      brand_id: other.defaultBrandId,
      settings: { list_ids: [listId] },
    });
    expectStatus(bad, 422);
  });
});
