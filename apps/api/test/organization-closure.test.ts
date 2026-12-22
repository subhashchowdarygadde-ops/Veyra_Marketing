import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PASSWORD,
  addMember,
  createTestEnv,
  data,
  expectStatus,
  ownerWithOrg,
  uploadCsv,
  type TestEnv,
} from "./helpers.js";

/**
 * Organization closure (launch readiness C3): an owner closes the organization, it stops working at
 * once, an owner can cancel during the grace period, and afterwards every row and stored file of the
 * organization is deleted while other organizations are untouched.
 */
describe("organization closure", () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await createTestEnv();
  });
  afterAll(() => env.close());

  /** Rows of the organization in every table that has an organization_id (as the owner role sees them). */
  async function rowsOf(orgId: string): Promise<Record<string, number>> {
    const { rows: tables } = await env.owner.query<{ relname: string }>(
      `SELECT c.relname FROM pg_class c
       JOIN pg_namespace ns ON ns.oid = c.relnamespace AND ns.nspname = 'public'
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'organization_id' AND NOT a.attisdropped
       WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition AND c.relname <> 'organization_closures'`,
    );
    const out: Record<string, number> = {};
    for (const { relname } of tables) {
      const { rows } = await env.owner.query<{ n: string }>(
        `SELECT count(*) AS n FROM "${relname}" WHERE organization_id = $1`,
        [orgId],
      );
      if (Number(rows[0]!.n) > 0) out[relname] = Number(rows[0]!.n);
    }
    return out;
  }

  it("closes, blocks the organization, can be cancelled, and deletes everything after the grace period", async () => {
    const o = await ownerWithOrg(env, "Closing Co");
    const other = await ownerWithOrg(env, "Staying Co");
    const admin = await addMember(env, o.client, "admin");
    expectStatus(await o.client.post("/contacts", { email: "a@example.test" }), 201);
    expectStatus(await other.client.post("/contacts", { email: "b@example.test" }), 201);
    // Data across modules that reference each other (lists, tags, forms, campaigns, journeys, pages, posts).
    const contact = data(await o.client.post("/contacts", { email: "d@example.test" }));
    expectStatus(await o.client.post(`/contacts/${contact.id}/tags`, { add_names: ["VIP"] }), 200);
    expectStatus(await o.client.post("/lists", { name: "Closing list", brand_id: null }), 201);
    expectStatus(await o.client.post("/forms", { name: "Closing form", brand_id: o.defaultBrandId }), 201);
    expectStatus(
      await o.client.post("/campaigns", { name: "Closing sale", brand_id: o.defaultBrandId }),
      201,
    );
    expectStatus(
      await o.client.post("/journeys", { name: "Closing journey", brand_id: o.defaultBrandId }),
      201,
    );
    expectStatus(
      await o.client.post("/landing-pages", { name: "Closing page", brand_id: o.defaultBrandId }),
      201,
    );
    expectStatus(
      await o.client.post("/social-posts", {
        brand_id: o.defaultBrandId,
        networks: ["linkedin"],
        body: "Hello",
      }),
      201,
    );
    const fileId = await uploadCsv(o.client, "email\nc@example.test\n");
    const { rows: fileRows } = await env.owner.query<{ storage_key: string }>(
      "SELECT storage_key FROM files WHERE id = $1",
      [fileId],
    );
    const stored = join(env.config.STORAGE_LOCAL_DIR, fileRows[0]!.storage_key);
    expect(existsSync(stored)).toBe(true);
    const key = data(await o.client.post("/api-keys", { name: "CI", permissions: ["contacts.read"] }));
    const bearer = { authorization: `Bearer ${key.secret}` };
    expect(
      (await env.app.inject({ method: "GET", url: "/api/v1/contacts", headers: bearer })).statusCode,
    ).toBe(200);

    // Only an owner, with the right password and the organization's address typed to confirm.
    expectStatus(
      await admin.client.post("/organization/closure", { confirm_slug: o.orgSlug, password: PASSWORD }),
      403,
    );
    expectStatus(
      await o.client.post("/organization/closure", {
        confirm_slug: o.orgSlug,
        password: "wrong password here",
      }),
      422,
    );
    expectStatus(
      await o.client.post("/organization/closure", { confirm_slug: "not-it", password: PASSWORD }),
      422,
    );
    const closed = await o.client.post("/organization/closure", {
      confirm_slug: o.orgSlug,
      password: PASSWORD,
    });
    expectStatus(closed, 200);
    expect(data(closed).status).toBe("closed");
    const purgeAfter = new Date(data(closed).closure.purge_after);
    expect(purgeAfter.getTime() - env.clock.now().getTime()).toBe(30 * 86_400_000);

    // Closed: nothing can be read or changed, API keys stop, but members still see the notice.
    expectStatus(await o.client.get("/contacts"), 403);
    expectStatus(await admin.client.get("/contacts"), 403);
    expect(
      (await env.app.inject({ method: "GET", url: "/api/v1/contacts", headers: bearer })).statusCode,
    ).toBe(401);
    expect(data(await admin.client.get("/organization/closure")).status).toBe("closed");
    expect(data(await o.client.get("/organization")).status).toBe("closed");
    const listed = data<any[]>(await o.client.get("/me/organizations")).find(
      (m) => m.organization_id === o.orgId,
    );
    expect(listed.organization_status).toBe("closed");
    // Not due yet: the sweep deletes nothing.
    expect(await env.services.closures.purgeDue((id) => env.services.files.purgeOrganization(id))).toEqual(
      [],
    );

    // An owner can cancel: everything works again.
    expectStatus(await admin.client.delete("/organization/closure"), 403);
    expect(data(await o.client.delete("/organization/closure")).status).toBe("active");
    expectStatus(await o.client.get("/contacts"), 200);
    expectStatus(await o.client.delete("/organization/closure"), 409);

    // Closed again; after the grace period the sweep deletes files and every row.
    expectStatus(
      await o.client.post("/organization/closure", { confirm_slug: o.orgSlug, password: PASSWORD }),
      200,
    );
    expect(Object.keys(await rowsOf(o.orgId)).length).toBeGreaterThan(5);
    env.clock.advance(31 * 86_400_000);
    const deleted = await env.services.closures.purgeDue((id) => env.services.files.purgeOrganization(id));
    expect(deleted).toEqual([o.orgId]);
    expect(await rowsOf(o.orgId)).toEqual({});
    expect(existsSync(stored)).toBe(false);
    const { rows: orgs } = await env.owner.query("SELECT id FROM organizations WHERE id = $1", [o.orgId]);
    expect(orgs).toHaveLength(0);
    const { rows: record } = await env.owner.query<{
      purged_at: Date;
      deleted_files: number;
      requested_by: string;
    }>(
      "SELECT purged_at, deleted_files, requested_by FROM organization_closures WHERE organization_id = $1",
      [o.orgId],
    );
    expect(record[0]!.purged_at).not.toBeNull();
    expect(record[0]!.deleted_files).toBe(1);
    // Running again does nothing.
    expect(await env.services.closures.purgeDue((id) => env.services.files.purgeOrganization(id))).toEqual(
      [],
    );

    // The people keep their accounts; the other organization is untouched.
    const { rows: users } = await env.owner.query("SELECT id FROM users WHERE id = ANY($1)", [
      [o.userId, admin.userId],
    ]);
    expect(users).toHaveLength(2);
    expect((await rowsOf(other.orgId)).contacts).toBe(1);
  });

  it("refuses to delete an organization that is not closed or not due", async () => {
    const o = await ownerWithOrg(env, "Not Due");
    await expect(
      env.owner.query("SELECT app_purge_organization($1, now() + interval '100 days')", [o.orgId]),
    ).rejects.toThrow(/not due for deletion/);
  });
});
