import pg from "pg";
import { randomUUID } from "node:crypto";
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
import { testAppUrl } from "./env.js";

/**
 * Tenant isolation (ADR-0003): organization A can never read, change or learn about organization B's
 * data, through any route, and the database refuses it even if application code forgets.
 */
let env: TestEnv;
let a: Awaited<ReturnType<typeof ownerWithOrg>>;
let b: Awaited<ReturnType<typeof ownerWithOrg>>;
const ids: Record<string, string> = {};

beforeAll(async () => {
  env = await createTestEnv({ DNS_TEST_DOMAINS: "true" });
  a = await ownerWithOrg(env, "Tenant A");
  b = await ownerWithOrg(env, "Tenant B");
  // Give B one object of every kind.
  ids.brand = data(await b.client.post("/brands", { name: "B Second" })).id;
  ids.role = data(await b.client.post("/roles", { name: "B Role", permissions: ["content.read"] })).id;
  const viewer = await addMember(env, b.client, "viewer");
  ids.member = viewer.memberId;
  const roles = data<any[]>(await b.client.get("/roles"));
  ids.invitation = data(
    await b.client.post("/invitations", {
      email: "pending.b@example.test",
      role_id: roles[0].id,
      brand_access: "all",
    }),
  ).id;
  ids.apiKey = data(await b.client.post("/api-keys", { name: "B key", permissions: ["content.read"] })).id;
  ids.file = data(
    await b.client.post("/files", {
      filename: "b.txt",
      mime_type: "text/plain",
      size_bytes: 3,
      brand_id: null,
    }),
  ).file.id;
  ids.contact = data(
    await b.client.post("/contacts", { email: "only.b@example.test", first_name: "Bee" }),
  ).id;
  ids.tag = data(await b.client.post("/tags", { name: "B tag" })).id;
  ids.list = data(await b.client.post("/lists", { name: "B list", brand_id: null })).id;
  ids.customField = data(
    await b.client.post("/custom-fields", { key: "b_field", label: "B field", data_type: "text" }),
  ).id;
  ids.view = data(await b.client.post("/contact-views", { name: "B view", filters: {} })).id;
  ids.topic = data(
    await b.client.post("/subscription-topics", { brand_id: b.defaultBrandId, name: "B news" }),
  ).id;
  ids.suppression = data(
    await b.client.post("/suppressions", { channel: "email", identifier: "blocked.b@example.test" }),
  ).id;
  ids.import = data(
    await b.client.post("/imports", {
      file_id: await uploadCsv(b.client, "email\nimported.b@example.test\n"),
    }),
  ).id;
  ids.export = data(await b.client.post("/exports", { filters: {} })).id;
  const dupe = data(await b.client.post("/contacts", { email: "dupe.b@example.test" })).id;
  ids.merge = data(await b.client.post(`/contacts/${ids.contact}/merge`, { contact_ids: [dupe] })).merge_id;
  ids.segment = data(
    await b.client.post("/segments", {
      name: "B segment",
      brand_id: null,
      rules: {
        type: "group",
        match: "all",
        conditions: [{ type: "tag", operator: "has_any", tag_ids: [ids.tag] }],
      },
    }),
  ).id;
  ids.form = data(await b.client.post("/forms", { name: "B form", brand_id: b.defaultBrandId })).id;
  ids.template = data(
    await b.client.post("/email-templates", { name: "B template", brand_id: b.defaultBrandId }),
  ).id;
  const template = data(await b.client.get(`/email-templates/${ids.template}`));
  ids.page = data(await b.client.post("/landing-pages", { name: "B page", brand_id: b.defaultBrandId })).id;
  ids.assetFolder = data(await b.client.post("/asset-folders", { name: "B folder", brand_id: null })).id;
  ids.socialPost = data(
    await b.client.post("/social-posts", {
      brand_id: b.defaultBrandId,
      networks: ["linkedin"],
      body: "B post",
    }),
  ).id;
  ids.textTemplate = data(
    await b.client.post("/text-templates", {
      brand_id: b.defaultBrandId,
      channel: "sms",
      name: "B text",
      body: "Hi. Reply STOP to opt out",
    }),
  ).id;
  await b.client.post(`/text-templates/${ids.textTemplate}/test-send`, { to_phone: "+4915112345678" });
  ids.conversion = data(
    await b.client.post("/conversions", { source: "shop", external_id: "b-order", name: "purchase" }),
  ).id;
  ids.pageDomain = data(await b.client.post("/page-domains", { hostname: "pages.b-org.example" })).id;
  ids.site = data(
    await b.client.post("/tracking-sites", { name: "B site", allowed_origins: ["https://b.example.com"] }),
  ).id;
  ids.savedSection = data(
    await b.client.post("/saved-sections", {
      name: "B section",
      brand_id: b.defaultBrandId,
      section: template.document.sections[0],
    }),
  ).id;
  ids.sendingDomain = data(await b.client.post("/sending-domains", { domain: "tenant-b.test" })).id;
  ids.sender = data(
    await b.client.post("/sender-identities", {
      from_name: "B",
      from_email: "b@tenant-b.test",
      brand_id: null,
    }),
  ).id;
  ids.campaign = data(
    await b.client.post("/campaigns", { name: "B campaign", brand_id: b.defaultBrandId }),
  ).id;
  ids.webhook = data(
    await b.client.post("/webhook-endpoints", {
      url: "https://hooks.tenant-b.example/x",
      event_types: ["*"],
    }),
  ).id;
  ids.journey = data(await b.client.post("/journeys", { name: "B journey", brand_id: b.defaultBrandId })).id;
  const journeyVersion = randomUUID();
  ids.journeyRun = randomUUID();
  await env.owner.query(
    `INSERT INTO journey_versions (id, organization_id, journey_id, number, definition)
     VALUES ($1, $2, $3, 1, '{}'::jsonb)`,
    [journeyVersion, b.orgId, ids.journey],
  );
  await env.owner.query(
    `INSERT INTO journey_runs (id, organization_id, journey_id, version_id, contact_id)
     VALUES ($1, $2, $3, $4, $5)`,
    [ids.journeyRun, b.orgId, ids.journey, journeyVersion, ids.contact],
  );
  ids.webhookDelivery = randomUUID();
  await env.owner.query(
    `INSERT INTO webhook_deliveries (id, organization_id, endpoint_id, event_type, test_body)
     VALUES ($1, $2, $3, 'webhook.test', '{}'::jsonb)`,
    [ids.webhookDelivery, b.orgId, ids.webhook],
  );
  ids.message = randomUUID();
  ids.captured = randomUUID();
  await env.owner.query(
    `INSERT INTO messages (id, organization_id, category, source_type, to_address, idempotency_key)
     VALUES ($1, $2, 'test', 'test', 'x.b@example.test', $3)`,
    [ids.message, b.orgId, `key-${ids.message}`],
  );
  await env.owner.query(
    `INSERT INTO captured_emails (id, organization_id, message_id, from_header, to_address, subject, html, text)
     VALUES ($1, $2, $3, 'b@tenant-b.test', 'x.b@example.test', 'S', '<p>x</p>', 'x')`,
    [ids.captured, b.orgId, ids.message],
  );
});
afterAll(() => env.close());

