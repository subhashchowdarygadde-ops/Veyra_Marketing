import { LEGAL_VERSIONS } from "../src/shared/legal.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  Client,
  ORG,
  PASSWORD,
  addMember,
  createTestEnv,
  data,
  expectStatus,
  lastEmail,
  ownerWithOrg,
  signUp,
  tokenFrom,
  type TestEnv,
} from "./helpers.js";

let env: TestEnv;
beforeAll(async () => (env = await createTestEnv()));
afterAll(() => env.close());

describe("onboarding", () => {
  it("creates the organization with a default brand, system roles, the owner, entitlements and events in one step", async () => {
    const o = await ownerWithOrg(env, "Nordlicht Studio");
    const org = data(await o.client.get("/organization"));
    expect(org).toMatchObject({
      display_name: "Nordlicht Studio",
      country: "DE",
      currency: "EUR",
      time_zone: "Europe/Berlin",
      data_region: "ap-south-1",
      plan_code: "trial",
    });

    const brands = data<any[]>(await o.client.get("/brands"));
    expect(brands).toHaveLength(1);
    expect(brands[0]).toMatchObject({ id: o.defaultBrandId, name: "Nordlicht Studio", is_default: true });

    const roles = data<any[]>(await o.client.get("/roles"));
    expect(
      roles
        .map((r) => r.system_key)
        .filter(Boolean)
        .sort(),
    ).toEqual([
      "admin",
      "analyst",
      "campaign_manager",
      "content_editor",
      "marketing_manager",
      "owner",
      "viewer",
    ]);
    const members = data<any[]>(await o.client.get("/members"));
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ role_key: "owner", brand_access: "all", email: o.email });

    const { rows: events } = await env.owner.query(
      "SELECT event_type AS type, payload FROM outbox_events WHERE organization_id = $1 ORDER BY occurred_at, type",
      [o.orgId],
    );
    expect(events.map((e) => e.type).sort()).toEqual(["brand.created", "organization.created"]);
    const created = events.find((e) => e.type === "organization.created")!;
    expect(created.payload).toMatchObject({
      organization_id: o.orgId,
      default_brand_id: o.defaultBrandId,
      data_region: "ap-south-1",
    });

    const { rows: audits } = await env.owner.query(
      "SELECT action FROM audit_logs WHERE organization_id = $1",
      [o.orgId],
    );
    expect(audits.map((a) => a.action).sort()).toEqual(["brand.created", "organization.created"]);

    const orgs = data<any[]>(await o.client.get("/me/organizations"));
    expect(orgs).toEqual([expect.objectContaining({ organization_id: o.orgId, active: true })]);
  });

  it("requires explicit country, locale, time zone and currency, validated against global standards", async () => {
    const { client } = await signUp(env);
    expectStatus(await client.post("/organizations", { display_name: "No settings" }), 422);
    const bad = await client.post("/organizations", {
      display_name: "Bad",
      country: "XX",
      default_locale: "??",
      time_zone: "Mars/Base",
      currency: "ABC",
      accept_dpa: true,
    });
    expectStatus(bad, 422);
    expect(
      bad
        .json()
        .error.details.map((d: any) => d.field)
        .sort(),
    ).toEqual(["country", "currency", "default_locale", "time_zone"]);
  });

  it("records the creator's acceptance of the Data Processing Agreement, and requires it", async () => {
    const { client } = await signUp(env);
    const { accept_dpa: _a, ...withoutDpa } = ORG;
    expectStatus(await client.post("/organizations", { display_name: "No DPA", ...withoutDpa }), 422);
    const o = await ownerWithOrg(env, "Agreement Co");
    const { rows } = await env.owner.query(
      "SELECT document, version, accepted_by FROM organization_agreements WHERE organization_id = $1",
      [o.orgId],
    );
    expect(rows).toEqual([{ document: "dpa", version: LEGAL_VERSIONS.dpa, accepted_by: o.userId }]);
  });

  it("asks owners and admins to accept a new version of the Data Processing Agreement", async () => {
    const o = await ownerWithOrg(env, "New DPA Co");
    expect(data(await o.client.get("/organization")).dpa_pending).toBe(false);
    await env.owner.query("UPDATE organization_agreements SET version = 'older' WHERE organization_id = $1", [
      o.orgId,
    ]);
    expect(data(await o.client.get("/organization")).dpa_pending).toBe(true);
    const viewer = await addMember(env, o.client, "viewer");
    expectStatus(await viewer.client.post("/organization/agreements", { document: "dpa" }), 403);
    const accepted = await o.client.post("/organization/agreements", { document: "dpa" });
    expectStatus(accepted, 200);
    expect(data(accepted).dpa_pending).toBe(false);
    const { rows } = await env.owner.query(
      "SELECT count(*)::int AS n FROM audit_logs WHERE organization_id = $1 AND action = 'organization.dpa_accepted'",
      [o.orgId],
    );
    expect(rows[0].n).toBe(1);
  });

  it("gives organizations unique slugs", async () => {
    const a = await ownerWithOrg(env, "Same Name");
    const b = await ownerWithOrg(env, "Same Name");
    expect(data(await a.client.get("/organization")).slug).not.toBe(
      data(await b.client.get("/organization")).slug,
    );
  });

  it("lets a member of several organizations switch, but not into one they don't belong to", async () => {
    const a = await ownerWithOrg(env, "Org A");
    const second = await a.client.post("/organizations", { display_name: "Org B", ...ORG });
    expectStatus(second, 201);
    expect(data(await a.client.get("/organization")).display_name).toBe("Org B");
    expectStatus(await a.client.post("/session/organization", { organization_id: a.orgId }), 200);
    expect(data(await a.client.get("/organization")).display_name).toBe("Org A");
    const stranger = await ownerWithOrg(env, "Stranger");
    expectStatus(await a.client.post("/session/organization", { organization_id: stranger.orgId }), 404);
  });

  it("asks a signed-in user without an organization to create or choose one", async () => {
    const { client } = await signUp(env);
    const res = await client.get("/brands");
    expectStatus(res, 403);
  });
});

