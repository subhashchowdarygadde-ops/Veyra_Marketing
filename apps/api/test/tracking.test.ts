import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  Client,
  addMember,
  createTestEnv,
  data,
  expectStatus,
  ownerWithOrg,
  type TestEnv,
} from "./helpers.js";

/** Tracking API, anonymous visitors and the contact timeline (tracking module, Phase 2 slice 2d). */
let env: TestEnv;
let o: Awaited<ReturnType<typeof ownerWithOrg>>;
let key: Client;
let anna: string;

beforeAll(async () => {
  env = await createTestEnv();
  o = await ownerWithOrg(env, "Track Co");
  const created = data(
    await o.client.post("/api-keys", {
      name: "Website",
      permissions: ["events.track", "contacts.write", "contacts.read"],
    }),
  );
  key = new Client(env.app);
  key.bearer = created.secret;
  anna = data(await o.client.post("/contacts", { email: "anna@track.test", first_name: "Anna" })).id;
});
afterAll(() => env.close());

const timeline = async (id: string, query = "") =>
  data<any[]>(await o.client.get(`/contacts/${id}/timeline${query}`));

describe("track", () => {
  it("records events for a contact found by identifier, and updates last activity", async () => {
    const at = new Date(env.clock.now().getTime() - 60_000).toISOString();
    const res = await key.post("/track", {
      event: "order_completed",
      contact: { email: "ANNA@track.test" },
      properties: { order_id: "A-1", total: 49.5, currency: "EUR" },
      occurred_at: at,
      event_id: "order-A-1",
    });
    expectStatus(res, 202);
    expect(data(res)).toEqual({ accepted: 1, recorded: 1, duplicates: 0 });
    // The same event_id and time again counts once.
    const again = await key.post("/track", {
      event: "order_completed",
      contact: { contact_id: anna },
      occurred_at: at,
      event_id: "order-A-1",
    });
    expect(data(again)).toEqual({ accepted: 1, recorded: 0, duplicates: 1 });

    const items = await timeline(anna);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      type: "order_completed",
      source: "api",
      properties: { order_id: "A-1", total: 49.5 },
    });
    expect(new Date(data(await o.client.get(`/contacts/${anna}`)).last_activity_at).toISOString()).toBe(at);
    const names = data<any[]>(await o.client.get("/event-definitions"));
    expect(names.find((n) => n.name === "order_completed")).toMatchObject({ source: "api", event_count: 2 });
  });

  it("validates every event of a batch and records none if one is wrong", async () => {
    const res = await key.post("/track", {
      events: [
        { event: "page_viewed", contact: { contact_id: anna } },
        { event: "contact.created", contact: { contact_id: anna } },
        { event: "Bad Name", anonymous_id: "v1" },
        { event: "page_viewed", contact: { email: "nobody@track.test" } },
        { event: "page_viewed" },
        { event: "page_viewed", anonymous_id: "v1", occurred_at: "2020-01-01T00:00:00Z" },
        {
          event: "page_viewed",
          anonymous_id: "v1",
          properties: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`p${i}`, i])),
        },
      ],
    });
    expectStatus(res, 422);
    expect(res.json().error.details.map((d: any) => `${d.field}:${d.code}`)).toEqual([
      "events.1.event:reserved",
      "events.2.event:invalid",
      "events.3.contact:not_found",
      "events.4.contact:required",
      "events.5.occurred_at:too_old",
      "events.6.properties:too_many",
    ]);
    expect(await timeline(anna, "?types=page_viewed")).toHaveLength(0);
  });

  it("never reaches another organization's contacts", async () => {
    const other = await ownerWithOrg(env, "Other Co");
    const foreign = data(await other.client.post("/contacts", { email: "anna@track.test" })).id;
    const res = await key.post("/track", { event: "x_happened", contact: { contact_id: foreign } });
    expectStatus(res, 422);
    expect(res.json().error.details[0]).toMatchObject({
      field: "events.0.contact.contact_id",
      code: "not_found",
    });
    // The same email in another organization is a different contact.
    await key.post("/track", { event: "x_happened", contact: { email: "anna@track.test" } });
    const { rows } = await env.owner.query(
      "SELECT count(*)::int AS n FROM contact_events WHERE contact_id = $1",
      [foreign],
    );
    expect(rows[0].n).toBe(0);
    expectStatus(await o.client.get(`/contacts/${foreign}/timeline`), 404);
  });

  it("needs the events.track permission", async () => {
    const other = data(
      await o.client.post("/api-keys", { name: "Read only", permissions: ["contacts.read"] }),
    );
    const c = new Client(env.app);
    c.bearer = other.secret;
    expectStatus(await c.post("/track", { event: "x_happened", contact: { contact_id: anna } }), 403);
    const viewer = await addMember(env, o.client, "viewer");
    expectStatus(await viewer.client.get(`/contacts/${anna}/timeline`), 200);
    expectStatus(await viewer.client.post("/identify", { contact: { email: "v@track.test" } }), 403);
  });
});

