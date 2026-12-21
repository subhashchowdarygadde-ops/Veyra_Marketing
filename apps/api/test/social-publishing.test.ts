import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
  ConnectionStatus,
  PublishInput,
  PublishResult,
  SocialPublisher,
} from "../src/modules/social/index.js";
import { overallStatus } from "../src/modules/social/index.js";
import { addMember, createTestEnv, data, expectStatus, ownerWithOrg, type TestEnv } from "./helpers.js";

/**
 * Social publishing (launch readiness, Channel integrations): Draft → review → approved → Scheduled →
 * Publishing → Published or Failed, through provider adapters. A network counts as published only with
 * the provider's confirmation; without an adapter or a connected account nothing can be scheduled.
 * Test adapters stand in for the providers here: VEYRA ships none yet.
 */
class FakePublisher implements SocialPublisher {
  readonly provider: string;
  status: ConnectionStatus = "connected";
  calls: PublishInput[] = [];
  constructor(
    readonly network: SocialPublisher["network"],
    private readonly answer: () => Promise<PublishResult>,
  ) {
    this.provider = `test-${network}`;
  }
  async connection() {
    return this.status;
  }
  async publish(input: PublishInput) {
    this.calls.push(input);
    return this.answer();
  }
}

const linkedin = new FakePublisher("linkedin", async () => ({
  ok: true,
  providerPostId: "urn:li:share:123",
  url: "https://www.linkedin.com/feed/update/urn:li:share:123",
  response: { id: "urn:li:share:123" },
}));
const facebook = new FakePublisher("facebook", async () => ({
  ok: false,
  code: "permissions_error",
  message: "The page token has expired",
  response: { error: { code: 190 } },
}));

let env: TestEnv;
let plain: TestEnv;
let o: Awaited<ReturnType<typeof ownerWithOrg>>;
let manager: Awaited<ReturnType<typeof addMember>>;
const inMinutes = (m: number, clock = env.clock) =>
  new Date(clock.now().getTime() + m * 60_000).toISOString();

beforeAll(async () => {
  env = await createTestEnv({}, { socialPublishers: [linkedin, facebook] });
  plain = await createTestEnv();
  o = await ownerWithOrg(env, "Publishing Co");
  manager = await addMember(env, o.client, "marketing_manager");
});
afterAll(async () => {
  await env?.close();
  await plain?.close();
});

async function approvedPost(networks: string[], scheduledAt = inMinutes(5)) {
  const post = data(
    await o.client.post("/social-posts", {
      brand_id: o.defaultBrandId,
      networks,
      body: "Our new menu is here",
      scheduled_at: scheduledAt,
    }),
  );
  expectStatus(await o.client.post(`/social-posts/${post.id}/submit`), 200);
  expectStatus(await manager.client.post(`/social-posts/${post.id}/approve`), 200);
  return post.id as string;
}

