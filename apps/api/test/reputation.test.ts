import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SEND_TIERS, isFreeMailDomain, reviewTier } from "../src/modules/messaging/index.js";
import { createTestEnv, data, expectStatus, ownerWithOrg, type TestEnv } from "./helpers.js";

/**
 * Reputation protection (Phase 3 slice 3d part 4, MSG-06, SECURITY.md §4): send tiers that rise after
 * a clean week at volume and fall after warning-level bounces or complaints, set by operators
 * otherwise; and no sending domains of free mailbox providers.
 */

const counts = (accepted: number, bounced_hard = 0, complained = 0) => ({
  accepted,
  delivered: accepted - bounced_hard,
  bounced_hard,
  complained,
});

describe("send tier rules", () => {
  it("raises a tier after twice its daily limit in a clean week", () => {
    expect(reviewTier({ tier: 0, heldDays: 4, paused: false, counts: counts(1000, 5) })).toMatchObject({
      tier: 1,
    });
    expect(reviewTier({ tier: 0, heldDays: 4, paused: false, counts: counts(999) })).toBeNull();
    expect(
      reviewTier({ tier: 3, heldDays: 4, paused: false, counts: counts(100_000, 100, 10) }),
    ).toMatchObject({
      tier: 4,
    });
    // The last tier is only set by operators.
    expect(reviewTier({ tier: 4, heldDays: 4, paused: false, counts: counts(1_000_000) })).toBeNull();
  });

  it("lowers a tier at the warning rates, and never changes while held or paused", () => {
    expect(reviewTier({ tier: 2, heldDays: 4, paused: false, counts: counts(1000, 20) })).toMatchObject({
      tier: 1,
      reason: expect.stringContaining("Lowered"),
    });
    expect(reviewTier({ tier: 2, heldDays: 4, paused: false, counts: counts(1000, 0, 1) })).toMatchObject({
      tier: 1,
    });
    expect(reviewTier({ tier: 0, heldDays: 4, paused: false, counts: counts(1000, 50) })).toBeNull();
    expect(reviewTier({ tier: 2, heldDays: 2, paused: false, counts: counts(1000, 50) })).toBeNull();
    expect(reviewTier({ tier: 0, heldDays: 4, paused: true, counts: counts(5000) })).toBeNull();
    // Too few emails to judge: no change either way.
    expect(reviewTier({ tier: 1, heldDays: 4, paused: false, counts: counts(50, 10) })).toBeNull();
  });

  it("knows free mailbox providers, with subdomains and country variants", () => {
    for (const d of [
      "gmail.com",
      "news.gmail.com",
      "yahoo.co.uk",
      "hotmail.fr",
      "outlook.de",
      "rediffmail.com",
    ])
      expect(isFreeMailDomain(d), d).toBe(true);
    for (const d of ["acme.com", "gmail-tips.com", "mail.acme.de", "yahoofan.com"])
      expect(isFreeMailDomain(d), d).toBe(false);
  });
});

describe("send tiers", () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await createTestEnv();
  });
  afterAll(async () => {
    await env?.close();
  });

  const reputation = (orgId: string, accepted: number, bounced = 0) =>
    env.owner.query(
      `INSERT INTO send_reputation_daily (organization_id, day, accepted, bounced_hard) VALUES ($1, current_date, $2, $3)
       ON CONFLICT (organization_id, day) DO UPDATE SET accepted = $2, bounced_hard = $3`,
      [orgId, accepted, bounced],
    );
  const tierOf = async (orgId: string) =>
    (
      await env.owner.query(
        "SELECT send_tier, tier_reason FROM sending_policies WHERE organization_id = $1",
        [orgId],
      )
    ).rows[0];

  it("starts new organizations at tier 0 and reviews them once a day", async () => {
    const o = await ownerWithOrg(env, "Growing Co");
    const p = data(await o.client.get("/sending/policy"));
    expect(p.send_tier).toMatchObject({ tier: 0, daily_limit: SEND_TIERS[0], reason: null });

    // A clean week at volume, but the tier is new: no change yet.
    await reputation(o.orgId, 1200, 2);
    await env.services.policies.reviewTiers();
    expect((await tierOf(o.orgId)).send_tier).toBe(0);

    // Three days later it goes up, once: the next review that day does nothing.
    await env.owner.query(
      "UPDATE sending_policies SET tier_changed_at = now() - interval '4 days', tier_reviewed_at = NULL WHERE organization_id = $1",
      [o.orgId],
    );
    const r = await env.services.policies.reviewTiers();
    expect(r.changed).toBeGreaterThanOrEqual(1);
    expect(await tierOf(o.orgId)).toMatchObject({
      send_tier: 1,
      tier_reason: expect.stringContaining("Raised"),
    });
    await env.owner.query(
      "UPDATE sending_policies SET tier_changed_at = now() - interval '4 days' WHERE organization_id = $1",
      [o.orgId],
    );
    await env.services.policies.reviewTiers();
    expect((await tierOf(o.orgId)).send_tier).toBe(1);

    // Bounces at the warning level: down again at the next day's review.
    await reputation(o.orgId, 1200, 30);
    await env.owner.query(
      "UPDATE sending_policies SET tier_reviewed_at = now() - interval '1 day' WHERE organization_id = $1",
      [o.orgId],
    );
    await env.services.policies.reviewTiers();
    expect(await tierOf(o.orgId)).toMatchObject({
      send_tier: 0,
      tier_reason: expect.stringContaining("Lowered"),
    });

    const audit = await env.owner.query(
      "SELECT changes FROM audit_logs WHERE organization_id = $1 AND action = 'sending.tier_changed' ORDER BY occurred_at",
      [o.orgId],
    );
    expect(audit.rows.map((a) => a.changes.tier)).toEqual([
      { from: 0, to: 1 },
      { from: 1, to: 0 },
    ]);
  });

  it("lets only operators set a tier, and members cannot change it through the policy", async () => {
    const o = await ownerWithOrg(env, "Big Sender Co");
    await expect(env.services.policies.setTier(o.orgId, 6, "too high a tier")).rejects.toThrow();
    await env.services.policies.setTier(o.orgId, 5, "reviewed volume and lists with the customer");
    expect(data(await o.client.get("/sending/policy")).send_tier).toMatchObject({
      tier: 5,
      daily_limit: 1_000_000,
      reason: "Set by VEYRA: reviewed volume and lists with the customer",
    });
    const put = await o.client.req("PUT", "/sending/policy", {
      frequency_cap_count: 3,
      frequency_cap_days: 7,
      quiet_hours_start: null,
      quiet_hours_end: null,
      send_tier: 0,
    });
    expect(put.statusCode).toBeGreaterThanOrEqual(400);
    expect(data(await o.client.get("/sending/policy")).send_tier.tier).toBe(5);
  });

  it("refuses sending domains of free mailbox providers", async () => {
    const o = await ownerWithOrg(env, "Freemail Co");
    const res = await o.client.post("/sending-domains", { domain: "gmail.com" });
    expectStatus(res, 422);
    expect(JSON.stringify(res.json())).toContain("free_mail");
    expectStatus(await o.client.post("/sending-domains", { domain: "mail.yahoo.co.uk" }), 422);
  });
});