describe("identify", () => {
  it("links an anonymous visitor to a contact and attributes their earlier events", async () => {
    const t0 = env.clock.now().getTime();
    expectStatus(
      await key.post("/track", {
        events: [
          {
            event: "page_viewed",
            anonymous_id: "visitor-1",
            properties: { path: "/pricing" },
            occurred_at: new Date(t0 - 3000).toISOString(),
          },
          {
            event: "page_viewed",
            anonymous_id: "visitor-1",
            properties: { path: "/signup" },
            occurred_at: new Date(t0 - 2000).toISOString(),
          },
        ],
      }),
      202,
    );
    const res = await key.post("/identify", {
      anonymous_id: "visitor-1",
      contact: { email: "ben@track.test" },
      traits: { first_name: "Ben", country: "IN" },
    });
    expectStatus(res, 200);
    const ident = data(res);
    expect(ident).toMatchObject({ created: true, events_linked: 2 });
    const ben = data(await o.client.get(`/contacts/${ident.contact_id}`));
    expect(ben).toMatchObject({ first_name: "Ben", country: "IN", source: "api" });

    // Later events of the same visitor go straight to the contact.
    await key.post("/track", { event: "trial_started", anonymous_id: "visitor-1" });
    const items = await timeline(ident.contact_id);
    expect(items.map((i) => i.type)).toEqual(["trial_started", "page_viewed", "page_viewed"]);
    expect(items[1].properties.path).toBe("/signup");
    // Filter by type, and page.
    expect(await timeline(ident.contact_id, "?types=trial_started")).toHaveLength(1);
    expect(await timeline(ident.contact_id, "?source=outbox")).toHaveLength(0);
    const page = await o.client.get(`/contacts/${ident.contact_id}/timeline?limit=2`);
    const next = page.json().meta.next_cursor;
    expect(next).toBeTruthy();
    expect(
      data<any[]>(await o.client.get(`/contacts/${ident.contact_id}/timeline?limit=2&cursor=${next}`)),
    ).toHaveLength(1);

    // Identifying the same person again updates them.
    expect(
      data(await key.post("/identify", { contact: { email: "ben@track.test" }, traits: { city: "Kochi" } })),
    ).toMatchObject({
      contact_id: ident.contact_id,
      created: false,
    });
  });
});

describe("timeline projection", () => {
  it("adds other modules' events about the contact, once", async () => {
    const c = data(await o.client.post("/contacts", { email: "cara@track.test" })).id;
    const list = data(await o.client.post("/lists", { name: "VIP", brand_id: null })).id;
    await o.client.post(`/contacts/${c}/lists`, { add: [list] });
    await o.client.post(`/contacts/${c}/consent`, { channel: "email", status: "opted_in", basis: "consent" });
    expect(await env.services.tracking.projectTimeline()).toBeGreaterThanOrEqual(3);
    expect(await env.services.tracking.projectTimeline()).toBe(0);
    const types = (await timeline(c)).map((i) => i.type);
    expect(types).toEqual(
      expect.arrayContaining(["contact.created", "list.member_added", "contact.consent_changed"]),
    );
    const created = (await timeline(c, "?types=contact.created"))[0];
    expect(created).toMatchObject({
      source: "outbox",
      source_module: "contact",
      properties: { source: "manual", actor_type: "user" },
    });
  });

  it("moves activity to the surviving contact on merge and erases it with the contact", async () => {
    const a = data(await o.client.post("/contacts", { email: "dup1@track.test" })).id;
    const b = data(await o.client.post("/contacts", { email: "dup2@track.test" })).id;
    await key.post("/track", { event: "webinar_attended", contact: { contact_id: b } });
    expectStatus(await o.client.post(`/contacts/${a}/merge`, { contact_ids: [b] }), 200);
    expect((await timeline(a)).map((i) => i.type)).toContain("webinar_attended");

    const exp = data(await o.client.post(`/contacts/${a}/data-export`));
    await env.services.exports.run(o.orgId, exp.id);
    const json = JSON.parse((await o.client.get(`/exports/${exp.id}/download`)).body);
    expect(json.activity.map((e: any) => e.type)).toContain("webinar_attended");

    expectStatus(await o.client.delete(`/contacts/${a}`), 204);
    const { rows } = await env.owner.query(
      "SELECT count(*)::int AS n FROM contact_events WHERE contact_id = $1",
      [a],
    );
    expect(rows[0].n).toBe(0);
  });

  it("keeps event partitions ahead of time", async () => {
    const r = await env.services.tracking.maintain();
    expect(r.dropped).toBe(0);
    const { rows } = await env.owner.query(
      "SELECT count(*)::int AS n FROM pg_inherits WHERE inhparent = 'contact_events'::regclass",
    );
    expect(rows[0].n).toBeGreaterThanOrEqual(5);
  });
});
