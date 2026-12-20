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

/** Landing pages (Phase 5 slice 5a, LP-01). */
let env: TestEnv;
let o: Awaited<ReturnType<typeof ownerWithOrg>>;
let anon: Client;
let formId: string;
let formKey: string;

const doc = (blocks: object[]) => ({
  schema_version: 1,
  settings: {
    width: 960,
    background_color: "#ffffff",
    content_background_color: "#ffffff",
    text_color: "#1f2937",
    link_color: "#4f46e5",
    font: "system",
  },
  sections: [{ id: "s1", padding: 16, columns: [{ id: "c1", blocks }] }],
});
const heading = (text: string) => ({ id: "h1", type: "heading", text, level: 1, align: "left" });
const formBlock = (form_id: string | null) => ({ id: "f1", type: "form", form_id, align: "center" });

async function newPage(name = `Guide ${Math.random().toString(36).slice(2, 8)}`, extra: object = {}) {
  const res = await o.client.post("/landing-pages", { name, brand_id: o.defaultBrandId, ...extra });
  expectStatus(res, 201);
  return data(res);
}

beforeAll(async () => {
  env = await createTestEnv();
  o = await ownerWithOrg(env, "Pages Co");
  anon = new Client(env.app);
  const form = data(
    await o.client.post("/forms", {
      name: "Guide form",
      brand_id: o.defaultBrandId,
      definition: {
        title: "Get the guide",
        submit_label: "Send it",
        fields: [{ id: "email", type: "email", label: "Email", required: true, maps_to: "email" }],
      },
    }),
  );
  formId = form.id;
  formKey = form.public_key;
});
afterAll(() => env.close());

