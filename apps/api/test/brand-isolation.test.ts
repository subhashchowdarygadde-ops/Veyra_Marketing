import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  Client,
  addMember,
  createTestEnv,
  data,
  expectStatus,
  ownerWithOrg,
  uploadCsv,
  type TestEnv,
} from "./helpers.js";

/**
 * Brand isolation (ADR-0012, PLT-12): a member or API key limited to some brands sees and changes
 * nothing of the other brands; for them those brands and their objects do not exist (404).
 */
let env: TestEnv;
let o: Awaited<ReturnType<typeof ownerWithOrg>>;
let brandX: string;
let brandY: string;
let limited: Awaited<ReturnType<typeof addMember>>;
const fileIn: Record<string, string> = {};

async function upload(c: Client, brandId: string | null, name: string) {
  const created = data(
    await c.post("/files", { filename: name, mime_type: "text/plain", size_bytes: 5, brand_id: brandId }),
  );
  expectStatus(
    await c.req("PUT", `/files/${created.file.id}/content`, "hello", {
      "content-type": "application/octet-stream",
    }),
    204,
  );
  expectStatus(await c.post(`/files/${created.file.id}/complete`), 200);
  return created.file.id as string;
}

beforeAll(async () => {
  env = await createTestEnv();
  o = await ownerWithOrg(env, "Multi Brand Co");
  brandX = data(await o.client.post("/brands", { name: "Brand X" })).id;
  brandY = data(await o.client.post("/brands", { name: "Brand Y" })).id;
  limited = await addMember(env, o.client, "marketing_manager", {
    brand_access: "selected",
    brand_ids: [brandX],
  });
  fileIn.x = await upload(o.client, brandX, "x.txt");
  fileIn.y = await upload(o.client, brandY, "y.txt");
  fileIn.shared = await upload(o.client, null, "shared.txt");
});
afterAll(() => env.close());

describe("a member limited to one brand", () => {
  it("lists only that brand and gets 404 for the others", async () => {
    expect(data<any[]>(await limited.client.get("/brands")).map((b) => b.id)).toEqual([brandX]);
    expectStatus(await limited.client.get(`/brands/${brandX}`), 200);
    expectStatus(await limited.client.get(`/brands/${brandY}`), 404);
    expectStatus(await limited.client.get(`/brands/${o.defaultBrandId}`), 404);
  });

  it("sees files of its brand and shared files, never files of other brands", async () => {
    const listed = data<any[]>(await limited.client.get("/files"))
      .map((f) => f.id)
      .sort();
    expect(listed).toEqual([fileIn.x, fileIn.shared].sort());
    expectStatus(await limited.client.get(`/files/${fileIn.y}`), 404);
    expectStatus(await limited.client.get(`/files/${fileIn.y}/download`), 404);
    expectStatus(await limited.client.get(`/files/${fileIn.y}/content`), 404);
    expectStatus(await limited.client.delete(`/files/${fileIn.y}`), 404);
    expectStatus(await limited.client.get(`/files?brand_id=${brandY}`), 404);
    const content = await limited.client.get(`/files/${fileIn.x}/content`);
    expectStatus(content, 200);
    expect(content.body).toBe("hello");
  });

  it("can create objects only in its brand, not in other brands or shared", async () => {
    expectStatus(
      await limited.client.post("/files", {
        filename: "a.txt",
        mime_type: "text/plain",
        size_bytes: 1,
        brand_id: brandX,
      }),
      201,
    );
    expectStatus(
      await limited.client.post("/files", {
        filename: "a.txt",
        mime_type: "text/plain",
        size_bytes: 1,
        brand_id: brandY,
      }),
      404,
    );
    expectStatus(
      await limited.client.post("/files", {
        filename: "a.txt",
        mime_type: "text/plain",
        size_bytes: 1,
        brand_id: null,
      }),
      403,
    );
  });

  it("cannot invite people, manage members or create API keys (org-wide actions need all brands)", async () => {
    const roles = data<any[]>(await o.client.get("/roles"));
    const viewer = roles.find((r) => r.system_key === "viewer");
    expectStatus(
      await limited.client.post("/invitations", {
        email: "x@example.test",
        role_id: viewer.id,
        brand_access: "all",
      }),
      403,
    );
    expectStatus(await limited.client.post("/api-keys", { name: "k", permissions: ["content.read"] }), 403);
  });

  it("sees and builds forms only in its brand", async () => {
    const inX = data(await o.client.post("/forms", { name: "X form", brand_id: brandX })).id;
    const inY = data(await o.client.post("/forms", { name: "Y form", brand_id: brandY })).id;
    const listed = data<any[]>(await limited.client.get("/forms")).map((f) => f.id);
    expect(listed).toContain(inX);
    expect(listed).not.toContain(inY);
    expectStatus(await limited.client.get(`/forms/${inY}`), 404);
    expectStatus(await limited.client.get(`/forms/${inY}/submissions`), 404);
    expectStatus(await limited.client.post("/forms", { name: "Sneaky", brand_id: brandY }), 404);
  });

  it("sees only audit entries of its brand or of the whole organization", async () => {
    const entries = data<any[]>(await limited.client.get("/audit-logs?limit=100"));
    expect(entries.length).toBeGreaterThan(0);
    for (const e of entries) expect([brandX, null]).toContain(e.brand_id);
  });

  it("follows changes to its brand access immediately", async () => {
    expectStatus(
      await o.client.patch(`/members/${limited.memberId}`, { brand_access: "selected", brand_ids: [brandY] }),
      200,
    );
    expectStatus(await limited.client.get(`/brands/${brandX}`), 404);
    expectStatus(await limited.client.get(`/brands/${brandY}`), 200);
    expectStatus(
      await o.client.patch(`/members/${limited.memberId}`, { brand_access: "selected", brand_ids: [brandX] }),
      200,
    );
  });

  it("rejects brand ids of another organization in access lists", async () => {
    const other = await ownerWithOrg(env, "Other Org");
    const res = await o.client.patch(`/members/${limited.memberId}`, {
      brand_access: "selected",
      brand_ids: [other.defaultBrandId],
    });
    expectStatus(res, 422);
  });
});

