import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addMember, createTestEnv, data, expectStatus, ownerWithOrg, type TestEnv } from "./helpers.js";

/** Contacts, custom fields, tags, lists and saved views (audience module, Phase 2 slice 2a). */
let env: TestEnv;
let o: Awaited<ReturnType<typeof ownerWithOrg>>;

beforeAll(async () => {
  env = await createTestEnv();
  o = await ownerWithOrg(env, "Audience Co");
});
afterAll(() => env.close());

async function events(type: string) {
  const { rows } = await env.owner.query(
    "SELECT payload FROM outbox_events WHERE organization_id = $1 AND event_type = $2 ORDER BY occurred_at",
    [o.orgId, type],
  );
  return rows.map((r) => r.payload);
}

describe("contacts", () => {
  it("creates a contact with normalised identifiers, not marketable until it opts in", async () => {
    const res = await o.client.post("/contacts", {
      email: "  Priya.Sharma@Example.TEST ",
      phone: "+91 98765-43210",
      first_name: "Priya",
      last_name: "Sharma",
      country: "in",
      time_zone: "Asia/Kolkata",
      locale: "en-in",
    });
    expectStatus(res, 201);
    const c = data(res);
    expect(c).toMatchObject({
      email: "priya.sharma@example.test",
      phone: "+919876543210",
      name: "Priya Sharma",
      country: "IN",
      locale: "en-IN",
      lifecycle_stage: "subscriber",
      source: "manual",
      version: 1,
    });
    expect(c.marketing.email).toEqual({
      status: "not_set",
      basis: null,
      reachable: true,
      suppressed: false,
      marketable: false,
    });
    const created = (await events("contact.created")).find((e) => e.contact_id === c.id);
    expect(created).toMatchObject({
      source: "manual",
      email_present: true,
      phone_present: true,
      country: "IN",
    });
    // Events and the audit log carry ids and facts, never the address itself.
    expect(JSON.stringify(created)).not.toContain("priya");
  });

  it("refuses duplicates by any identifier, bad phone numbers and contacts without identifiers", async () => {
    await o.client.post("/contacts", { email: "dup@example.test" });
    const dup = await o.client.post("/contacts", { email: "DUP@example.test" });
    expectStatus(dup, 409);
    expect(dup.json().error.details[0]).toMatchObject({ field: "email", code: "duplicate" });
    const local = await o.client.post("/contacts", { phone: "98765 43210" });
    expectStatus(local, 422);
    expect(local.json().error.details[0].field).toBe("phone");
    expectStatus(await o.client.post("/contacts", { first_name: "Nobody" }), 422);
    expectStatus(await o.client.post("/contacts", { email: "not-an-email" }), 422);
    expectStatus(await o.client.post("/contacts", { email: "x@example.test", country: "XX" }), 422);
    expectStatus(await o.client.post("/contacts", { email: "y@example.test", time_zone: "Mars/Base" }), 422);
  });

  it("upserts by identifier and changes only the given fields", async () => {
    const first = await o.client.post("/contacts/upsert", { email: "up@example.test", first_name: "Ana" });
    expectStatus(first, 201);
    expect(first.json().meta.created).toBe(true);
    const second = await o.client.post("/contacts/upsert", {
      email: "UP@example.test",
      company_name: "Acme",
    });
    expectStatus(second, 200);
    expect(second.json().meta.created).toBe(false);
    expect(data(second)).toMatchObject({
      id: data(first).id,
      first_name: "Ana",
      company_name: "Acme",
      version: 2,
    });
  });

  it("uses optimistic locking and reports lifecycle changes", async () => {
    const c = data(await o.client.post("/contacts", { email: "lock@example.test" }));
    const ok = await o.client.patch(`/contacts/${c.id}`, { version: 1, lifecycle_stage: "lead" });
    expectStatus(ok, 200);
    expect(data(ok).version).toBe(2);
    expectStatus(await o.client.patch(`/contacts/${c.id}`, { version: 1, first_name: "Late" }), 409);
    expect((await events("contact.lifecycle_stage_changed")).find((e) => e.contact_id === c.id)).toEqual({
      contact_id: c.id,
      from: "subscriber",
      to: "lead",
    });
    expect((await events("contact.updated")).find((e) => e.contact_id === c.id).changed_fields).toEqual([
      "lifecycle_stage",
    ]);
    // A contact must keep at least one identifier.
    expectStatus(await o.client.patch(`/contacts/${c.id}`, { email: null }), 422);
  });

  it("searches by name, email, company and phone, and filters by tag and list", async () => {
    const a = data(
      await o.client.post("/contacts", {
        email: "zara@search.test",
        first_name: "Zara",
        company_name: "Nimbus",
      }),
    );
    const b = data(await o.client.post("/contacts", { phone: "+4915112345678", first_name: "Bruno" }));
    const ids = async (qs: string) => data<any[]>(await o.client.get(`/contacts?${qs}`)).map((c) => c.id);
    expect(await ids("q=zara")).toEqual([a.id]);
    expect(await ids("q=search.test")).toEqual([a.id]);
    expect(await ids("q=%40search.test")).toEqual([a.id]); // part of an address: a pattern search
    // A whole address matches exactly, in any letter case, and is not a substring search.
    expect(await ids(`q=${encodeURIComponent(" ZARA@Search.test ")}`)).toEqual([a.id]);
    expect(await ids("q=ara%40search.test")).toEqual([]);
    expect(await ids("q=nimbus")).toEqual([a.id]);
    expect(await ids("q=%2B49%20151")).toEqual([b.id]);
    expect(await ids("q=%25")).toEqual([]); // LIKE wildcards are literal
    const tagged = data(await o.client.post(`/contacts/${b.id}/tags`, { add_names: ["VIP"] }));
    const tagId = tagged.tags[0].id;
    expect(await ids(`tag_id=${tagId}`)).toEqual([b.id]);
    const list = data(await o.client.post("/lists", { name: "Search list", brand_id: null }));
    expectStatus(await o.client.post(`/lists/${list.id}/members`, { add: [a.id] }), 200);
    expect(await ids(`list_id=${list.id}`)).toEqual([a.id]);
    const page = await o.client.get("/contacts?limit=2");
    expect(page.json().meta.total).toBeGreaterThan(2);
    expect(page.json().meta.next_cursor).toBeTruthy();
    const next = await o.client.get(`/contacts?limit=2&cursor=${page.json().meta.next_cursor}`);
    expect(data<any[]>(next)[0].id).not.toBe(data<any[]>(page)[1].id);
  });

  it("erases a contact but keeps the identifier free for a new one", async () => {
    const c = data(await o.client.post("/contacts", { email: "gone@example.test" }));
    expectStatus(await o.client.delete(`/contacts/${c.id}`), 204);
    expectStatus(await o.client.get(`/contacts/${c.id}`), 404);
    expectStatus(await o.client.delete(`/contacts/${c.id}`), 404);
    expect((await events("contact.deleted")).find((e) => e.contact_id === c.id)).toEqual({
      contact_id: c.id,
      reason: "user_request",
    });
    expectStatus(await o.client.post("/contacts", { email: "gone@example.test" }), 201);
  });

  it("applies the same tag and list changes to many contacts", async () => {
    const c1 = data(await o.client.post("/contacts", { email: "bulk1@example.test" }));
    const c2 = data(await o.client.post("/contacts", { email: "bulk2@example.test" }));
    const tag = data(await o.client.post("/tags", { name: "Bulk", color: "#5f3dc4" }));
    const list = data(await o.client.post("/lists", { name: "Bulk list", brand_id: o.defaultBrandId }));
    const res = data(
      await o.client.post("/contacts/bulk", {
        contact_ids: [c1.id, c2.id],
        add_tag_ids: [tag.id],
        add_list_ids: [list.id],
      }),
    );
    expect(res).toMatchObject({ contacts: 2, tags_added: 2, list_memberships_added: 2 });
    // Repeating is harmless.
    expect(
      data(await o.client.post("/contacts/bulk", { contact_ids: [c1.id], add_tag_ids: [tag.id] })).tags_added,
    ).toBe(0);
    expect((await events("list.member_added")).filter((e) => e.list_id === list.id)).toHaveLength(2);
    expectStatus(
      await o.client.post("/contacts/bulk", {
        contact_ids: [c1.id, "00000000-0000-7000-8000-000000000000"],
        add_tag_ids: [tag.id],
      }),
      404,
    );
  });
});

