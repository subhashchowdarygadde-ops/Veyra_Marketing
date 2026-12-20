import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sortAttention, type AttentionItem } from "../src/modules/home/index.js";
import { addMember, createTestEnv, data, expectStatus, ownerWithOrg, type TestEnv } from "./helpers.js";

/**
 * Home v1 (Phase 3 slice 3d part 3, HOME-01 to HOME-03): needs-attention rules over real data, the
 * KPI strip with the period before, and upcoming campaigns, each limited by permission and brand.
 */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(async () => {
  await env?.close();
});

const rules = (items: AttentionItem[]) => items.map((i) => i.rule);

async function campaign(
  o: Awaited<ReturnType<typeof ownerWithOrg>>,
  name: string,
  brandId = o.defaultBrandId,
) {
  const c = data(await o.client.post("/campaigns", { name, brand_id: brandId }));
  return c.id as string;
}

async function message(
  orgId: string,
  brandId: string,
  status: string,
  createdDaysAgo: number,
  clicked = false,
) {
  await env.owner.query(
    `INSERT INTO messages (id, organization_id, brand_id, category, source_type, to_address, status, idempotency_key,
                           created_at, first_clicked_at)
     VALUES (gen_random_uuid(), $1, $2, 'marketing', 'campaign', 'a@example.test', $3, gen_random_uuid()::text,
             now() - make_interval(days => $4), CASE WHEN $5 THEN now() END)`,
    [orgId, brandId, status, createdDaysAgo, clicked],
  );
}

describe("attention order", () => {
  it("puts critical items first and keeps the rules' order within a severity", () => {
    const item = (key: string, severity: AttentionItem["severity"]): AttentionItem => ({
      key,
      rule: "campaign_failed",
      severity,
      title: key,
      detail: "",
      action: { label: "", href: "" },
    });
    expect(
      sortAttention([
        item("a", "info"),
        item("b", "critical"),
        item("c", "warning"),
        item("d", "critical"),
      ]).map((i) => i.key),
    ).toEqual(["b", "d", "c", "a"]);
  });
});

