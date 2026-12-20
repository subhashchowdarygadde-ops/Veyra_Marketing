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

let env: TestEnv;
beforeAll(async () => (env = await createTestEnv()));
afterAll(() => env.close());

describe("API keys", () => {
  it("shows the secret once, stores only its hash, and authenticates with Bearer", async () => {
    const o = await ownerWithOrg(env);
    const res = await o.client.post("/api-keys", { name: "CI", permissions: ["content.read"] });
    expectStatus(res, 201);
    expect(res.headers["cache-control"]).toBe("no-store");
    const key = data(res);
    expect(key.secret).toMatch(/^vmk_[A-Za-z0-9]{8}_[A-Za-z0-9_-]{40,}$/);
    const listed = data<any[]>(await o.client.get("/api-keys"));
    expect(JSON.stringify(listed)).not.toContain(key.secret);
    const { rows } = await env.owner.query("SELECT key_hash FROM api_keys WHERE id = $1", [key.id]);
    expect(rows[0].key_hash.length).toBe(32);

    const c = new Client(env.app);
    c.bearer = key.secret;
    expectStatus(await c.get("/files"), 200);
    expectStatus(
      await c.post("/files", { filename: "a.txt", mime_type: "text/plain", size_bytes: 1, brand_id: null }),
      403,
    );
    // Keys are for the organization API, not for user-only endpoints.
    expectStatus(await c.get("/me"), 403);
    // No CSRF for API keys (no cookies involved).
    const last = data<any[]>(await o.client.get("/api-keys"))[0];
    expect(last.last_used_at).not.toBeNull();
  });

  it("refuses unknown, malformed, revoked and expired keys with 401", async () => {
    const o = await ownerWithOrg(env);
    const c = new Client(env.app);
    c.bearer = "vmk_nope_nope";
    expectStatus(await c.get("/brands"), 401);
    expectStatus(
      await env.app.inject({ method: "GET", url: "/api/v1/brands", headers: { authorization: "Basic abc" } }),
      401,
    );

    const revoked = data(await o.client.post("/api-keys", { name: "R", permissions: ["content.read"] }));
    c.bearer = revoked.secret;
    expectStatus(await c.get("/brands"), 200);
    expectStatus(await o.client.delete(`/api-keys/${revoked.id}`), 204);
    expectStatus(await c.get("/brands"), 401);

    const expiring = data(
      await o.client.post("/api-keys", {
        name: "E",
        permissions: ["content.read"],
        expires_at: new Date(env.clock.now().getTime() + 3600_000).toISOString(),
      }),
    );
    c.bearer = expiring.secret;
    expectStatus(await c.get("/brands"), 200);
    env.clock.advance(2 * 3600_000);
    expectStatus(await c.get("/brands"), 401);
  });

  it("never grants more than the creator holds, nor permissions that are not available yet", async () => {
    const o = await ownerWithOrg(env);
    const bad = await o.client.post("/api-keys", { name: "Future", permissions: ["social.accounts.manage"] });
    expectStatus(bad, 422);
    expect(bad.json().error.details[0].code).toBe("unknown_permission");
    const viewer = await addMember(env, o.client, "viewer");
    expectStatus(await viewer.client.post("/api-keys", { name: "V", permissions: ["content.read"] }), 403);
  });

  it("records key creation and revocation in the audit log without the secret", async () => {
    const o = await ownerWithOrg(env);
    const key = data(await o.client.post("/api-keys", { name: "Audited", permissions: ["content.read"] }));
    await o.client.delete(`/api-keys/${key.id}`);
    const entries = data<any[]>(await o.client.get(`/audit-logs?subject_id=${key.id}`));
    expect(entries.map((e) => e.action).sort()).toEqual(["api_key.created", "api_key.revoked"]);
    expect(JSON.stringify(entries)).not.toContain(key.secret);
  });
});