describe("custom fields", () => {
  it("validates values by type and refuses unknown, archived and reserved fields", async () => {
    expectStatus(
      await o.client.post("/custom-fields", { key: "employees", label: "Employees", data_type: "number" }),
      201,
    );
    const tier = data(
      await o.client.post("/custom-fields", {
        key: "tier",
        label: "Tier",
        data_type: "single_select",
        options: [
          { value: "gold", label: "Gold" },
          { value: "silver", label: "Silver" },
        ],
      }),
    );
    await o.client.post("/custom-fields", { key: "renewal", label: "Renewal", data_type: "date" });
    expectStatus(await o.client.post("/custom-fields", { key: "email", label: "E", data_type: "text" }), 422);
    expectStatus(await o.client.post("/custom-fields", { key: "tier", label: "T", data_type: "text" }), 409);
    expectStatus(
      await o.client.post("/custom-fields", { key: "x", label: "X", data_type: "single_select" }),
      422,
    );

    const c = data(
      await o.client.post("/contacts", {
        email: "fields@example.test",
        attributes: { employees: "250", tier: "gold", renewal: "2027-02-28" },
      }),
    );
    expect(c.attributes).toEqual({ employees: 250, tier: "gold", renewal: "2027-02-28" });
    const bad = await o.client.patch(`/contacts/${c.id}`, {
      attributes: { employees: "many", tier: "bronze", renewal: "2027-02-30", nope: 1 },
    });
    expectStatus(bad, 422);
    expect(
      bad
        .json()
        .error.details.map((d: any) => d.field)
        .sort(),
    ).toEqual(["attributes.employees", "attributes.nope", "attributes.renewal", "attributes.tier"]);
    const cleared = data(await o.client.patch(`/contacts/${c.id}`, { attributes: { renewal: null } }));
    expect(cleared.attributes).toEqual({ employees: 250, tier: "gold" });

    // An option still in use cannot be removed; unused ones can.
    expectStatus(
      await o.client.patch(`/custom-fields/${tier.id}`, { options: [{ value: "silver", label: "Silver" }] }),
      409,
    );
    expectStatus(
      await o.client.patch(`/custom-fields/${tier.id}`, { options: [{ value: "gold", label: "Gold ★" }] }),
      200,
    );
    expectStatus(await o.client.post(`/custom-fields/${tier.id}/archive`), 200);
    expectStatus(await o.client.patch(`/contacts/${c.id}`, { attributes: { tier: "gold" } }), 422);
    expect(data<any[]>(await o.client.get("/custom-fields")).map((f) => f.key)).not.toContain("tier");
  });
});