describe("every route", () => {
  const PUBLIC = new Set([
    "POST /api/v1/auth/signup",
    "POST /api/v1/auth/login",
    "POST /api/v1/auth/logout",
    "POST /api/v1/auth/email/verify",
    "POST /api/v1/auth/password/forgot",
    "POST /api/v1/auth/password/reset",
    "GET /api/v1/invitations/preview/:token",
    // Public forms and the preference centre: anonymous by design (forms module).
    "GET /api/v1/public/forms/:key",
    "GET /api/v1/public/pages/:org/:slug",
    "HEAD /api/v1/public/pages/:org/:slug",
    "POST /api/v1/public/pages/:org/:slug/view",
    "GET /api/v1/public/hosts/:host/pages/:slug",
    "HEAD /api/v1/public/hosts/:host/pages/:slug",
    // Website tracking snippet: a public key and the site's allowed origins (tracking module).
    "POST /api/v1/public/collect/:key",
    "OPTIONS /api/v1/public/collect/:key",
    "OPTIONS /api/v1/public/forms/:key",
    "POST /api/v1/public/forms/:key/submit",
    "OPTIONS /api/v1/public/forms/:key/submit",
    "POST /api/v1/public/double-opt-in",
    "POST /api/v1/public/preferences/view",
    "POST /api/v1/public/preferences",
    // Unsubscribe: reached by a signed token from an email (forms module, consent ledger).
    "POST /api/v1/public/unsubscribe/view",
    "POST /api/v1/public/unsubscribe",
    "POST /api/v1/public/unsubscribe/one-click",
    "GET /api/v1/public/images/:id/:sig",
    // Provider webhooks: verified by the provider's signature, not a session (messaging module).
    "POST /api/v1/public/webhooks/ses",
    "GET /api/v1/public/r/:token",
    "HEAD /api/v1/public/r/:token",
    "GET /api/v1/public/o/:token",
  ]);

  it("needs authentication unless it is explicitly public", async () => {
    const apiRoutes = env.routes.filter((r) => r.url.startsWith("/api/v1/"));
    expect(apiRoutes.length).toBeGreaterThan(40);
    const uuid = "00000000-0000-7000-8000-000000000000";
    for (const r of apiRoutes) {
      if (PUBLIC.has(`${r.method} ${r.url}`)) continue;
      const url = r.url.replace(/:id/g, uuid).replace(/:token/g, "x".repeat(20));
      const res = await env.app.inject({
        method: r.method as "GET",
        url,
        payload: r.method === "GET" || r.method === "DELETE" ? undefined : {},
      });
      expect.soft(res.statusCode, `${r.method} ${r.url}`).toBe(401);
    }
  });

  it("answers 404 for another organization's objects on every :id route", async () => {
    const byPrefix: Record<string, string> = {
      "/api/v1/brands/": ids.brand!,
      "/api/v1/roles/": ids.role!,
      "/api/v1/members/": ids.member!,
      "/api/v1/invitations/": ids.invitation!,
      "/api/v1/api-keys/": ids.apiKey!,
      "/api/v1/files/": ids.file!,
      "/api/v1/me/sessions/": "00000000-0000-7000-8000-000000000000",
      "/api/v1/contacts/": ids.contact!,
      "/api/v1/tags/": ids.tag!,
      "/api/v1/lists/": ids.list!,
      "/api/v1/custom-fields/": ids.customField!,
      "/api/v1/contact-views/": ids.view!,
      "/api/v1/subscription-topics/": ids.topic!,
      "/api/v1/suppressions/": ids.suppression!,
      "/api/v1/imports/": ids.import!,
      "/api/v1/exports/": ids.export!,
      "/api/v1/merges/": ids.merge!,
      "/api/v1/segments/": ids.segment!,
      "/api/v1/forms/": ids.form!,
      "/api/v1/email-templates/": ids.template!,
      "/api/v1/saved-sections/": ids.savedSection!,
      "/api/v1/landing-pages/": ids.page!,
      "/api/v1/tracking-sites/": ids.site!,
      "/api/v1/page-domains/": ids.pageDomain!,
      "/api/v1/social-posts/": ids.socialPost!,
      "/api/v1/text-templates/": ids.textTemplate!,
      "/api/v1/asset-folders/": ids.assetFolder!,
      "/api/v1/assets/": ids.file!,
      "/api/v1/sending-domains/": ids.sendingDomain!,
      "/api/v1/sender-identities/": ids.sender!,
      "/api/v1/messages/": ids.message!,
      "/api/v1/captured-emails/": ids.captured!,
      "/api/v1/campaigns/": ids.campaign!,
      "/api/v1/webhook-endpoints/": ids.webhook!,
      "/api/v1/webhook-deliveries/": ids.webhookDelivery!,
      "/api/v1/journeys/": ids.journey!,
      "/api/v1/journey-runs/": ids.journeyRun!,
    };
    // Bodies that pass validation, so the answer shows what the route does with a foreign id.
    const bodies: Record<string, unknown> = {
      "POST /api/v1/contacts/:id/consent": { channel: "email", status: "opted_out" },
      "POST /api/v1/contacts/:id/merge": { contact_ids: ["00000000-0000-7000-8000-000000000000"] },
      "PATCH /api/v1/segments/:id": { name: "x" },
      "PATCH /api/v1/webhook-endpoints/:id": { description: "x" },
      "PATCH /api/v1/forms/:id": { name: "x" },
      "PATCH /api/v1/email-templates/:id": { name: "x" },
      "PATCH /api/v1/landing-pages/:id": { name: "x" },
      "PATCH /api/v1/tracking-sites/:id": { name: "x" },
      "PATCH /api/v1/asset-folders/:id": { name: "x" },
      "PATCH /api/v1/assets/:id": { name: "x" },
      "PATCH /api/v1/social-posts/:id": { body: "x" },
      "PATCH /api/v1/text-templates/:id": { name: "x" },
      "POST /api/v1/text-templates/:id/test-send": { to_phone: "+4915112345678" },
      "POST /api/v1/social-posts/:id/request-changes": { note: "x" },
      "PATCH /api/v1/sender-identities/:id": { from_name: "x" },
      "POST /api/v1/captured-emails/:id/simulate": { type: "delivered" },
      "POST /api/v1/email-templates/:id/test-send": {
        sender_identity_id: "00000000-0000-7000-8000-000000000000",
        to: ["x@example.test"],
      },
      "POST /api/v1/contacts/:id/preference-link": { brand_id: null },
      "PATCH /api/v1/campaigns/:id": { name: "x" },
      "POST /api/v1/campaigns/:id/test-send": { to: ["x@example.test"] },
      "POST /api/v1/campaigns/:id/reject": { comment: "x" },
      "PATCH /api/v1/journeys/:id": { name: "x" },
      "POST /api/v1/journeys/:id/test-run": { contact_id: "00000000-0000-7000-8000-000000000000" },
    };
    const idRoutes = env.routes.filter((r) => r.url.includes(":id"));
    expect(idRoutes.length).toBeGreaterThan(15);
    for (const r of idRoutes) {
      // Public routes are reached by a key or signature, not by an organization's session.
      if (PUBLIC.has(`${r.method} ${r.url}`)) continue;
      const prefix = Object.keys(byPrefix).find((p) => r.url.startsWith(p));
      expect(prefix, `no fixture for ${r.url}`).toBeDefined();
      const url = r.url
        .replace("/api/v1", "")
        .replace(":id", byPrefix[prefix!]!)
        .replace(":versionId", "00000000-0000-7000-8000-000000000000");
      const body =
        bodies[`${r.method} ${r.url}`] ??
        (r.method === "PATCH"
          ? url.startsWith("/roles")
            ? { name: "x" }
            : url.startsWith("/brands")
              ? { name: "x" }
              : {}
          : r.method === "GET" || r.method === "DELETE"
            ? undefined
            : {});
      const res = await a.client.req(r.method, url, body);
      expect.soft(res.statusCode, `${r.method} ${r.url}: ${res.body}`).toBe(404);
    }
  });

  it("never lists another organization's objects", async () => {
    for (const path of [
      "/brands",
      "/roles",
      "/members",
      "/invitations",
      "/api-keys",
      "/files",
      "/audit-logs",
      "/contacts",
      "/tags",
      "/lists",
      "/custom-fields",
      "/forms",
      "/contact-views",
      "/subscription-topics",
      "/suppressions",
      "/imports",
      "/exports",
      "/segments",
      "/event-definitions",
      "/email-templates",
      "/landing-pages",
      "/tracking-sites",
      "/page-domains",
      "/asset-folders",
      "/assets",
      "/social-posts",
      "/text-templates",
      "/captured-texts",
      "/conversions",
      "/saved-sections",
      "/sending-domains",
      "/sender-identities",
      "/messages",
      "/captured-emails",
      "/campaigns",
      "/journeys",
    ]) {
      const body = JSON.stringify(data(await a.client.get(path)));
      for (const id of Object.values(ids)) expect.soft(body.includes(id), `${path} leaks ${id}`).toBe(false);
      expect.soft(body.includes(b.orgId), `${path} leaks org id`).toBe(false);
    }
  });

  it("an API key works only inside its own organization", async () => {
    const created = data(
      await a.client.post("/api-keys", { name: "A key", permissions: ["content.read", "assets.write"] }),
    );
    const keyClient = new Client(env.app);
    keyClient.bearer = created.secret;
    expect(data<any[]>(await keyClient.get("/brands")).map((x) => x.id)).toEqual([a.defaultBrandId]);
    expectStatus(await keyClient.get(`/brands/${ids.brand}`), 404);
    expectStatus(await keyClient.get(`/files/${ids.file}`), 404);
  });
});

