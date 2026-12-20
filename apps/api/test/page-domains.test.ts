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

/** Custom domains for landing pages (Phase 5c): add, verify by TXT record, serve pages on the host. */
let env: TestEnv;
let o: Awaited<ReturnType<typeof ownerWithOrg>>;
let other: Awaited<ReturnType<typeof ownerWithOrg>>;
let anon: Client;
const records = new Map<string, string[]>();

const dns = {
  txt: async (name: string) => {
    const r = records.get(name);
    if (!r) throw new Error("ENOTFOUND");
    return r;
  },
  mx: async () => [],
};

async function addDomain(client: Client, hostname: string) {
  const res = await client.post("/page-domains", { hostname });
  expectStatus(res, 201);
  return data(res);
}
const txtOf = (d: any) => d.records.find((r: any) => r.type === "TXT");

async function publishedPage(name: string) {
  const page = data(await o.client.post("/landing-pages", { name, brand_id: o.defaultBrandId }));
  const doc = data(await o.client.get(`/landing-pages/${page.id}`)).document;
  // The starter page has a form block without a form: drop it so the page can be published.
  doc.sections = doc.sections.map((s: any) => ({
    ...s,
    columns: s.columns.map((c: any) => ({ ...c, blocks: c.blocks.filter((b: any) => b.type !== "form") })),
  }));
  expectStatus(await o.client.patch(`/landing-pages/${page.id}`, { document: doc, title: name }), 200);
  expectStatus(await o.client.post(`/landing-pages/${page.id}/publish`), 200);
  return page;
}

beforeAll(async () => {
  env = await createTestEnv({}, { dns });
  o = await ownerWithOrg(env, "Domains Co");
  other = await ownerWithOrg(env, "Other Co");
  anon = new Client(env.app);
});
afterAll(() => env.close());

describe("page domains", () => {
  it("adds a host with the records to publish, and refuses bad or reserved hosts", async () => {
    const d = await addDomain(o.client, "HTTPS://Offers.Example.com/");
    expect(d).toMatchObject({ hostname: "offers.example.com", status: "pending" });
    expect(txtOf(d).name).toBe("_veyra-pages.offers.example.com");
    expect(txtOf(d).value).toMatch(/^veyra-pages-verification=/);
    expect(d.records.find((r: any) => r.type === "CNAME").value).toBe("localhost");
    expect(d).not.toHaveProperty("verification_token");

    for (const hostname of ["example.com", "not a host", "sub.app.localhost"]) {
      const res = await o.client.post("/page-domains", { hostname });
      expect([422]).toContain(res.statusCode);
    }
    expectStatus(await o.client.post("/page-domains", { hostname: "offers.example.com" }), 409);
  });

  it("verifies only with the right TXT record, and one organization per host", async () => {
    const d = await addDomain(o.client, "go.brand.example");
    let res = data(await o.client.post(`/page-domains/${d.id}/verify`));
    expect(res.status).toBe("pending");
    expect(res.last_error).toMatch(/No TXT record found/);

    records.set(txtOf(d).name, ["veyra-pages-verification=wrong"]);
    res = data(await o.client.post(`/page-domains/${d.id}/verify`));
    expect(res.last_error).toMatch(/different value/);

    records.set(txtOf(d).name, [txtOf(d).value]);
    res = data(await o.client.post(`/page-domains/${d.id}/verify`));
    expect(res).toMatchObject({ status: "verified", last_error: null });

    // Another organization can add the host but never verify it while it is taken.
    const theirs = await addDomain(other.client, "go.brand.example");
    records.set(txtOf(theirs).name, [txtOf(theirs).value]);
    expectStatus(await other.client.post(`/page-domains/${theirs.id}/verify`), 409);
  });

  it("serves a page on its verified domain only, and falls back when the domain is removed", async () => {
    const d = await addDomain(o.client, "pages.shop.example");
    const page = await publishedPage("Spring offer");
    const pending = await o.client.patch(`/landing-pages/${page.id}`, { domain_id: d.id });
    expectStatus(pending, 422);
    expect(pending.json().error.details[0].field).toBe("domain_id");

    records.set(txtOf(d).name, [txtOf(d).value]);
    expectStatus(await o.client.post(`/page-domains/${d.id}/verify`), 200);
    const updated = data(await o.client.patch(`/landing-pages/${page.id}`, { domain_id: d.id }));
    expect(updated.public_url).toBe(`http://pages.shop.example/${page.slug}`);

    const live = await anon.get(`/public/hosts/pages.shop.example/pages/${page.slug}`);
    expectStatus(live, 200);
    expect(data(live)).toMatchObject({
      id: page.id,
      org: o.orgSlug,
      url: `http://pages.shop.example/${page.slug}`,
    });
    expectStatus(await anon.get(`/public/hosts/PAGES.shop.example:443/pages/${page.slug}`), 200);
    expectStatus(await anon.get(`/public/hosts/go.brand.example/pages/${page.slug}`), 404);
    expectStatus(await anon.get(`/public/hosts/pages.shop.example/pages/nope`), 404);

    // Forms on the organization's own page domain may be used there without listing the site.
    const form = data(
      await o.client.post("/forms", {
        name: "Offer form",
        brand_id: o.defaultBrandId,
        definition: {
          submit_label: "Send",
          fields: [{ id: "email", type: "email", label: "Email", required: true, maps_to: "email" }],
        },
      }),
    );
    expectStatus(await o.client.post(`/forms/${form.id}/publish`), 200);
    const submit = (origin: string) =>
      anon.req(
        "POST",
        `/public/forms/${form.public_key}/submit`,
        { values: { email: "lead@shop.example" }, elapsed_ms: 5000 },
        { origin },
      );
    expectStatus(await submit("https://pages.shop.example"), 200);
    expectStatus(await submit("https://elsewhere.example"), 403);

    expectStatus(await o.client.delete(`/page-domains/${d.id}`), 204);
    expectStatus(await submit("https://pages.shop.example"), 403);
    expectStatus(await anon.get(`/public/hosts/pages.shop.example/pages/${page.slug}`), 404);
    expect(data(await o.client.get(`/landing-pages/${page.id}`))).toMatchObject({ domain_id: null });
  });

  it("is managed by people who manage channels", async () => {
    const editor = await addMember(env, o.client, "content_editor");
    expectStatus(await editor.client.get("/page-domains"), 200);
    expectStatus(await editor.client.post("/page-domains", { hostname: "x.editor.example" }), 403);
  });
});