describe("tags and lists", () => {
  it("creates tags by name once, counts contacts and removes deleted tags everywhere", async () => {
    const c = data(await o.client.post("/contacts", { email: "tags@example.test" }));
    const tagged = data(
      await o.client.post(`/contacts/${c.id}/tags`, { add_names: ["Webinar 2027", "webinar 2027"] }),
    );
    expect(tagged.tags.map((t: any) => t.name)).toEqual(["Webinar 2027"]);
    const tag = data<any[]>(await o.client.get("/tags")).find((t) => t.name === "Webinar 2027");
    expect(tag.contact_count).toBe(1);
    expectStatus(await o.client.post("/tags", { name: "WEBINAR 2027" }), 409);
    expectStatus(await o.client.delete(`/tags/${tag.id}`), 204);
    expect(data(await o.client.get(`/contacts/${c.id}`)).tags).toEqual([]);
  });

  it("archived lists keep members but take no new ones", async () => {
    const list = data(await o.client.post("/lists", { name: "Newsletter 2027", brand_id: null }));
    const c1 = data(await o.client.post("/contacts", { email: "l1@example.test" }));
    const c2 = data(await o.client.post("/contacts", { email: "l2@example.test" }));
    expect(data(await o.client.post(`/lists/${list.id}/members`, { add: [c1.id, c2.id] }))).toEqual({
      added: 2,
      removed: 0,
    });
    expect(data(await o.client.get(`/lists/${list.id}`)).member_count).toBe(2);
    expect(
      data<any[]>(await o.client.get(`/lists/${list.id}/members`))
        .map((m) => m.email)
        .sort(),
    ).toEqual(["l1@example.test", "l2@example.test"]);
    expectStatus(await o.client.post("/lists", { name: "newsletter 2027", brand_id: null }), 409);
    expectStatus(await o.client.post(`/lists/${list.id}/archive`), 200);
    const c3 = data(await o.client.post("/contacts", { email: "l3@example.test" }));
    expectStatus(await o.client.post(`/lists/${list.id}/members`, { add: [c3.id] }), 422);
    expect(data(await o.client.post(`/lists/${list.id}/members`, { remove: [c1.id] }))).toEqual({
      added: 0,
      removed: 1,
    });
    expect(data(await o.client.get(`/contacts/${c2.id}`)).lists.map((l: any) => l.id)).toEqual([list.id]);
    expect(data<any[]>(await o.client.get("/lists")).map((l) => l.id)).not.toContain(list.id);
    expect(data<any[]>(await o.client.get("/lists?include_archived=true")).map((l) => l.id)).toContain(
      list.id,
    );
  });
});