describe("files", () => {
  it("uploads through create, content and complete, then downloads", async () => {
    const o = await ownerWithOrg(env);
    const created = data(
      await o.client.post("/files", {
        filename: "Ünïcode report.csv",
        mime_type: "text/csv",
        size_bytes: 11,
        brand_id: o.defaultBrandId,
      }),
    );
    expect(created.upload).toMatchObject({ method: "PUT" });
    expect(created.file.status).toBe("pending");
    expectStatus(await o.client.post(`/files/${created.file.id}/complete`), 409);
    expectStatus(
      await o.client.req("PUT", `/files/${created.file.id}/content`, "a,b\n1,2\n3,4", {
        "content-type": "text/csv",
      }),
      204,
    );
    const done = await o.client.post(`/files/${created.file.id}/complete`);
    expectStatus(done, 200);
    expect(data(done).status).toBe("uploaded");
    const content = await o.client.get(`/files/${created.file.id}/content`);
    expect(content.body).toBe("a,b\n1,2\n3,4");
    expect(content.headers["content-disposition"]).toContain(
      "filename*=UTF-8''%C3%9Cn%C3%AFcode%20report.csv",
    );
    expect(data(await o.client.get(`/files/${created.file.id}/download`)).url).toContain(
      `/files/${created.file.id}/content`,
    );
    expectStatus(await o.client.delete(`/files/${created.file.id}`), 204);
    expectStatus(await o.client.get(`/files/${created.file.id}`), 404);
  });

  it("refuses unsupported types, oversized files and bodies larger than declared", async () => {
    const o = await ownerWithOrg(env);
    expectStatus(
      await o.client.post("/files", {
        filename: "x.svg",
        mime_type: "image/svg+xml",
        size_bytes: 10,
        brand_id: null,
      }),
      422,
    );
    expectStatus(
      await o.client.post("/files", {
        filename: "x.html",
        mime_type: "text/html",
        size_bytes: 10,
        brand_id: null,
      }),
      422,
    );
    expectStatus(
      await o.client.post("/files", {
        filename: "big.pdf",
        mime_type: "application/pdf",
        size_bytes: 26 * 1024 * 1024,
        brand_id: null,
      }),
      422,
    );
    // Contact import CSVs have their own, higher limit (100 MB by default).
    const importFile = (size: number) =>
      o.client.post("/files", {
        filename: "contacts.csv",
        mime_type: "text/csv",
        size_bytes: size,
        brand_id: null,
        purpose: "import",
      });
    expectStatus(await importFile(60 * 1024 * 1024), 201);
    const tooBig = await importFile(101 * 1024 * 1024);
    expectStatus(tooBig, 422);
    expect(JSON.stringify(tooBig.body)).toContain("Files can be up to 100 MB");
    expectStatus(
      await o.client.post("/files", {
        filename: "../etc/passwd",
        mime_type: "text/plain",
        size_bytes: 1,
        brand_id: null,
      }),
      422,
    );
    const f = data(
      await o.client.post("/files", {
        filename: "small.txt",
        mime_type: "text/plain",
        size_bytes: 3,
        brand_id: null,
      }),
    );
    expectStatus(
      await o.client.req("PUT", `/files/${f.file.id}/content`, "too long", { "content-type": "text/plain" }),
      422,
    );
    expectStatus(await o.client.post(`/files/${f.file.id}/complete`), 409);
  });

  it("paginates with a cursor", async () => {
    const o = await ownerWithOrg(env);
    for (let i = 0; i < 3; i++) {
      const f = data(
        await o.client.post("/files", {
          filename: `f${i}.txt`,
          mime_type: "text/plain",
          size_bytes: 1,
          brand_id: null,
        }),
      );
      await o.client.req("PUT", `/files/${f.file.id}/content`, "x", { "content-type": "text/plain" });
      await o.client.post(`/files/${f.file.id}/complete`);
    }
    const page1 = (await o.client.get("/files?limit=2")).json();
    expect(page1.data).toHaveLength(2);
    expect(page1.meta.next_cursor).toBeTruthy();
    const page2 = (await o.client.get(`/files?limit=2&cursor=${page1.meta.next_cursor}`)).json();
    expect(page2.data).toHaveLength(1);
    expect(page2.meta.next_cursor).toBeNull();
    expectStatus(await o.client.get("/files?cursor=garbage"), 422);
  });
});

describe("usage and entitlements", () => {
  it("reports plan, limits and current usage", async () => {
    const o = await ownerWithOrg(env);
    await o.client.post("/brands", { name: "Second" });
    const usage = data(await o.client.get("/usage"));
    expect(usage).toMatchObject({
      plan_code: "trial",
      plan_name: "Trial",
      usage: { brands: 2, members: 1, api_keys: 0, storage_bytes: 0 },
    });
    expect(usage.limits.brands).toBe(10);
  });

  it("enforces the member limit on invitations with 402", async () => {
    const o = await ownerWithOrg(env);
    await env.owner.query(
      `UPDATE entitlements SET limits = jsonb_set(limits, '{members}', '1') WHERE organization_id = $1`,
      [o.orgId],
    );
    const roles = data<any[]>(await o.client.get("/roles"));
    const res = await o.client.post("/invitations", {
      email: "limit@example.test",
      role_id: roles.find((r) => r.system_key === "viewer").id,
      brand_access: "all",
    });
    expectStatus(res, 402);
  });
});

describe("audit log", () => {
  it("needs org.audit.read and filters by action", async () => {
    const o = await ownerWithOrg(env);
    const viewer = await addMember(env, o.client, "viewer");
    expectStatus(await viewer.client.get("/audit-logs"), 403);
    const entries = data<any[]>(await o.client.get("/audit-logs?action=organization.created"));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ actor_type: "user", subject_id: o.orgId, actor_name: "Test User" });
  });
});

describe("HTTP hardening", () => {
  it("sends security headers and the standard error envelope", async () => {
    const res = await env.app.inject({ method: "GET", url: "/api/v1/does-not-exist" });
    expect(res.statusCode).toBe(401);
    const live = await env.app.inject({ method: "GET", url: "/health/live" });
    expect(live.statusCode).toBe(200);
    expect(live.headers["x-content-type-options"]).toBe("nosniff");
    expect(live.headers["content-security-policy"]).toContain("default-src 'none'");
    expect((await env.app.inject({ method: "GET", url: "/health/ready" })).json()).toEqual({
      status: "ok",
      cell: "test",
    });
    const o = await ownerWithOrg(env);
    const err = (await o.client.get("/brands/not-a-uuid")).json();
    expect(err.error).toMatchObject({ code: "validation_failed", request_id: expect.any(String) });
    expect(err.error.details[0].field).toBeTruthy();
    expect((await o.client.get("/nope")).statusCode).toBe(404);
  });

  it("rate-limits sign-in attempts", async () => {
    const strict = await createTestEnv({ AUTH_RATE_LIMIT_PER_MINUTE: "3" });
    try {
      const c = new Client(strict.app);
      const codes = [];
      for (let i = 0; i < 5; i++)
        codes.push(
          (await c.post("/auth/login", { email: "x@example.test", password: "whatever 12345" })).statusCode,
        );
      expect(codes.slice(0, 3)).toEqual([401, 401, 401]);
      expect(codes.slice(3)).toEqual([429, 429]);
    } finally {
      await strict.close();
    }
  });
});
