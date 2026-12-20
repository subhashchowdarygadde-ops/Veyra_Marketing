import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addMember, createTestEnv, data, expectStatus, ownerWithOrg, type TestEnv } from "./helpers.js";

/** Analytics overview and marketing health (Phase 7). Messages are written directly for exact counts. */
let env: TestEnv;
let o: Awaited<ReturnType<typeof ownerWithOrg>>;
let campaignId: string;
let otherBrand: string;

async function message(opts: {
  brand: string;
  status: string;
  daysAgo: number;
  source?: { type: "campaign" | "journey"; id: string };
  category?: string;
  opened?: boolean;
  clicked?: boolean;
  unsubscribed?: boolean;
}) {
  const id = randomUUID();
  const at = new Date(env.clock.now().getTime() - opts.daysAgo * 86_400_000);
  await env.owner.query(
    `INSERT INTO messages (id, organization_id, brand_id, category, source_type, source_id, to_address, status,
       idempotency_key, created_at, first_opened_at, first_clicked_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      id,
      o.orgId,
      opts.brand,
      opts.category ?? "marketing",
      opts.source?.type ?? "campaign",
      opts.source?.id ?? campaignId,
      `r${id.slice(0, 8)}@example.test`,
      opts.status,
      id,
      at,
      opts.opened ? at : null,
      opts.clicked ? at : null,
    ],
  );
  if (opts.unsubscribed)
    await env.owner.query(
      `INSERT INTO message_events (id, organization_id, message_id, type, data, occurred_at)
       VALUES ($1, $2, $3, 'unsubscribed', '{}', $4)`,
      [randomUUID(), o.orgId, id, at],
    );
}

beforeAll(async () => {
  env = await createTestEnv();
  o = await ownerWithOrg(env, "Analytics Co");
  campaignId = data(
    await o.client.post("/campaigns", { name: "Monsoon sale", brand_id: o.defaultBrandId }),
  ).id;
  otherBrand = data(await o.client.post("/brands", { name: "Other" })).id;
  for (let i = 0; i < 6; i++)
    await message({
      brand: o.defaultBrandId,
      status: "delivered",
      daysAgo: 1,
      opened: i < 3,
      clicked: i < 2,
    });
  await message({ brand: o.defaultBrandId, status: "delivered", daysAgo: 2, unsubscribed: true });
  await message({ brand: o.defaultBrandId, status: "bounced_hard", daysAgo: 2 });
  await message({ brand: o.defaultBrandId, status: "complained", daysAgo: 3 });
  await message({ brand: o.defaultBrandId, status: "delivered", daysAgo: 1, category: "test" });
  await message({ brand: o.defaultBrandId, status: "queued", daysAgo: 1 });
  await message({
    brand: otherBrand,
    status: "delivered",
    daysAgo: 1,
    source: { type: "journey", id: randomUUID() },
  });
  // The period before: 2 delivered.
  await message({ brand: o.defaultBrandId, status: "delivered", daysAgo: 10 });
  await message({ brand: o.defaultBrandId, status: "delivered", daysAgo: 12 });
});
afterAll(() => env.close());

describe("analytics", () => {
  it("counts marketing email for the period and the one before, by day and by source", async () => {
    const r = data(await o.client.get("/analytics/overview?days=7"));
    expect(r.email.current).toEqual({
      sent: 10,
      delivered: 9,
      opened: 3,
      clicked: 2,
      unsubscribed: 1,
      bounced: 1,
      complained: 1,
    });
    expect(r.email.previous).toMatchObject({ sent: 2, delivered: 2 });
    expect(r.by_day.reduce((s: number, d: any) => s + d.sent, 0)).toBe(10);
    expect(r.campaigns[0]).toMatchObject({ id: campaignId, name: "Monsoon sale", sent: 9, clicked: 2 });
    expect(r.journeys[0]).toMatchObject({ name: "Deleted", sent: 1 });
    expect(r.definitions.opened).toMatch(/lower bound/);

    const brand = data(await o.client.get(`/analytics/overview?days=7&brand_id=${otherBrand}`));
    expect(brand.email.current.sent).toBe(1);
  });

  it("shows members only their brands' messages, and needs analytics.read", async () => {
    const limited = await addMember(env, o.client, "analyst", {
      brand_access: "selected",
      brand_ids: [otherBrand],
    });
    expect(data(await limited.client.get("/analytics/overview?days=7")).email.current.sent).toBe(1);
    expectStatus(await limited.client.get(`/analytics/overview?brand_id=${o.defaultBrandId}`), 404);
    const editor = await addMember(env, o.client, "content_editor");
    expectStatus(await editor.client.get("/analytics/overview"), 403);
  });

  it("rates health only with enough data", async () => {
    const h = data(await o.client.get("/analytics/health"));
    expect(h.signs).toHaveLength(6);
    expect(h.signs.find((s: any) => s.key === "bounces").status).toBe("not_enough_data");
    expect(h.score).toBeNull();

    for (let i = 0; i < 100; i++)
      await message({ brand: o.defaultBrandId, status: "delivered", daysAgo: 5, opened: i % 4 === 0 });
    const after = data(await o.client.get("/analytics/health"));
    const by = Object.fromEntries(after.signs.map((s: any) => [s.key, s.status]));
    expect(by).toMatchObject({
      bounces: "good",
      complaints: "poor",
      unsubscribes: "watch",
      engagement: "good",
    });
    expect(after.score).toBeGreaterThan(0);
  });
});