describe("social publishing", () => {
  it("works out the post's status from its networks", () => {
    expect(overallStatus(["scheduled", "scheduled"])).toBe("scheduled");
    expect(overallStatus(["published", "publishing"])).toBe("publishing");
    expect(overallStatus(["published", "published"])).toBe("published");
    expect(overallStatus(["published", "failed"])).toBe("partially_published");
    expect(overallStatus(["failed"])).toBe("failed");
  });

  it("shows every network as not configured when no provider is connected, and refuses to schedule", async () => {
    const p = await ownerWithOrg(plain, "No Providers Co");
    const connections = data<any[]>(await p.client.get("/social-connections"));
    expect(connections.map((c) => c.status)).toEqual([
      "not_configured",
      "not_configured",
      "not_configured",
      "not_configured",
    ]);
    expect(connections[0].message).toMatch(/not available yet/);
    const member = await addMember(plain, p.client, "marketing_manager");
    const post = data(
      await p.client.post("/social-posts", {
        brand_id: p.defaultBrandId,
        networks: ["linkedin"],
        body: "Hello",
        scheduled_at: inMinutes(30, plain.clock),
      }),
    );
    await p.client.post(`/social-posts/${post.id}/submit`);
    await member.client.post(`/social-posts/${post.id}/approve`);
    const refused = await member.client.post(`/social-posts/${post.id}/schedule`);
    expectStatus(refused, 409);
    expect(refused.json().error).toMatchObject({ code: "provider_not_connected" });
    expect(refused.json().error.message).toContain("LinkedIn is not connected");
    expect(data(await p.client.get(`/social-posts/${post.id}`)).publish_status).toBeNull();
  });

  it("publishes when due, marks a network published only with the provider's id, and keeps errors", async () => {
    const id = await approvedPost(["linkedin", "facebook"]);
    const scheduled = data<any[]>(await manager.client.post(`/social-posts/${id}/schedule`));
    expect(scheduled.map((s) => [s.network, s.status])).toEqual([
      ["facebook", "scheduled"],
      ["linkedin", "scheduled"],
    ]);
    expect(data(await o.client.get(`/social-posts/${id}`)).publish_status).toBe("scheduled");
    // A scheduled post is locked: unschedule it first.
    expectStatus(await o.client.patch(`/social-posts/${id}`, { body: "Changed" }), 409);
    const job = await env.owner.query("SELECT run_at FROM graphile_worker.jobs WHERE key = $1", [
      `social:${id}`,
    ]);
    expect(job.rowCount).toBe(1);

    // Not due yet: nothing is sent.
    expect(await env.services.socialPublishing.run(o.orgId, id)).toBe("scheduled");
    expect(linkedin.calls).toHaveLength(0);

    env.clock.advance(6 * 60_000);
    expect(await env.services.socialPublishing.run(o.orgId, id)).toBe("partially_published");
    const pubs = data<any[]>(await o.client.get(`/social-posts/${id}/publications`));
    const li = pubs.find((p) => p.network === "linkedin");
    const fb = pubs.find((p) => p.network === "facebook");
    expect(li).toMatchObject({
      status: "published",
      provider: "test-linkedin",
      provider_post_id: "urn:li:share:123",
      provider_url: "https://www.linkedin.com/feed/update/urn:li:share:123",
      attempts: 1,
    });
    expect(li.published_at).toBeTruthy();
    expect(fb).toMatchObject({
      status: "failed",
      error_code: "permissions_error",
      error_message: "The page token has expired",
      provider_post_id: null,
      published_at: null,
    });
    expect(fb.provider_response).toEqual({ error: { code: 190 } });
    expect(linkedin.calls[0]).toMatchObject({ network: "linkedin", body: "Our new menu is here" });

    // Running again publishes nothing twice.
    expect(await env.services.socialPublishing.run(o.orgId, id)).toBe("skipped");
    expect(linkedin.calls).toHaveLength(1);
    // A published post cannot be edited or archived.
    expectStatus(await o.client.post(`/social-posts/${id}/archive`), 409);
  });

  it("fails a network whose account was disconnected, and can be unscheduled before it is due", async () => {
    const id = await approvedPost(["linkedin"]);
    expectStatus(await manager.client.post(`/social-posts/${id}/schedule`), 200);
    expectStatus(await manager.client.post(`/social-posts/${id}/schedule`), 409);
    const back = data(await manager.client.post(`/social-posts/${id}/unschedule`));
    expect(back).toMatchObject({ status: "approved", publish_status: null });
    expect(data<any[]>(await o.client.get(`/social-posts/${id}/publications`))).toEqual([]);

    expectStatus(await manager.client.post(`/social-posts/${id}/schedule`), 200);
    linkedin.status = "disconnected";
    try {
      env.clock.advance(6 * 60_000);
      expect(await env.services.socialPublishing.run(o.orgId, id)).toBe("failed");
      const [pub] = data<any[]>(await o.client.get(`/social-posts/${id}/publications`));
      expect(pub).toMatchObject({ status: "failed", error_code: "not_connected" });
      expect(pub.error_message).toContain("LinkedIn is not connected");
    } finally {
      linkedin.status = "connected";
    }
  });

  it("shows every channel's status in one place, and nothing claims to be connected when it is not", async () => {
    const p = await ownerWithOrg(plain, "Channels Co");
    const ch = data(await p.client.get("/channels"));
    expect(ch.email).toMatchObject({ status: "available", detail: "test_inbox", verified_domains: 0 });
    expect(ch.email.message).toContain("test inbox");
    expect(ch.social.every((n: any) => n.status === "not_configured")).toBe(true);
    expect(ch.sms).toMatchObject({ status: "not_configured", provider: null });
    expect(ch.whatsapp).toMatchObject({ status: "not_configured", provider: null });
    expect(ch.whatsapp.message).toContain("nothing is sent to phones");
    // With a provider adapter the social networks report the account's real connection.
    const withAdapters = data(await o.client.get("/channels"));
    expect(withAdapters.social.find((n: any) => n.network === "linkedin")).toMatchObject({
      status: "connected",
      provider: "test-linkedin",
    });
  });

  it("needs social.publish to schedule, and an approved post with a time", async () => {
    const editor = await addMember(env, o.client, "content_editor");
    const id = await approvedPost(["linkedin"]);
    expectStatus(await editor.client.post(`/social-posts/${id}/schedule`), 403);
    const draft = data(
      await o.client.post("/social-posts", {
        brand_id: o.defaultBrandId,
        networks: ["linkedin"],
        body: "Draft",
      }),
    );
    expectStatus(await manager.client.post(`/social-posts/${draft.id}/schedule`), 409);
  });
});