describe("home", () => {
  it("lists what needs attention from real data, with a link to act on each", async () => {
    const o = await ownerWithOrg(env, "Attention Co");
    // A new organization only needs a sending domain.
    expect(rules(data(await o.client.get("/home/attention")))).toEqual(["no_sending_domain"]);

    expectStatus(await o.client.post("/sending-domains", { domain: "mail.attention-co.com" }), 201);
    const failed = await campaign(o, "Failed one");
    const paused = await campaign(o, "Paused one");
    const review = await campaign(o, "For review");
    const soon = await campaign(o, "Tomorrow morning");
    await env.owner.query(
      "UPDATE campaigns SET status = 'failed', status_reason = 'Provider error' WHERE id = $1",
      [failed],
    );
    await env.owner.query("UPDATE campaigns SET status = 'paused' WHERE id = $1", [paused]);
    await env.owner.query(
      "UPDATE campaigns SET status = 'scheduled', scheduled_at = now() + interval '3 hours', tested_version = NULL WHERE id = $1",
      [soon],
    );
    // Submitted by someone else: the owner can approve it.
    const manager = await addMember(env, o.client, "marketing_manager");
    await env.owner.query(
      "UPDATE campaigns SET status = 'in_review', approval_status = 'pending', submitted_by = (SELECT id FROM users WHERE email = $2) WHERE id = $1",
      [review, manager.email],
    );
    await env.owner.query(
      `INSERT INTO send_reputation_daily (organization_id, day, accepted, bounced_hard)
       VALUES ($1, current_date, 1000, 30)`,
      [o.orgId],
    );

    const items = data<AttentionItem[]>(await o.client.get("/home/attention"));
    expect(rules(items)).toEqual([
      "campaign_failed",
      "reputation_warning",
      "campaign_paused",
      "approval_waiting",
      "campaign_untested",
      "domain_unverified",
    ]);
    expect(items[0]).toMatchObject({
      key: `campaign_failed:${failed}`,
      title: "Failed one failed",
      detail: "Provider error",
      action: { href: `/campaigns/${failed}` },
    });
    expect(items[1]!.detail).toContain("hard bounces at 3%");
    expect(items.find((i) => i.rule === "domain_unverified")!.title).toBe(
      "mail.attention-co.com is not verified",
    );

    // The one who submitted it is not asked to approve it.
    const managerItems = data<AttentionItem[]>(await manager.client.get("/home/attention"));
    expect(rules(managerItems)).not.toContain("approval_waiting");

    // Once the pause is on, it replaces the warning and comes first.
    await env.owner.query(
      "UPDATE sending_policies SET paused_at = now(), pause_reason = 'Hard bounces at 6% over 7 days.' WHERE organization_id = $1",
      [o.orgId],
    );
    const after = data<AttentionItem[]>(await o.client.get("/home/attention"));
    expect(after[0]).toMatchObject({ rule: "sending_paused", severity: "critical" });
    expect(rules(after)).not.toContain("reputation_warning");
  });

  it("warns about failed imports and failing or switched-off webhooks only to those who manage them", async () => {
    const o = await ownerWithOrg(env, "Hooks Co");
    await env.owner.query(
      `WITH f AS (
         INSERT INTO files (id, organization_id, purpose, storage_key, filename, mime_type, size_bytes, status)
         VALUES (gen_random_uuid(), $1, 'import', gen_random_uuid()::text, 'march.csv', 'text/csv', 10, 'uploaded')
         RETURNING id)
       INSERT INTO imports (id, organization_id, file_id, filename, status, columns, mapping, options, error)
       SELECT gen_random_uuid(), $1, f.id, 'march.csv', 'failed', '[]', '{}', '{}', 'The file has no email column' FROM f`,
      [o.orgId],
    );
    await env.owner.query(
      `INSERT INTO webhook_endpoints (id, organization_id, url, event_types, secret_sealed, secret_hint, status,
                                      consecutive_failures, last_failure_at)
       VALUES (gen_random_uuid(), $1, 'https://hooks.example.com/a', '{contact.created}', 'x', 'abcd', 'disabled', 1, now()),
              (gen_random_uuid(), $1, 'https://hooks.example.com/b', '{contact.created}', 'x', 'abcd', 'active', 0, now())`,
      [o.orgId],
    );
    const owner = rules(data(await o.client.get("/home/attention")));
    expect(owner).toEqual(expect.arrayContaining(["webhook_disabled", "webhook_failing"]));
    expect(owner).toContain("import_failed");

    const viewer = await addMember(env, o.client, "viewer");
    const seen = rules(data(await viewer.client.get("/home/attention")));
    expect(seen).not.toContain("webhook_disabled");
    expect(seen).not.toContain("import_failed");
    expect(seen).not.toContain("no_sending_domain");
  });

  it("computes KPIs for the period and the period before", async () => {
    const o = await ownerWithOrg(env, "Numbers Co");
    for (const email of ["k1@example.test", "k2@example.test", "k3@example.test"])
      expectStatus(await o.client.post("/contacts", { email }), 201);
    await env.owner.query(
      "UPDATE contacts SET created_at = now() - interval '10 days' WHERE organization_id = $1 AND primary_email = 'k3@example.test'",
      [o.orgId],
    );
    // This period: 4 sent (3 delivered, 1 clicked) and 1 rejected. Period before: 2 sent, 1 delivered.
    for (const [s, d, c] of [
      ["delivered", 1, true],
      ["delivered", 2, false],
      ["complained", 3, false],
      ["accepted", 1, false],
      ["rejected", 1, false],
      ["delivered", 9, false],
      ["bounced_hard", 10, false],
    ] as const)
      await message(o.orgId, o.defaultBrandId, s, d, c);

    const k = data(await o.client.get("/home/kpis?days=7"));
    const by = Object.fromEntries(k.kpis.map((x: any) => [x.key, x]));
    expect(by.audience).toMatchObject({ value: 3, previous: null });
    expect(by.new_contacts).toMatchObject({ value: 2, previous: 1 });
    expect(by.marketable.value).toBe(0);
    expect(by.sent).toMatchObject({ value: 4, previous: 2 });
    expect(by.delivery_rate.value).toBeCloseTo(0.75);
    expect(by.delivery_rate.previous).toBeCloseTo(0.5);
    expect(by.click_rate.value).toBeCloseTo(1 / 3);
    expect(by.conversions).toMatchObject({ available: false, value: null });
    expect(by.delivery_rate.definition).toContain("Delivered");

    expectStatus(await o.client.get("/home/kpis?days=14"), 422);
  });

  it("shows only campaigns and numbers of the caller's brands and permissions", async () => {
    const o = await ownerWithOrg(env, "Brands Co");
    const other = data(await o.client.post("/brands", { name: "Other brand" }));
    const mine = await campaign(o, "Default brand campaign");
    const theirs = await campaign(o, "Other brand campaign", other.id);
    await env.owner.query(
      "UPDATE campaigns SET status = 'scheduled', scheduled_at = now() + interval '3 days' WHERE id = ANY($1)",
      [[mine, theirs]],
    );
    await message(o.orgId, other.id, "delivered", 1);

    const full = data(await o.client.get("/home/upcoming"));
    expect(full.scheduled.map((c: any) => c.id).sort()).toEqual([mine, theirs].sort());

    const scoped = await addMember(env, o.client, "marketing_manager", {
      brand_access: "selected",
      brand_ids: [o.defaultBrandId],
    });
    const up = data(await scoped.client.get("/home/upcoming"));
    expect(up.scheduled.map((c: any) => c.id)).toEqual([mine]);
    expect(up.scheduled[0]).toMatchObject({ brand_name: expect.any(String) });
    const k = data(await scoped.client.get("/home/kpis?days=30"));
    expect(k.kpis.find((x: any) => x.key === "sent").value).toBe(0);

    // Someone who may not read campaigns or analytics sees neither.
    const editor = await addMember(env, o.client, "content_editor");
    const roles = data<any[]>(await o.client.get("/roles")).find((r) => r.system_key === "content_editor");
    if (!roles.permissions.includes("campaigns.read"))
      expect(data(await editor.client.get("/home/upcoming"))).toEqual({ scheduled: [], in_review: [] });
    if (!roles.permissions.includes("analytics.read"))
      expect(data(await editor.client.get("/home/kpis")).kpis.map((x: any) => x.key)).not.toContain("sent");
  });
});