describe("saved views", () => {
  it("are private unless shared, and only their owner changes them", async () => {
    const colleague = await addMember(env, o.client, "marketing_manager");
    const mine = data(
      await o.client.post("/contact-views", { name: "Leads", filters: { lifecycle_stage: "lead" } }),
    );
    const shared = data(
      await o.client.post("/contact-views", { name: "Team view", filters: { q: "acme" }, shared: true }),
    );
    const seen = data<any[]>(await colleague.client.get("/contact-views"));
    expect(seen.map((v) => v.id)).toEqual([shared.id]);
    expect(seen[0].mine).toBe(false);
    expectStatus(await colleague.client.patch(`/contact-views/${shared.id}`, { name: "Mine now" }), 404);
    expectStatus(await colleague.client.delete(`/contact-views/${mine.id}`), 404);
    expectStatus(await o.client.post("/contact-views", { name: "Bad", filters: { color: "red" } }), 422);
    expectStatus(await o.client.delete(`/contact-views/${mine.id}`), 204);
  });
});

describe("permissions", () => {
  it("follow the role: viewers read, campaign managers edit but not fields or opt-ins", async () => {
    const viewer = await addMember(env, o.client, "viewer");
    const cm = await addMember(env, o.client, "campaign_manager");
    expectStatus(await viewer.client.get("/contacts"), 200);
    expectStatus(await viewer.client.post("/contacts", { email: "v@example.test" }), 403);
    const c = data(await cm.client.post("/contacts", { email: "cm@example.test" }));
    expectStatus(await cm.client.delete(`/contacts/${c.id}`), 403);
    expectStatus(
      await cm.client.post("/custom-fields", { key: "cm_field", label: "F", data_type: "text" }),
      403,
    );
    expectStatus(
      await cm.client.post(`/contacts/${c.id}/consent`, {
        channel: "email",
        status: "opted_in",
        basis: "consent",
      }),
      403,
    );
    expectStatus(
      await cm.client.post(`/contacts/${c.id}/consent`, { channel: "email", status: "opted_out" }),
      200,
    );
  });
});