describe("database row-level security", () => {
  let pool: pg.Pool;
  beforeAll(() => {
    pool = new pg.Pool({ connectionString: testAppUrl(), max: 2 });
  });
  afterAll(() => pool.end());

  async function asTenant<T>(orgId: string | null, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      if (orgId) await c.query("SELECT set_config('app.org_id', $1, true)", [orgId]);
      return await fn(c);
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  }

  it("forces RLS with a tenant policy on every table that has organization_id", async () => {
    const { rows } = await env.owner.query(`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
             EXISTS (SELECT 1 FROM pg_policies p WHERE p.tablename = c.relname AND p.policyname = 'tenant_isolation') AS has_policy
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
        AND (EXISTS (SELECT 1 FROM information_schema.columns col WHERE col.table_name = c.relname AND col.column_name = 'organization_id')
             OR c.relname = 'organizations')`);
    expect(rows.length).toBeGreaterThanOrEqual(17);
    for (const r of rows)
      expect
        .soft(r, r.relname)
        .toMatchObject({ relrowsecurity: true, relforcerowsecurity: true, has_policy: true });
  });

  it("locks down every SECURITY DEFINER function (fixed search_path, no PUBLIC execute)", async () => {
    const { rows } = await env.owner.query(`
      SELECT p.proname, p.proconfig, has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.prosecdef`);
    expect(rows.length).toBeGreaterThanOrEqual(20);
    for (const r of rows) {
      expect.soft(r.proconfig ?? [], r.proname).toContain("search_path=public");
      expect.soft(r.public_exec, r.proname).toBe(false);
    }
  });

  it("the application role cannot bypass RLS", async () => {
    const { rows } = await env.owner.query(
      "SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'veyra_marketing_app'",
    );
    expect(rows[0]).toEqual({ rolbypassrls: false, rolsuper: false });
  });

  it("sees nothing without a tenant and only its own rows with one", async () => {
    await asTenant(null, async (c) => {
      for (const t of [
        "organizations",
        "brands",
        "organization_members",
        "roles",
        "audit_logs",
        "files",
        "api_keys",
        "contacts",
        "contact_identifiers",
        "consent_records",
        "suppressions",
        "lists",
        "tags",
      ])
        expect((await c.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n, t).toBe(0);
    });
    await asTenant(a.orgId, async (c) => {
      const orgs = await c.query("SELECT DISTINCT organization_id FROM brands");
      expect(orgs.rows.map((r) => r.organization_id)).toEqual([a.orgId]);
      expect((await c.query("SELECT id FROM organizations")).rows.map((r) => r.id)).toEqual([a.orgId]);
    });
  });

  it("refuses writes into another tenant", async () => {
    await expect(
      asTenant(a.orgId, (c) =>
        c.query(
          "INSERT INTO brands (id, organization_id, name, slug) VALUES (gen_random_uuid(), $1, 'X', 'x')",
          [b.orgId],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    await asTenant(a.orgId, async (c) => {
      const res = await c.query("UPDATE brands SET name = 'pwned' WHERE organization_id = $1", [b.orgId]);
      expect(res.rowCount).toBe(0);
    });
  });

  it("keeps the audit log append-only for the application", async () => {
    await expect(asTenant(a.orgId, (c) => c.query("UPDATE audit_logs SET action = 'x.y'"))).rejects.toThrow(
      /permission denied/,
    );
    await expect(asTenant(a.orgId, (c) => c.query("DELETE FROM audit_logs"))).rejects.toThrow(
      /permission denied/,
    );
  });
});