describe("an API key limited to one brand", () => {
  it("is scoped exactly like a member", async () => {
    const created = data(
      await o.client.post("/api-keys", {
        name: "X only",
        permissions: ["content.read", "assets.write"],
        brand_access: "selected",
        brand_ids: [brandX],
      }),
    );
    const key = new Client(env.app);
    key.bearer = created.secret;
    expect(data<any[]>(await key.get("/brands")).map((b) => b.id)).toEqual([brandX]);
    expect(
      data<any[]>(await key.get("/files"))
        .map((f) => f.id)
        .sort(),
    ).toEqual([fileIn.x, fileIn.shared].sort());
    expectStatus(await key.get(`/files/${fileIn.y}`), 404);
  });
});

describe("audience objects of a brand", () => {
  it("lists and topics of other brands do not exist for a limited member", async () => {
    const listX = data(await o.client.post("/lists", { name: "X list", brand_id: brandX })).id;
    const listY = data(await o.client.post("/lists", { name: "Y list", brand_id: brandY })).id;
    const shared = data(await o.client.post("/lists", { name: "Shared list", brand_id: null })).id;
    const topicY = data(await o.client.post("/subscription-topics", { brand_id: brandY, name: "Y news" })).id;
    const topicX = data(await o.client.post("/subscription-topics", { brand_id: brandX, name: "X news" })).id;

    const lists = data<any[]>(await limited.client.get("/lists")).map((l) => l.id);
    expect(lists).toContain(listX);
    expect(lists).toContain(shared);
    expect(lists).not.toContain(listY);
    expectStatus(await limited.client.get(`/lists/${listY}`), 404);
    expectStatus(await limited.client.get(`/contacts?list_id=${listY}`), 404);
    const topics = data<any[]>(await limited.client.get("/subscription-topics")).map((t) => t.id);
    expect(topics).toEqual([topicX]);
    expectStatus(await limited.client.get(`/subscription-topics/${topicY}`), 404);

    // Contacts are organization-wide, but memberships in hidden lists stay hidden.
    const c = data(await o.client.post("/contacts", { email: "brands@example.test" }));
    await o.client.post(`/contacts/${c.id}/lists`, { add: [listX, listY] });
    expect(data(await limited.client.get(`/contacts/${c.id}`)).lists.map((l: any) => l.id)).toEqual([listX]);
    expectStatus(await limited.client.post(`/contacts/${c.id}/lists`, { add: [listY] }), 404);
    expectStatus(
      await limited.client.post(`/contacts/${c.id}/consent`, {
        channel: "email",
        topic_id: topicY,
        status: "opted_in",
        basis: "consent",
      }),
      404,
    );
    // A shared list is visible to every brand, so a limited member cannot create one.
    expectStatus(await limited.client.post("/lists", { name: "Mine shared", brand_id: null }), 422);
    expectStatus(await limited.client.post("/lists", { name: "Y attempt", brand_id: brandY }), 404);

    // Imports and exports: hidden lists cannot be targeted, and exports leave them out.
    const fileId = await uploadCsv(limited.client, "email\nlimited.import@example.test\n");
    const imp = data(await limited.client.post("/imports", { file_id: fileId }));
    expectStatus(await limited.client.patch(`/imports/${imp.id}`, { options: { list_id: listY } }), 422);
    expectStatus(await limited.client.patch(`/imports/${imp.id}`, { options: { list_id: listX } }), 200);
    expectStatus(await limited.client.post("/exports", { filters: { list_id: listY } }), 404);
    const exp = data(await limited.client.post("/exports", { filters: {}, fields: ["email", "lists"] }));
    await env.services.exports.run(o.orgId, exp.id);
    const csv = (await limited.client.get(`/exports/${exp.id}/download`)).body;
    expect(csv).toContain("brands@example.test,X list\r\n");
    expect(csv).not.toContain("Y list");
  });
});