describe("organization settings", () => {
  it("lets owners edit settings and refuses roles without org.settings.manage", async () => {
    const o = await ownerWithOrg(env);
    const updated = await o.client.patch("/organization", {
      time_zone: "Asia/Kolkata",
      currency: "INR",
      postal_address: { lines: ["MG Road 1"], city: "Bengaluru", country: "IN" },
    });
    expectStatus(updated, 200);
    expect(data(updated)).toMatchObject({ time_zone: "Asia/Kolkata", currency: "INR" });
    const viewer = await addMember(env, o.client, "viewer");
    expectStatus(await viewer.client.patch("/organization", { currency: "USD" }), 403);
  });
});

describe("brands", () => {
  it("creates, renames, archives, restores and switches the default brand", async () => {
    const o = await ownerWithOrg(env);
    const created = await o.client.post("/brands", {
      name: "Second Brand",
      legal_footer_text: "Second Brand Ltd",
    });
    expectStatus(created, 201);
    const brand = data(created);
    expect(brand).toMatchObject({ name: "Second Brand", slug: "second-brand", is_default: false });

    expectStatus(await o.client.post("/brands", { name: "Second Brand" }), 409);
    expectStatus(await o.client.patch(`/brands/${brand.id}`, { name: "Renamed" }), 200);

    expectStatus(await o.client.post(`/brands/${o.defaultBrandId}/archive`), 409);
    expectStatus(await o.client.post(`/brands/${brand.id}/archive`), 200);
    expect(data<any[]>(await o.client.get("/brands")).map((b) => b.id)).toEqual([o.defaultBrandId]);
    expect(data<any[]>(await o.client.get("/brands?include_archived=true"))).toHaveLength(2);
    expectStatus(await o.client.patch(`/brands/${brand.id}`, { name: "Edit archived" }), 409);
    expectStatus(await o.client.post(`/brands/${brand.id}/make-default`), 409);
    expectStatus(await o.client.post(`/brands/${brand.id}/restore`), 200);

    expectStatus(await o.client.post(`/brands/${brand.id}/make-default`), 200);
    const brands = data<any[]>(await o.client.get("/brands"));
    expect(brands.filter((b) => b.is_default).map((b) => b.id)).toEqual([brand.id]);
  });

  it("enforces the plan's brand limit with 402", async () => {
    const o = await ownerWithOrg(env);
    await env.owner.query(
      `UPDATE entitlements SET plan_code = 'free', limits = jsonb_set(limits, '{brands}', '1') WHERE organization_id = $1`,
      [o.orgId],
    );
    const res = await o.client.post("/brands", { name: "Over the limit" });
    expectStatus(res, 402);
    expect(res.json().error.code).toBe("limit_exceeded");
  });

  it("only lets all-brand members with brands.manage create brands", async () => {
    const o = await ownerWithOrg(env);
    const manager = await addMember(env, o.client, "marketing_manager");
    expectStatus(await manager.client.post("/brands", { name: "Nope" }), 403);
    const admin = await addMember(env, o.client, "admin");
    expectStatus(await admin.client.post("/brands", { name: "Admin Brand" }), 201);
  });
});

