import { randomUUID } from "node:crypto";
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

/** Conversions from other systems and first / last touch attribution (Phase 7, ANL-05, flow S5). */
let env: TestEnv;
let o: Awaited<ReturnType<typeof ownerWithOrg>>;
let sales: Client;
let crm: Client;
let contactId: string;
let early: string;
let late: string;

async function click(campaign: string, daysAgo: number) {
  const at = new Date(env.clock.now().getTime() - daysAgo * 86_400_000);
  const id = randomUUID();
  await env.owner.query(
    `INSERT INTO messages (id, organization_id, brand_id, category, source_type, source_id, contact_id, to_address,
       status, idempotency_key, created_at, first_clicked_at)
     VALUES ($1, $2, $3, 'marketing', 'campaign', $4, $5, 'meera@example.test', 'delivered', $6, $7, $7)`,
    [id, o.orgId, o.defaultBrandId, campaign, contactId, id, at],
  );
}

beforeAll(async () => {
  env = await createTestEnv();
  o = await ownerWithOrg(env, "Revenue Co");
  contactId = data(await o.client.post("/contacts", { email: "Meera@Example.test", first_name: "Meera" })).id;
  early = data(await o.client.post("/campaigns", { name: "Welcome", brand_id: o.defaultBrandId })).id;
  late = data(await o.client.post("/campaigns", { name: "Diwali offer", brand_id: o.defaultBrandId })).id;
  await click(early, 20);
  await click(late, 2);
  await click(early, 45); // outside the 30-day window
  const key = data(
    await o.client.post("/api-keys", { name: "VEYRA Sales", permissions: ["conversions.write"] }),
  );
  sales = new Client(env.app);
  sales.bearer = key.secret;
  const fullKey = data(
    await o.client.post("/api-keys", {
      name: "CRM",
      permissions: ["conversions.write", "contacts.read", "analytics.read"],
    }),
  );
  crm = new Client(env.app);
  crm.bearer = fullKey.secret;
});
afterAll(() => env.close());

describe("conversions", () => {
  it("records a won deal, finds the contact by email and credits first and last touch", async () => {
    const body = {
      source: "veyra-sales",
      external_id: "deal-1001",
      name: "deal.won",
      value: 125000.5,
      currency: "INR",
      contact: { email: "meera@example.test" },
    };
    const res = await crm.post("/conversions", body);
    expectStatus(res, 201);
    expect(data(res)).toMatchObject({
      contact_id: contactId,
      value: "125000.50",
      currency: "INR",
      first_touch: { type: "campaign", id: early },
      last_touch: { type: "campaign", id: late },
      brand_id: o.defaultBrandId,
    });
    // A retry with the same source and id is the same conversion.
    const again = await sales.post("/conversions", { ...body, value: 1 });
    expectStatus(again, 200);
    expect(data(again).id).toBe(data(res).id);

    // A key that can only record conversions learns nothing about contacts or credited emails, so it
    // cannot test whether an address is a contact.
    const blind = data(await sales.post("/conversions", body));
    expect(blind).toMatchObject({ name: "deal.won", value: "125000.50" });
    for (const k of ["contact_id", "brand_id", "first_touch", "last_touch"])
      expect(blind).not.toHaveProperty(k);
  });

  it("keeps conversions it cannot match, and checks the input", async () => {
    const unknown = data(
      await crm.post("/conversions", {
        source: "shop",
        external_id: "order-9",
        name: "purchase",
        contact: { email: "nobody@example.test" },
      }),
    );
    expect(unknown).toMatchObject({ contact_id: null, first_touch: null, last_touch: null, value: null });
    expectStatus(
      await sales.post("/conversions", { source: "shop", external_id: "x", name: "purchase", value: 10 }),
      422,
    );
    expectStatus(
      await sales.post("/conversions", {
        source: "shop",
        external_id: "y",
        name: "purchase",
        occurred_at: new Date(Date.now() + 86_400_000).toISOString(),
      }),
      422,
    );
    expectStatus(
      await sales.post("/conversions", { source: "Shop!", external_id: "z", name: "purchase" }),
      422,
    );
    expectStatus(await sales.get("/conversions"), 403);
  });

  it("reports revenue by the campaigns credited, for members who may read analytics", async () => {
    const r = data(await o.client.get("/analytics/revenue?days=30"));
    expect(r).toMatchObject({
      conversions: 2,
      attributed: 1,
      values: [{ currency: "INR", value: "125000.50" }],
    });
    expect(r.last_touch).toEqual([
      {
        source_type: "campaign",
        id: late,
        name: "Diwali offer",
        conversions: 1,
        values: [{ currency: "INR", value: "125000.50" }],
      },
    ]);
    expect(r.first_touch[0]).toMatchObject({ id: early, name: "Welcome" });
    expect(data<any[]>(await o.client.get("/conversions"))).toHaveLength(2);

    const editor = await addMember(env, o.client, "content_editor");
    expectStatus(await editor.client.get("/analytics/revenue"), 403);
    expectStatus(
      await o.client.post("/api-keys", { name: "bad", permissions: ["conversions.write", "nope"] }),
      422,
    );
  });
});
