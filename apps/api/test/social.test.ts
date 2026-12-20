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

/** Social posts (Phase 6, SOC-01): network rules, review and approval, the calendar, brand access. */
let env: TestEnv;
let o: Awaited<ReturnType<typeof ownerWithOrg>>;
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();

async function upload(client: Client, brandId: string | null) {
  const created = await client.post("/files", {
    filename: "post.png",
    mime_type: "image/png",
    size_bytes: PNG.length,
    purpose: "asset",
    brand_id: brandId,
  });
  expectStatus(created, 201);
  const id = data(created).file.id as string;
  expectStatus(await client.req("PUT", `/files/${id}/content`, PNG, { "content-type": "image/png" }), 204);
  expectStatus(await client.post(`/files/${id}/complete`), 200);
  return id;
}

beforeAll(async () => {
  env = await createTestEnv();
  o = await ownerWithOrg(env, "Social Co");
});
afterAll(() => env.close());

describe("social posts", () => {
  it("checks each network's rules and only sends a ready post for review", async () => {
    const created = await o.client.post("/social-posts", {
      brand_id: o.defaultBrandId,
      networks: ["x", "instagram"],
      body: "a".repeat(300),
    });
    expectStatus(created, 201);
    const post = data(created);
    expect(post.status).toBe("draft");
    const fields = post.issues.map((i: any) => i.message).join(" | ");
    expect(fields).toMatch(/X/);
    expect(fields).toMatch(/Instagram/);
    expect(post.issue_count).toBe(post.issues.length);
    expectStatus(await o.client.post(`/social-posts/${post.id}/submit`), 422);

    // X counts a link as 23 characters, however long.
    const counts = data(
      await o.client.post("/social-networks/count", {
        body: `Read https://example.com/${"x".repeat(100)}`,
        link_url: null,
      }),
    );
    expect(counts.x).toBe(5 + 23);
    expect(counts.linkedin).toBeGreaterThan(100);

    const image = await upload(o.client, o.defaultBrandId);
    const fixed = data(
      await o.client.patch(`/social-posts/${post.id}`, {
        body: "Summer sale starts Monday",
        media_file_ids: [image],
        version: post.version,
      }),
    );
    expect(fixed.issues).toEqual([]);
    expectStatus(
      await o.client.patch(`/social-posts/${post.id}`, { body: "stale", version: post.version }),
      409,
    );
    expect(data(await o.client.post(`/social-posts/${post.id}/submit`)).status).toBe("in_review");
  });

  it("needs someone else to approve, and an edit sends an approved post back to draft", async () => {
    const post = data(
      await o.client.post("/social-posts", {
        brand_id: o.defaultBrandId,
        networks: ["linkedin"],
        body: "We are hiring",
        link_url: "https://example.com/jobs",
        scheduled_at: inDays(3),
      }),
    );
    expectStatus(await o.client.post(`/social-posts/${post.id}/submit`), 200);
    expectStatus(await o.client.post(`/social-posts/${post.id}/approve`), 403);

    const manager = await addMember(env, o.client, "marketing_manager");
    const editor = await addMember(env, o.client, "content_editor");
    expectStatus(await editor.client.post(`/social-posts/${post.id}/approve`), 403);

    const sentBack = data(
      await manager.client.post(`/social-posts/${post.id}/request-changes`, { note: "Add the salary range" }),
    );
    expect(sentBack).toMatchObject({ status: "draft", review_note: "Add the salary range" });
    await o.client.post(`/social-posts/${post.id}/submit`);
    const approved = data(await manager.client.post(`/social-posts/${post.id}/approve`));
    expect(approved.status).toBe("approved");
    expect(approved.approved_by).toBeTruthy();

    const edited = data(
      await o.client.patch(`/social-posts/${post.id}`, { body: "We are hiring engineers" }),
    );
    expect(edited).toMatchObject({ status: "draft", approved_at: null });

    const audit = data<any[]>(await o.client.get("/audit-logs?limit=100"));
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining(["social_post.approved", "social_post.changes_requested"]),
    );
  });

  it("lists a calendar window with unscheduled drafts, refuses past times, and archives", async () => {
    const soon = data(
      await o.client.post("/social-posts", {
        brand_id: o.defaultBrandId,
        networks: ["facebook"],
        body: "Soon",
        scheduled_at: inDays(2),
      }),
    );
    const later = data(
      await o.client.post("/social-posts", {
        brand_id: o.defaultBrandId,
        networks: ["facebook"],
        body: "Later",
        scheduled_at: inDays(60),
      }),
    );
    const window = data<any[]>(await o.client.get(`/social-posts?from=${inDays(0)}&to=${inDays(30)}`));
    const ids = window.map((p) => p.id);
    expect(ids).toContain(soon.id);
    expect(ids).not.toContain(later.id);
    expect(window.some((p) => p.scheduled_at === null)).toBe(true);

    expectStatus(
      await o.client.post("/social-posts", {
        brand_id: o.defaultBrandId,
        networks: ["x"],
        body: "Past",
        scheduled_at: inDays(-1),
      }),
      422,
    );
    expectStatus(
      await o.client.post("/social-posts", {
        brand_id: o.defaultBrandId,
        networks: ["x"],
        link_url: "http://plain.example",
      }),
      422,
    );

    expect(data(await o.client.post(`/social-posts/${later.id}/archive`)).status).toBe("archived");
    expect(data<any[]>(await o.client.get("/social-posts")).map((p) => p.id)).not.toContain(later.id);
    expectStatus(await o.client.patch(`/social-posts/${later.id}`, { body: "x" }), 409);
    expect(data(await o.client.post(`/social-posts/${later.id}/restore`)).status).toBe("draft");

    const viewer = await addMember(env, o.client, "viewer");
    expectStatus(await viewer.client.get("/social-posts"), 200);
    expectStatus(
      await viewer.client.post("/social-posts", { brand_id: o.defaultBrandId, networks: ["x"], body: "No" }),
      403,
    );
  });

  it("keeps posts and their images inside a brand", async () => {
    const other = data(await o.client.post("/brands", { name: "Other brand" })).id as string;
    const otherImage = await upload(o.client, other);
    expectStatus(
      await o.client.post("/social-posts", {
        brand_id: o.defaultBrandId,
        networks: ["instagram"],
        media_file_ids: [otherImage],
      }),
      422,
    );
    const shared = await upload(o.client, null);
    expectStatus(
      await o.client.post("/social-posts", {
        brand_id: o.defaultBrandId,
        networks: ["instagram"],
        media_file_ids: [shared],
      }),
      201,
    );

    const otherPost = data(
      await o.client.post("/social-posts", { brand_id: other, networks: ["linkedin"], body: "Other" }),
    );
    const limited = await addMember(env, o.client, "content_editor", {
      brand_access: "selected",
      brand_ids: [o.defaultBrandId],
    });
    expectStatus(await limited.client.get(`/social-posts/${otherPost.id}`), 404);
    expect(data<any[]>(await limited.client.get("/social-posts")).map((p) => p.id)).not.toContain(
      otherPost.id,
    );
    expectStatus(await limited.client.get(`/social-posts?brand_id=${other}`), 404);
  });
});