describe("landing pages", () => {
  it("starts from the brand's starter page with an address from its name", async () => {
    const p = await newPage("Spring Guide 2027!");
    expect(p).toMatchObject({ slug: "spring-guide-2027", status: "draft", title: "Spring Guide 2027!" });
    expect(p.public_url).toMatch(/\/p\/[a-z0-9-]+\/spring-guide-2027$/);
    // The only thing a new page lacks is its form.
    expect(p.issues.map((i: any) => i.message)).toEqual(["Choose a form"]);
  });

  it("will not publish with issues, and publishes only published forms of its brand", async () => {
    const p = await newPage();
    const pub = await o.client.post(`/landing-pages/${p.id}/publish`);
    expectStatus(pub, 422);
    expect(pub.json().error.details.map((d: any) => d.message)).toContain("Choose a form");

    const saved = data(
      await o.client.patch(`/landing-pages/${p.id}`, { document: doc([heading("Hi"), formBlock(formId)]) }),
    );
    expect(saved.issues.map((i: any) => i.message)).toEqual([
      "Publish the form first (it must belong to this page's brand)",
    ]);
    expectStatus(await o.client.post(`/forms/${formId}/publish`), 200);
    expect(data(await o.client.get(`/landing-pages/${p.id}`)).issues).toEqual([]);
  });

  it("serves only the published version, by organization and page address, to anyone", async () => {
    const p = await newPage("Webinar");
    await o.client.patch(`/landing-pages/${p.id}`, {
      title: "Join the webinar",
      description: "Live on Friday",
      document: doc([heading("Version one"), formBlock(formId)]),
    });
    const before = await anon.get(`/public/pages/${o.orgSlug}/webinar`);
    expectStatus(before, 404);

    const published = data(await o.client.post(`/landing-pages/${p.id}/publish`));
    expect(published).toMatchObject({ status: "published", published_version: 1, has_changes: false });
    const live = data(await anon.get(`/public/pages/${o.orgSlug}/webinar`));
    expect(live).toMatchObject({ title: "Join the webinar", description: "Live on Friday", noindex: false });
    expect(live.forms).toEqual([formKey]);
    expect(live.html).toContain("Version one");
    expect(live.html).toContain(`data-veyra-form="${formKey}"`);

    // Edits stay private until the next publish.
    await o.client.patch(`/landing-pages/${p.id}`, {
      document: doc([heading("Version two"), formBlock(formId)]),
    });
    expect(data(await anon.get(`/public/pages/${o.orgSlug}/webinar`)).html).toContain("Version one");
    expect(data(await o.client.get(`/landing-pages/${p.id}`)).has_changes).toBe(true);
    await o.client.post(`/landing-pages/${p.id}/publish`);
    expect(data(await anon.get(`/public/pages/${o.orgSlug}/webinar`)).html).toContain("Version two");

    // Versions, and going back to version one.
    const versions = data<any[]>(await o.client.get(`/landing-pages/${p.id}/versions`));
    expect(versions.map((v) => [v.number, v.live])).toEqual([
      [2, true],
      [1, false],
    ]);
    const restored = data(await o.client.post(`/landing-pages/${p.id}/versions/${versions[1].id}/restore`));
    expect(restored.document.sections[0].columns[0].blocks[0].text).toBe("Version one");
    expect(restored.has_changes).toBe(true);

    // Unpublished pages are gone for visitors.
    expectStatus(await o.client.post(`/landing-pages/${p.id}/unpublish`), 200);
    expectStatus(await anon.get(`/public/pages/${o.orgSlug}/webinar`), 404);
  });

  it("keeps one live page per address", async () => {
    await newPage("Pricing");
    const dup = await o.client.post("/landing-pages", { name: "Pricing", brand_id: o.defaultBrandId });
    expectStatus(dup, 409);
    expect(dup.json().error.details[0].field).toBe("slug");
    expectStatus(
      await o.client.post("/landing-pages", { name: "x", slug: "Bad Slug", brand_id: o.defaultBrandId }),
      422,
    );
  });

  it("strips script from custom HTML in what visitors get", async () => {
    const p = await newPage("Safe");
    await o.client.patch(`/landing-pages/${p.id}`, {
      document: doc([
        { id: "x1", type: "html", html: '<p onmouseover="steal()">Hello</p><script>steal()</script>' },
        formBlock(formId),
      ]),
    });
    expectStatus(await o.client.post(`/landing-pages/${p.id}/publish`), 200);
    const html = data(await anon.get(`/public/pages/${o.orgSlug}/safe`)).html as string;
    expect(html).toContain("Hello");
    expect(html).not.toMatch(/<script|onmouseover/i);
  });

  it("checks the sharing image and the canonical address", async () => {
    const p = await newPage("Share");
    const bad = data(
      await o.client.patch(`/landing-pages/${p.id}`, {
        og_image_file_id: "0193f3d0-7c1e-7a40-9f6e-2b1d4b0c9a11",
      }),
    );
    expect(bad.issues[0]).toMatchObject({ path: "og_image_file_id" });
    expectStatus(await o.client.patch(`/landing-pages/${p.id}`, { canonical_url: "http://x.example" }), 422);
  });

  it("previews unsaved content without storing it", async () => {
    const res = data(
      await o.client.post("/landing-page-preview", {
        brand_id: o.defaultBrandId,
        document: doc([heading("Preview only")]),
      }),
    );
    expect(res.html).toContain("Preview only");
  });

  it("needs forms.write to change pages; viewers can read them", async () => {
    const p = await newPage();
    const viewer = await addMember(env, o.client, "viewer");
    expectStatus(await viewer.client.get(`/landing-pages/${p.id}`), 200);
    expectStatus(await viewer.client.post(`/landing-pages/${p.id}/publish`), 403);
    expectStatus(await viewer.client.patch(`/landing-pages/${p.id}`, { name: "x" }), 403);
  });

  it("counts views, visitors, sources and submissions without cookies", async () => {
    const p = await newPage("Analytics");
    await o.client.patch(`/landing-pages/${p.id}`, { document: doc([heading("Hi"), formBlock(formId)]) });
    expectStatus(await o.client.post(`/landing-pages/${p.id}/publish`), 200);
    const page = data(await anon.get(`/public/pages/${o.orgSlug}/analytics`));
    expect(page.id).toBe(p.id);
    const view = (ua: string, body: object = {}) =>
      anon.req("POST", `/public/pages/${o.orgSlug}/analytics/view`, body, { "user-agent": ua });
    const chrome = "Mozilla/5.0 (Macintosh) Chrome/131.0 Safari/537.36";
    const firefox = "Mozilla/5.0 (Windows NT 10.0) Gecko/20100101 Firefox/133.0";
    expectStatus(await view(chrome, { referrer: "https://www.google.com/search?q=x" }), 204);
    expectStatus(await view(chrome), 204); // same visitor again
    expectStatus(await view(firefox, { utm_source: "Newsletter" }), 204);
    expectStatus(await view("Mozilla/5.0 (compatible; Googlebot/2.1)"), 204); // not counted
    expectStatus(await view("facebookexternalhit/1.1"), 204); // link preview, not counted
    expectStatus(await anon.post(`/public/pages/${o.orgSlug}/nope/view`, {}), 404);
    // No cookie is set for visitors.
    const res = await view(chrome);
    expect(res.headers["set-cookie"]).toBeUndefined();

    const submit = await anon.req("POST", `/public/forms/${formKey}/submit`, {
      values: { email: `lp-${Math.random().toString(36).slice(2)}@example.test` },
      elapsed_ms: 5000,
      landing_page_id: p.id,
    });
    expectStatus(submit, 200);

    const r = data(await o.client.get(`/landing-pages/${p.id}/report?days=7`));
    expect(r.totals).toEqual({ views: 4, visitors: 2, submissions: 1, conversion_rate: 0.5 });
    expect(r.sources).toEqual(
      expect.arrayContaining([
        { source: "google.com", views: 1 },
        { source: "direct", views: 2 },
        { source: "newsletter", views: 1 },
      ]),
    );
    expect(r.by_day).toHaveLength(7);
    // Visitor hashes are not kept past their day.
    const { rows } = await env.owner.query(
      "SELECT count(*)::int AS n FROM landing_page_visitors WHERE page_id = $1",
      [p.id],
    );
    expect(rows[0].n).toBe(2);
    await env.owner.query("SELECT app_purge_page_visitors(current_date + 2)");
    const after = await env.owner.query(
      "SELECT count(*)::int AS n FROM landing_page_visitors WHERE page_id = $1",
      [p.id],
    );
    expect(after.rows[0].n).toBe(0);
  });
});
