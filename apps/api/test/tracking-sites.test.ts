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

/** Website tracking: sites, the snippet's collect endpoint, consent and linking visitors (Phase 5b). */
let env: TestEnv;
let o: Awaited<ReturnType<typeof ownerWithOrg>>;
let anon: Client;

const SITE = "https://www.shop.example";
const VISITOR = "visitor_abcdefghijklmnop";
const collect = (key: string, body: object, headers: Record<string, string> = { origin: SITE }) =>
  anon.req("POST", `/public/collect/${key}`, body, headers);
const view = (path = "/pricing?email=x@y.test&utm_source=ads") => ({
  type: "page_view",
  url: `${SITE}${path}`,
  title: "Pricing",
  referrer: "https://www.search.example/results?q=spices",
});

async function newSite(extra: object = {}) {
  const res = await o.client.post("/tracking-sites", {
    name: `Site ${Math.random().toString(36).slice(2, 8)}`,
    allowed_origins: [`${SITE}/`],
    ...extra,
  });
  expectStatus(res, 201);
  return data(res);
}

beforeAll(async () => {
  env = await createTestEnv();
  o = await ownerWithOrg(env, "Tracking Co");
  anon = new Client(env.app);
});
afterAll(() => env.close());

describe("website tracking", () => {
  it("creates sites with a public key and normalized addresses", async () => {
    const site = await newSite();
    expect(site.public_key).toMatch(/^vms_/);
    expect(site.allowed_origins).toEqual([SITE]);
    expect(site.consent_mode).toBe("opt_in");
    const bad = await o.client.post("/tracking-sites", { name: "Bad", allowed_origins: ["ftp://x"] });
    expectStatus(bad, 422);
    expect(bad.json().error.details[0].field).toBe("allowed_origins.0");
    const dup = await o.client.post("/tracking-sites", { name: site.name, allowed_origins: [SITE] });
    expectStatus(dup, 409);
  });

  it("is managed only with the Developers permission", async () => {
    const manager = await addMember(env, o.client, "campaign_manager");
    expectStatus(await manager.client.get("/tracking-sites"), 403);
  });

  it("opt-in sites accept events only with consent, from their own addresses", async () => {
    const site = await newSite();
    const body = { anonymous_id: VISITOR, events: [view()] };
    expectStatus(await collect(site.public_key, body), 403);
    expectStatus(
      await collect(site.public_key, { ...body, consent: "granted" }, { origin: "https://evil.example" }),
      403,
    );
    expectStatus(await collect(site.public_key, { ...body, consent: "granted" }, {}), 403);

    const pre = await anon.req("OPTIONS", `/public/collect/${site.public_key}`, undefined, {
      origin: SITE,
      "access-control-request-method": "POST",
    });
    expectStatus(pre, 204);
    expect(pre.headers["access-control-allow-origin"]).toBe(SITE);

    const ok = await collect(site.public_key, { ...body, consent: "granted" });
    expectStatus(ok, 204);
    expect(ok.headers["access-control-allow-origin"]).toBe(SITE);
    const after = data(await o.client.get(`/tracking-sites/${site.id}`));
    expect(Number(after.event_count)).toBe(1);
    const names = data<any[]>(await o.client.get("/event-definitions"));
    expect(names.find((n) => n.name === "web.page_viewed")?.source).toBe("browser");
  });

  it("does not record when the browser sends Global Privacy Control", async () => {
    const site = await newSite({ consent_mode: "opt_out" });
    const res = await collect(
      site.public_key,
      { anonymous_id: VISITOR, events: [view()] },
      { origin: SITE, "sec-gpc": "1" },
    );
    expectStatus(res, 204);
    expect(Number(data(await o.client.get(`/tracking-sites/${site.id}`)).event_count)).toBe(0);
  });

  it("checks events and refuses paused sites", async () => {
    const site = await newSite({ consent_mode: "opt_out" });
    const bad = await collect(site.public_key, {
      anonymous_id: VISITOR,
      events: [
        { type: "page_view", url: "https://other.example/x" },
        { type: "event", name: "web.fake" },
      ],
    });
    expectStatus(bad, 422);
    const fields = bad.json().error.details.map((d: any) => d.field);
    expect(fields).toEqual(expect.arrayContaining(["events.0.url", "events.1.name"]));
    expectStatus(await collect(site.public_key, { anonymous_id: "short", events: [view()] }), 422);

    expectStatus(await o.client.patch(`/tracking-sites/${site.id}`, { status: "disabled" }), 200);
    expectStatus(await collect(site.public_key, { anonymous_id: VISITOR, events: [view()] }), 403);
    expectStatus(await o.client.delete(`/tracking-sites/${site.id}`), 204);
    expectStatus(await o.client.get(`/tracking-sites/${site.id}`), 404);
  });

  it("joins a visitor's page views to the contact when they fill in a form", async () => {
    const site = await newSite({ consent_mode: "opt_out" });
    const visitor = "visitor_link_0123456789";
    expectStatus(
      await collect(site.public_key, {
        anonymous_id: visitor,
        events: [view(), { type: "event", name: "trial_started", properties: { plan: "pro" } }],
      }),
      204,
    );
    const form = data(
      await o.client.post("/forms", {
        name: "Site form",
        brand_id: o.defaultBrandId,
        definition: {
          title: "Talk to us",
          submit_label: "Send",
          fields: [{ id: "email", type: "email", label: "Email", required: true, maps_to: "email" }],
        },
        settings: { allowed_origins: [SITE] },
      }),
    );
    expectStatus(await o.client.post(`/forms/${form.id}/publish`), 200);
    expectStatus(
      await anon.req(
        "POST",
        `/public/forms/${form.public_key}/submit`,
        { values: { email: "visitor@tracking.test" }, elapsed_ms: 5000, anonymous_id: visitor },
        { origin: SITE },
      ),
      200,
    );
    const contact = data<any[]>(await o.client.get(`/contacts?q=visitor%40tracking.test`))[0];
    const timeline = data<any[]>(await o.client.get(`/contacts/${contact.id}/timeline?source=browser`));
    const page = timeline.find((e) => e.type === "web.page_viewed");
    // The path, title, referring site and UTM tags only: never the query string.
    expect(page.properties).toEqual({
      path: "/pricing",
      title: "Pricing",
      referrer: "www.search.example",
      utm_source: "ads",
    });
    expect(timeline.find((e) => e.type === "trial_started")?.properties).toEqual({ plan: "pro" });
  });
});