describe("members and invitations", () => {
  it("invites by email; only the invited, verified email can accept, and only once", async () => {
    const o = await ownerWithOrg(env);
    const roles = data<any[]>(await o.client.get("/roles"));
    const editor = roles.find((r) => r.system_key === "content_editor");
    const invitee = await signUp(env);
    const wrongUser = await signUp(env);
    expectStatus(
      await o.client.post("/invitations", { email: invitee.email, role_id: editor.id, brand_access: "all" }),
      201,
    );
    expectStatus(
      await o.client.post("/invitations", { email: invitee.email, role_id: editor.id, brand_access: "all" }),
      409,
    );
    const token = tokenFrom(await lastEmail(env, invitee.email, "invitation"));
    const preview = data(await wrongUser.client.get(`/invitations/preview/${token}`));
    expect(preview.organization_name).toBe("Acme GmbH");
    expectStatus(await wrongUser.client.post("/invitations/accept", { token }), 403);
    expectStatus(await invitee.client.post("/invitations/accept", { token }), 200);
    expectStatus(await invitee.client.post("/invitations/accept", { token }), 422);
    expect(data<any[]>(await o.client.get("/members"))).toHaveLength(2);
    // The new member's session switched to the organization.
    expect(data(await invitee.client.get("/organization")).id).toBe(o.orgId);
  });

  it("expires and revokes invitations", async () => {
    const o = await ownerWithOrg(env);
    const roles = data<any[]>(await o.client.get("/roles"));
    const viewer = roles.find((r) => r.system_key === "viewer");
    const a = await signUp(env);
    const b = await signUp(env);
    const inv = data(
      await o.client.post("/invitations", { email: a.email, role_id: viewer.id, brand_access: "all" }),
    );
    const tokenA = tokenFrom(await lastEmail(env, a.email, "invitation"));
    expectStatus(await o.client.delete(`/invitations/${inv.id}`), 204);
    expectStatus(await a.client.post("/invitations/accept", { token: tokenA }), 422);
    await o.client.post("/invitations", { email: b.email, role_id: viewer.id, brand_access: "all" });
    const tokenB = tokenFrom(await lastEmail(env, b.email, "invitation"));
    env.clock.advance(73 * 3600_000);
    const fresh = new Client(env.app);
    expectStatus(await fresh.post("/auth/login", { email: b.email, password: PASSWORD }), 200);
    expectStatus(await fresh.post("/invitations/accept", { token: tokenB }), 422);
  });

  it("keeps an active owner, stops self-changes, and disabled members lose access", async () => {
    const o = await ownerWithOrg(env);
    const me = data<any[]>(await o.client.get("/members"))[0];
    const roles = data<any[]>(await o.client.get("/roles"));
    const viewerRole = roles.find((r) => r.system_key === "viewer");
    expectStatus(await o.client.patch(`/members/${me.id}`, { role_id: viewerRole.id }), 403);
    const admin = await addMember(env, o.client, "admin");
    expectStatus(await admin.client.patch(`/members/${me.id}`, { role_id: viewerRole.id }), 403);
    const viewer = await addMember(env, o.client, "viewer");
    expectStatus(await viewer.client.get("/brands"), 200);
    expectStatus(await o.client.post(`/members/${viewer.memberId}/disable`), 204);
    expectStatus(await viewer.client.get("/brands"), 403);
    expectStatus(await o.client.post(`/members/${viewer.memberId}/enable`), 204);
    expectStatus(await viewer.client.get("/brands"), 200);
  });

  it("refuses brand-limited access for owners and admins", async () => {
    const o = await ownerWithOrg(env);
    const roles = data<any[]>(await o.client.get("/roles"));
    const adminRole = roles.find((r) => r.system_key === "admin");
    const invitee = await signUp(env);
    const res = await o.client.post("/invitations", {
      email: invitee.email,
      role_id: adminRole.id,
      brand_access: "selected",
      brand_ids: [o.defaultBrandId],
    });
    expectStatus(res, 422);
  });
});

describe("custom roles", () => {
  it("creates roles from the catalogue and never beyond the creator's own permissions", async () => {
    const o = await ownerWithOrg(env);
    const catalogue = data<any[]>(await o.client.get("/permissions"));
    expect(catalogue.some((p) => p.code === "brands.manage")).toBe(true);
    const created = await o.client.post("/roles", {
      name: "Asset Librarian",
      permissions: ["content.read", "assets.write"],
    });
    expectStatus(created, 201);
    expectStatus(await o.client.post("/roles", { name: "Bad", permissions: ["made.up"] }), 422);

    // An admin given org.roles.manage cannot mint a role above a manager's level via a lower member.
    const manager = await addMember(env, o.client, "marketing_manager");
    expectStatus(
      await manager.client.post("/roles", { name: "Escalate", permissions: ["content.read"] }),
      403,
    );

    const roleId = data(created).id;
    expectStatus(await o.client.patch(`/roles/${roleId}`, { permissions: ["content.read"] }), 200);
    const systemRole = data<any[]>(await o.client.get("/roles")).find((r) => r.system_key === "viewer");
    expectStatus(await o.client.patch(`/roles/${systemRole.id}`, { name: "Hacked" }), 409);
    expectStatus(await o.client.delete(`/roles/${systemRole.id}`), 409);
    expectStatus(await o.client.delete(`/roles/${roleId}`), 204);
  });

  it("a member with org.roles.manage but limited permissions cannot grant what they lack", async () => {
    const o = await ownerWithOrg(env);
    const delegate = await o.client.post("/roles", {
      name: "Role Delegate",
      permissions: ["org.roles.manage", "content.read"],
    });
    const invitee = await signUp(env);
    await o.client.post("/invitations", {
      email: invitee.email,
      role_id: data(delegate).id,
      brand_access: "all",
    });
    await invitee.client.post("/invitations/accept", {
      token: tokenFrom(await lastEmail(env, invitee.email, "invitation")),
    });
    expectStatus(
      await invitee.client.post("/roles", { name: "Bigger", permissions: ["brands.manage"] }),
      403,
    );
    expectStatus(await invitee.client.post("/roles", { name: "Same", permissions: ["content.read"] }), 201);
  });
});