describe("segments of a brand", () => {
  it("are hidden from members without the brand, and rules may name only lists they can see", async () => {
    const listY = data(await o.client.post("/lists", { name: "Y segment list", brand_id: brandY })).id;
    const listX = data(await o.client.post("/lists", { name: "X segment list", brand_id: brandX })).id;
    const rules = (listId: string) => ({
      type: "group",
      match: "all",
      conditions: [{ type: "list", operator: "in_any", list_ids: [listId] }],
    });
    const segY = data(
      await o.client.post("/segments", { name: "Y seg", brand_id: brandY, rules: rules(listY) }),
    ).id;
    const shared = data(
      await o.client.post("/segments", { name: "Shared seg", brand_id: null, rules: rules(listX) }),
    );
    // A shared segment may name any brand's list (only members with every brand create one); a
    // segment of brand X may not name brand Y's list.
    expect(shared.id).toBeDefined();
    expectStatus(
      await o.client.post("/segments", { name: "X bad", brand_id: brandX, rules: rules(listY) }),
      422,
    );

    const visible = data<any[]>(await limited.client.get("/segments")).map((x) => x.id);
    expect(visible).toContain(shared.id);
    expect(visible).not.toContain(segY);
    expectStatus(await limited.client.get(`/segments/${segY}`), 404);
    expectStatus(await limited.client.get(`/segments/${segY}/members`), 404);
    expectStatus(await limited.client.get(`/contacts?segment_id=${segY}`), 404);
    expectStatus(await limited.client.post("/exports", { filters: { segment_id: segY } }), 404);
    expectStatus(
      await limited.client.post("/segments", { name: "Mine shared", brand_id: null, rules: rules(listX) }),
      422,
    );
    expectStatus(
      await limited.client.post("/segments", { name: "Y try", brand_id: brandY, rules: rules(listX) }),
      404,
    );
    expectStatus(await limited.client.post("/segments/estimate", { rules: rules(listY) }), 422);
    expectStatus(
      await limited.client.post("/segments", { name: "X seg", brand_id: brandX, rules: rules(listX) }),
      201,
    );
  });
});

describe("database brand keys (composite foreign keys)", () => {
  it("refuse links between an organization's rows and another organization's brand, even for the owner role", async () => {
    const other = await ownerWithOrg(env, "Foreign Org");
    await expect(
      env.owner.query("UPDATE files SET brand_id = $1 WHERE id = $2", [other.defaultBrandId, fileIn.x]),
    ).rejects.toThrow(/foreign key/);
    await expect(
      env.owner.query(
        "INSERT INTO member_brands (organization_id, member_id, brand_id) VALUES ($1, $2, $3)",
        [o.orgId, limited.memberId, other.defaultBrandId],
      ),
    ).rejects.toThrow(/foreign key/);
    await expect(
      env.owner.query("UPDATE audit_logs SET brand_id = $1 WHERE organization_id = $2", [
        other.defaultBrandId,
        o.orgId,
      ]),
    ).rejects.toThrow(/foreign key|permission/);
    await expect(
      env.owner.query(
        "INSERT INTO lists (id, organization_id, brand_id, name) VALUES (gen_random_uuid(), $1, $2, 'Foreign brand')",
        [o.orgId, other.defaultBrandId],
      ),
    ).rejects.toThrow(/foreign key/);
    await expect(
      env.owner.query(
        "INSERT INTO subscription_topics (id, organization_id, brand_id, name) VALUES (gen_random_uuid(), $1, $2, 'Foreign')",
        [o.orgId, other.defaultBrandId],
      ),
    ).rejects.toThrow(/foreign key/);
    await expect(
      env.owner.query(
        "INSERT INTO forms (id, organization_id, brand_id, name, public_key, definition, settings) VALUES (gen_random_uuid(), $1, $2, 'Foreign', 'abcdefghijklmnopqrstuv', '{}', '{}')",
        [o.orgId, other.defaultBrandId],
      ),
    ).rejects.toThrow(/foreign key/);
  });

  it("allow at most one default brand per organization", async () => {
    await expect(
      env.owner.query("UPDATE brands SET is_default = true WHERE id = $1", [brandX]),
    ).rejects.toThrow(/duplicate key|unique/);
  });
});
