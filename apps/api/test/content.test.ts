import { starterDocument } from "@veyra-marketing/content-model";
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

/** Email templates, saved sections, brand kit, previews and public image links (Phase 3 slice 3a). */
let env: TestEnv;
let o: Awaited<ReturnType<typeof ownerWithOrg>>;

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

async function uploadImage(client: Client, brandId: string | null, mime = "image/png") {
  const created = await client.post("/files", {
    filename: "logo.png",
    mime_type: mime,
    size_bytes: PNG.length,
    purpose: "asset",
    brand_id: brandId,
  });
  expectStatus(created, 201);
  const id = data(created).file.id as string;
  expectStatus(await client.req("PUT", `/files/${id}/content`, PNG, { "content-type": mime }), 204);
  expectStatus(await client.post(`/files/${id}/complete`), 200);
  return id;
}

function doc(button = "https://example.com/offer") {
  const d = starterDocument();
  const b = d.sections[1]!.columns[0]!.blocks.find((x) => x.type === "button")!;
  if (b.type === "button") b.url = button;
  return d;
}

beforeAll(async () => {
  env = await createTestEnv();
  o = await ownerWithOrg(env, "Content Co");
  expectStatus(
    await o.client.patch(`/brands/${o.defaultBrandId}`, {
      legal_footer_text: "Content Co GmbH",
      footer_address: { lines: ["Hauptstrasse 1"], city: "Berlin", postal_code: "10115", country: "DE" },
    }),
    200,
  );
});
afterAll(async () => env?.close());

describe("brand kit", () => {
  it("stores colours and a logo of the brand, with defaults for the rest", async () => {
    const brand = data(await o.client.get(`/brands/${o.defaultBrandId}`));
    expect(brand.kit).toMatchObject({ logo_file_id: null, font: "system" });

    const logo = await uploadImage(o.client, o.defaultBrandId);
    const updated = data(
      await o.client.req("PUT", `/brands/${o.defaultBrandId}/kit`, {
        logo_file_id: logo,
        primary_color: "#0f766e",
      }),
    );
    expect(updated.kit).toMatchObject({ logo_file_id: logo, primary_color: "#0f766e", font: "system" });

    expectStatus(
      await o.client.req("PUT", `/brands/${o.defaultBrandId}/kit`, { primary_color: "teal" }),
      422,
    );
    expectStatus(await o.client.req("PUT", `/brands/${o.defaultBrandId}/kit`, { script: "x" }), 422);
    // A PDF, or an image of another brand, cannot be the logo.
    const other = data(await o.client.post("/brands", { name: "Second brand" }));
    const otherLogo = await uploadImage(o.client, other.id);
    expectStatus(
      await o.client.req("PUT", `/brands/${o.defaultBrandId}/kit`, { logo_file_id: otherLogo }),
      422,
    );
  });
});

