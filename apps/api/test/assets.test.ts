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

/** Asset library (Phase 6, Content Studio, CNT-01): folders, metadata, search, usages, guarded delete. */
let env: TestEnv;
let o: Awaited<ReturnType<typeof ownerWithOrg>>;

// A 1 × 1 PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

async function upload(
  client: Client,
  brandId: string | null,
  filename = "hero.png",
  body = PNG,
  mime = "image/png",
) {
  const created = await client.post("/files", {
    filename,
    mime_type: mime,
    size_bytes: body.length,
    purpose: "asset",
    brand_id: brandId,
  });
  expectStatus(created, 201);
  const id = data(created).file.id as string;
  expectStatus(await client.req("PUT", `/files/${id}/content`, body, { "content-type": mime }), 204);
  expectStatus(await client.post(`/files/${id}/complete`), 200);
  return id;
}

beforeAll(async () => {
  env = await createTestEnv();
  o = await ownerWithOrg(env, "Assets Co");
});
afterAll(() => env.close());

describe("asset library", () => {
  it("registers uploads with a name and image size, and lists them before and after", async () => {
    const id = await upload(o.client, o.defaultBrandId, "Summer hero.png");
    const before = data<any[]>(await o.client.get("/assets"));
    expect(before.find((a) => a.id === id)).toMatchObject({ name: "Summer hero.png", in_library: false });

    const reg = data(await o.client.post(`/assets/${id}/register`, {}));
    expect(reg).toMatchObject({ name: "Summer hero", width: 1, height: 1, in_library: true, used_in: [] });
    expectStatus(await o.client.post(`/assets/${id}/register`, {}), 200);

    const pdf = await upload(
      o.client,
      null,
      "price-list.pdf",
      Buffer.from("%PDF-1.7 test"),
      "application/pdf",
    );
    expect(data(await o.client.post(`/assets/${pdf}/register`, {}))).toMatchObject({
      width: null,
      height: null,
    });
    const images = data<any[]>(await o.client.get("/assets?kind=image"));
    expect(images.map((a) => a.id)).toContain(id);
    expect(images.map((a) => a.id)).not.toContain(pdf);
    expect(data<any[]>(await o.client.get("/assets?kind=document")).map((a) => a.id)).toContain(pdf);
  });

  it("organizes assets in folders with tags, and searches them", async () => {
    const folder = data(
      await o.client.post("/asset-folders", { name: "Campaigns", brand_id: o.defaultBrandId }),
    );
    const sub = data(
      await o.client.post("/asset-folders", {
        name: "Diwali",
        brand_id: o.defaultBrandId,
        parent_id: folder.id,
      }),
    );
    expectStatus(
      await o.client.post("/asset-folders", { name: "campaigns", brand_id: o.defaultBrandId }),
      409,
    );
    const shared = await o.client.post("/asset-folders", {
      name: "Shared child",
      brand_id: null,
      parent_id: folder.id,
    });
    expectStatus(shared, 422);

    const id = await upload(o.client, o.defaultBrandId, "lamp.png");
    const updated = data(
      await o.client.patch(`/assets/${id}`, {
        name: "Diwali lamp",
        alt_text: "A lit clay lamp",
        tags: ["Festive", "diwali", "festive"],
        folder_id: sub.id,
      }),
    );
    expect(updated).toMatchObject({ name: "Diwali lamp", tags: ["festive", "diwali"], folder_id: sub.id });
    expectStatus(await o.client.patch(`/assets/${id}`, { tags: ["<script>"] }), 422);

    expect(data<any[]>(await o.client.get(`/assets?folder_id=${sub.id}`)).map((a) => a.id)).toEqual([id]);
    expect(data<any[]>(await o.client.get("/assets?tag=festive")).map((a) => a.id)).toEqual([id]);
    expect(data<any[]>(await o.client.get("/assets?q=clay")).map((a) => a.id)).toEqual([id]);
    expect(data<any[]>(await o.client.get("/assets?q=100%25")).length).toBe(0);

    // Only empty folders can be deleted.
    expectStatus(await o.client.delete(`/asset-folders/${sub.id}`), 409);
    expectStatus(await o.client.patch(`/assets/${id}`, { folder_id: null }), 200);
    expectStatus(await o.client.delete(`/asset-folders/${folder.id}`), 409);
    expectStatus(await o.client.delete(`/asset-folders/${sub.id}`), 204);
    expectStatus(await o.client.delete(`/asset-folders/${folder.id}`), 204);
  });

  it("shows where an asset is used and refuses to delete it until nothing uses it", async () => {
    const id = await upload(o.client, o.defaultBrandId, "logo.png");
    const brand = data(await o.client.get(`/brands/${o.defaultBrandId}`));
    expectStatus(await o.client.put(`/brands/${o.defaultBrandId}/kit`, { logo_file_id: id }), 200);
    const asset = data(await o.client.get(`/assets/${id}`));
    expect(asset.used_in).toEqual([{ type: "brand_kit", id: o.defaultBrandId, name: brand.name }]);

    const res = await o.client.delete(`/assets/${id}`);
    expectStatus(res, 409);
    expect(res.json().error.details[0]).toMatchObject({ field: "brand_kit", code: "in_use" });

    expectStatus(await o.client.put(`/brands/${o.defaultBrandId}/kit`, { logo_file_id: null }), 200);
    expectStatus(await o.client.delete(`/assets/${id}`), 204);
    expectStatus(await o.client.get(`/assets/${id}`), 404);
  });

  it("keeps brands apart: members of one brand never see another brand's assets or folders", async () => {
    const other = data(await o.client.post("/brands", { name: "Second brand" }));
    const theirs = await upload(o.client, other.id, "secret.png");
    const folder = data(await o.client.post("/asset-folders", { name: "Second only", brand_id: other.id }));
    const viewer = await addMember(env, o.client, "viewer", {
      brand_access: "selected",
      brand_ids: [o.defaultBrandId],
    });
    const seen = data<any[]>(await viewer.client.get("/assets"));
    expect(seen.map((a) => a.id)).not.toContain(theirs);
    expect(data<any[]>(await viewer.client.get("/asset-folders")).map((f) => f.id)).not.toContain(folder.id);
    expectStatus(await viewer.client.get(`/assets/${theirs}`), 404);
    expectStatus(await viewer.client.patch(`/assets/${theirs}`, { name: "x" }), 403);
  });
});