describe("email templates", () => {
  it("creates from the starter, reports issues, saves with versions and duplicates", async () => {
    const created = await o.client.post("/email-templates", { name: "Welcome", brand_id: o.defaultBrandId });
    expectStatus(created, 201);
    const t = data(created);
    expect(t.document.sections.length).toBe(3);
    // The starter has no subject and its button has no address yet.
    expect(t.issues.map((i: { path: string }) => i.path)).toEqual(
      expect.arrayContaining(["subject", "document.sections.1.columns.0.blocks.2"]),
    );
    expect(t.issue_count).toBe(t.issues.length);

    const saved = data(
      await o.client.patch(`/email-templates/${t.id}`, {
        subject: "Welcome, {{ contact.first_name | default: 'friend' }}",
        preheader: "Good to have you",
        document: doc(),
        version: t.version,
      }),
    );
    expect(saved.issues).toEqual([]);
    expect(saved.issue_count).toBe(0);
    expect(saved.version).toBe(t.version + 1);
    // A stale version is refused.
    expectStatus(await o.client.patch(`/email-templates/${t.id}`, { name: "Late", version: t.version }), 409);

    // Problems are saved but reported.
    const bad = doc("javascript:alert(1)");
    bad.sections[1]!.columns[0]!.blocks.push({
      id: "h9",
      type: "heading",
      text: "{{ contact.secret }}",
      level: 2,
      align: "left",
    });
    const withIssues = data(await o.client.patch(`/email-templates/${t.id}`, { document: bad }));
    expect(withIssues.issue_count).toBe(2);
    expect(withIssues.issues.map((i: { message: string }) => i.message).join(" ")).toMatch(
      /https.*contact\.secret/s,
    );

    // Shapes outside the content model are refused outright.
    const broken = doc() as unknown as { sections: { columns: { blocks: object[] }[] }[] };
    broken.sections[0]!.columns[0]!.blocks.push({ id: "x", type: "script", src: "https://evil" });
    expectStatus(await o.client.patch(`/email-templates/${t.id}`, { document: broken }), 422);

    expectStatus(
      await o.client.post("/email-templates", { name: "welcome", brand_id: o.defaultBrandId }),
      409,
    );
    const copy = data(await o.client.post(`/email-templates/${t.id}/duplicate`, {}));
    expect(copy.name).toBe("Welcome (copy)");
    expect(copy.document.sections[0].id).not.toBe(withIssues.document.sections[0].id);

    expectStatus(await o.client.post(`/email-templates/${copy.id}/archive`), 200);
    const list = data<any[]>(await o.client.get("/email-templates"));
    expect(list.map((x) => x.id)).toContain(t.id);
    expect(list.map((x) => x.id)).not.toContain(copy.id);
    expectStatus(await o.client.patch(`/email-templates/${copy.id}`, { name: "x" }), 409);
  });

  it("previews with sample values or a contact, escaping their values, with the brand's footer and logo", async () => {
    const t = data(
      await o.client.post("/email-templates", {
        name: "Preview me",
        brand_id: o.defaultBrandId,
        subject: "Hi {{ contact.first_name }}",
        document: doc(),
      }),
    );
    const sample = data(await o.client.post(`/email-templates/${t.id}/preview`, {}));
    expect(sample.subject).toBe("Hi Asha");
    expect(sample.html).toContain("Content Co GmbH");
    expect(sample.html).toContain("Hauptstrasse 1, Berlin 10115, DE");
    expect(sample.text).toContain("Unsubscribe");

    const contact = data(
      await o.client.post("/contacts", {
        email: "mallory@example.test",
        first_name: "<img src=x onerror=alert(1)>",
      }),
    );
    const personal = data(
      await o.client.post(`/email-templates/${t.id}/preview`, { contact_id: contact.id }),
    );
    expect(personal.html).not.toContain("<img src=x");
    expect(personal.html).toContain("&lt;img src=x onerror=alert(1)&gt;");

    // The logo is a public image link that works without signing in, and only with its signature.
    const logoUrl = /src="(http[^"]+\/public\/images\/[^"]+)"/.exec(sample.html)![1]!;
    const path = new URL(logoUrl).pathname;
    const anon = await env.app.inject({ method: "GET", url: path });
    expect(anon.statusCode).toBe(200);
    expect(anon.headers["content-type"]).toBe("image/png");
    expect(anon.rawPayload.equals(PNG)).toBe(true);
    const tampered = path.replace(/[A-Za-z0-9_-]{32}$/, "A".repeat(32));
    expect((await env.app.inject({ method: "GET", url: tampered })).statusCode).toBe(404);

    // Unsaved editor content renders too, and personalization errors stop rendering.
    const unsaved = data(
      await o.client.post("/email-preview", {
        brand_id: o.defaultBrandId,
        subject: "{% if contact.first_name %}open",
        preheader: "",
        document: doc(),
      }),
    );
    expect(unsaved.html).toBeNull();
    expect(unsaved.issues[0].message).toMatch(/Personalization error/);
  });

  it("keeps templates and saved sections inside the brands a member can access", async () => {
    const second = data(await o.client.post("/brands", { name: "Hidden brand" }));
    const hidden = data(
      await o.client.post("/email-templates", { name: "Secret", brand_id: second.id, document: doc() }),
    );
    const section = starterDocument().sections[1]!;
    const saved = await o.client.post("/saved-sections", { name: "Hero", brand_id: second.id, section });
    expectStatus(saved, 201);
    expect(data(saved).section.id).not.toBe(section.id);

    const editor = await addMember(env, o.client, "content_editor", {
      brand_access: "selected",
      brand_ids: [o.defaultBrandId],
    });
    expect(data<any[]>(await editor.client.get("/email-templates")).map((x) => x.id)).not.toContain(
      hidden.id,
    );
    expectStatus(await editor.client.get(`/email-templates/${hidden.id}`), 404);
    expectStatus(await editor.client.patch(`/email-templates/${hidden.id}`, { name: "Mine" }), 404);
    expectStatus(await editor.client.post(`/email-templates/${hidden.id}/preview`, {}), 404);
    expect(data<any[]>(await editor.client.get("/saved-sections"))).toEqual([]);
    expectStatus(await editor.client.delete(`/saved-sections/${data(saved).id}`), 404);
    expectStatus(
      await editor.client.post("/email-templates", { name: "Sneaky", brand_id: second.id, document: doc() }),
      404,
    );
    // Content editors can edit templates and the brand kit of their brand.
    const own = await editor.client.post("/email-templates", {
      name: "Editor's",
      brand_id: o.defaultBrandId,
    });
    expectStatus(own, 201);
    expectStatus(await editor.client.req("PUT", `/brands/${o.defaultBrandId}/kit`, { font: "georgia" }), 200);

    // Viewers read but cannot write.
    const viewer = await addMember(env, o.client, "viewer");
    expectStatus(await viewer.client.get(`/email-templates/${hidden.id}`), 200);
    expectStatus(
      await viewer.client.post("/email-templates", { name: "No", brand_id: o.defaultBrandId }),
      403,
    );
    expectStatus(await viewer.client.req("PUT", `/brands/${o.defaultBrandId}/kit`, { font: "arial" }), 403);
  });
});

describe("brand kit social links (Phase 6)", () => {
  it("stores https links per network and refuses anything else", async () => {
    const links = [
      { network: "instagram", url: "https://instagram.com/acme" },
      { network: "website", url: "https://acme.example" },
    ];
    const updated = data(
      await o.client.req("PUT", `/brands/${o.defaultBrandId}/kit`, { social_links: links }),
    );
    expect(updated.kit.social_links).toEqual(links);
    const bad = await o.client.req("PUT", `/brands/${o.defaultBrandId}/kit`, {
      social_links: [{ network: "myspace", url: "http://x" }],
    });
    expectStatus(bad, 422);
    expect(bad.json().error.details.map((d: any) => d.field)).toEqual(
      expect.arrayContaining(["social_links.0.network", "social_links.0.url"]),
    );
  });
});
