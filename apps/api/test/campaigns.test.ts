import { starterDocument } from "@veyra-marketing/content-model";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { wallTime, zonedInstant } from "../src/modules/campaigns/domain/local-time.js";
import { DispatchService, addUtm, canTransition } from "../src/modules/campaigns/index.js";
import { RollupService } from "../src/modules/messaging/index.js";
import { addMember, createTestEnv, data, expectStatus, ownerWithOrg, type TestEnv } from "./helpers.js";

/**
 * Campaigns (Phase 3 slice 3c part 1): the checklist and readiness check, approvals, launch with the
 * typed recipient count, scheduling, the audience snapshot with exclusion reasons, sending in
 * batches, pause / resume / cancel, test sends and one-click unsubscribe.
 */

type Owner = Awaited<ReturnType<typeof ownerWithOrg>>;

function readyDoc() {
  const d = starterDocument();
  for (const s of d.sections)
    for (const c of s.columns) {
      c.blocks = c.blocks.filter((b) => b.type !== "logo");
      for (const b of c.blocks) if (b.type === "button") b.url = "https://shop.example.com/offer?x=1";
    }
  return d;
}

let env: TestEnv;
let dispatcher: DispatchService;

beforeAll(async () => {
  env = await createTestEnv({ DNS_TEST_DOMAINS: "true" });
  dispatcher = new DispatchService(env.db, env.clock, env.services.campaignPorts);
});
afterAll(async () => env?.close());

/** An organization ready to send: verified domain, sender, and the brand's postal address. */
async function sendingOrg(name: string) {
  const o = await ownerWithOrg(env, name);
  const domain = `${name.toLowerCase().replace(/[^a-z]/g, "")}.test`;
  expectStatus(await o.client.post("/sending-domains", { domain }), 201);
  const sender = data(
    await o.client.post("/sender-identities", {
      from_name: name,
      from_email: `news@${domain}`,
      brand_id: null,
    }),
  );
  expectStatus(
    await o.client.patch(`/brands/${o.defaultBrandId}`, {
      footer_address: { lines: ["Hauptstraße 1"], city: "Berlin", postal_code: "10115", country: "DE" },
    }),
    200,
  );
  return { ...o, senderId: sender.id as string };
}

/**
 * Adds n contacts with email consent to a new list, straight into the database (fast). The first
 * `unsubscribed` then opt out; the next `bounced` are suppressed for a hard bounce.
 */
async function seedList(
  o: Owner,
  n: number,
  opts: { unsubscribed?: number; bounced?: number; tag?: string } = {},
) {
  const list = data(await o.client.post("/lists", { name: `List ${Math.random()}`, brand_id: null }));
  const tag = opts.tag ?? list.id.slice(0, 8);
  await env.owner.query(
    `WITH c AS (
       INSERT INTO contacts (id, organization_id, primary_email, first_name)
       SELECT gen_random_uuid(), $1, 'p' || i || '-' || $3 || '@example.org', 'Person ' || i
       FROM generate_series(1, $4::int) i RETURNING id, primary_email),
     r AS (
       INSERT INTO consent_records (id, organization_id, contact_id, channel, status, basis, source, actor_type)
       SELECT gen_random_uuid(), $1, c.id, 'email', 'opted_in', 'consent', 'import', 'system' FROM c
       RETURNING id, contact_id),
     s AS (
       INSERT INTO contact_subscriptions (id, organization_id, contact_id, channel, status, basis, record_id)
       SELECT gen_random_uuid(), $1, r.contact_id, 'email', 'opted_in', 'consent', r.id FROM r)
     INSERT INTO list_memberships (organization_id, list_id, contact_id) SELECT $1, $2, c.id FROM c`,
    [o.orgId, list.id, tag, n],
  );
  const ordered = `SELECT c.id, c.primary_email FROM contacts c JOIN list_memberships m ON m.contact_id = c.id
                   WHERE m.list_id = $1 ORDER BY split_part(split_part(c.primary_email, '-', 1), 'p', 2)::int`;
  const contacts = (await env.owner.query<{ id: string; primary_email: string }>(ordered, [list.id])).rows;
  const unsub = contacts.slice(0, opts.unsubscribed ?? 0);
  if (unsub.length)
    await env.owner.query(
      `WITH r AS (
         INSERT INTO consent_records (id, organization_id, contact_id, channel, status, source, actor_type)
         SELECT gen_random_uuid(), $1, id, 'email', 'opted_out', 'unsubscribe_link', 'contact' FROM unnest($2::uuid[]) id
         RETURNING id, contact_id)
       UPDATE contact_subscriptions s SET status = 'opted_out', basis = NULL, record_id = r.id
       FROM r WHERE s.contact_id = r.contact_id AND s.channel = 'email' AND s.topic_id IS NULL`,
      [o.orgId, unsub.map((c) => c.id)],
    );
  const bounced = contacts.slice(unsub.length, unsub.length + (opts.bounced ?? 0));
  if (bounced.length)
    await env.owner.query(
      `INSERT INTO suppressions (id, organization_id, channel, identifier_hash, contact_id, reason)
       SELECT gen_random_uuid(), $1, 'email', sha256(convert_to($4::text || ':email:' || lower(e), 'UTF8')), id, 'hard_bounce'
       FROM unnest($2::uuid[], $3::text[]) AS t(id, e)`,
      [o.orgId, bounced.map((c) => c.id), bounced.map((c) => c.primary_email), o.orgId],
    );
  return { listId: list.id as string, contacts };
}

async function readyCampaign(o: Awaited<ReturnType<typeof sendingOrg>>, listId: string, extra: object = {}) {
  const c = data(
    await o.client.post("/campaigns", { name: `Campaign ${Math.random()}`, brand_id: o.defaultBrandId }),
  );
  const updated = await o.client.patch(`/campaigns/${c.id}`, {
    sender_identity_id: o.senderId,
    subject: "Hello {{ contact.first_name | default: 'there' }}",
    preheader: "Our news",
    document: readyDoc(),
    audience: { include_lists: [listId], include_segments: [], exclude_lists: [], exclude_segments: [] },
    ...extra,
  });
  expectStatus(updated, 200);
  return data(updated);
}

/** Runs the dispatch job until the campaign stops sending (as the worker would). */
async function runDispatch(orgId: string, id: string, max = 20) {
  const results: string[] = [];
  for (let i = 0; i < max; i++) {
    const r = await dispatcher.dispatch(orgId, id);
    results.push(r);
    if (r.startsWith("skipped") || r.endsWith(" 0 left") || r.includes(": 0 recipients")) break;
  }
  return results;
}

describe("campaign rules", () => {
  it("allows actions only in the statuses the state machine names", () => {
    expect(canTransition("draft", "launch")).toBe(true);
    expect(canTransition("draft", "pause")).toBe(false);
    expect(canTransition("sending", "pause")).toBe(true);
    expect(canTransition("paused", "resume")).toBe(true);
    expect(canTransition("completed", "cancel")).toBe(false);
    expect(canTransition("scheduled", "edit")).toBe(false);
  });

  it("adds UTM parameters to web links only, keeping existing ones and our own links", () => {
    const html =
      '<a href="https://shop.example.com/a?x=1&amp;utm_source=keep">A</a> <a href="mailto:a@b.c">M</a> ' +
      '<a href="https://app.veyra.test/unsubscribe?token=t">U</a>';
    const out = addUtm(
      html,
      { source: "newsletter", medium: "email", campaign: "spring" },
      new Set(["app.veyra.test"]),
    );
    expect(out).toContain(
      'href="https://shop.example.com/a?x=1&amp;utm_source=keep&amp;utm_medium=email&amp;utm_campaign=spring"',
    );
    expect(out).toContain('href="mailto:a@b.c"');
    expect(out).toContain('href="https://app.veyra.test/unsubscribe?token=t"');
  });
});

describe("checklist and readiness", () => {
  it("reports what blocks sending until every step is done, then only warnings", async () => {
    const o = await ownerWithOrg(env, "Ready Co");
    const created = await o.client.post("/campaigns", { name: "Spring sale", brand_id: o.defaultBrandId });
    expectStatus(created, 201);
    const c = data(created);
    expect(c).toMatchObject({ status: "draft", subject: "", approval_status: null });
    expect(c.document.sections.length).toBeGreaterThan(0);

    const r1 = data(await o.client.get(`/campaigns/${c.id}/readiness`));
    expect(r1.ready).toBe(false);
    expect(r1.blocking.map((b: any) => b.code)).toEqual(
      expect.arrayContaining(["no_audience", "no_sender", "no_subject", "missing_postal_address"]),
    );

    const so = await sendingOrg("Ready Two");
    const { listId } = await seedList(so, 3);
    const camp = await readyCampaign(so, listId);
    const r2 = data(await so.client.get(`/campaigns/${camp.id}/readiness`));
    expect(r2.blocking).toEqual([]);
    expect(r2.ready).toBe(true);
    expect(r2.warnings.map((w: any) => w.code)).toEqual(["no_test_send"]);
    expect(r2.audience).toMatchObject({ included: 3, eligible: 3, excluded: 0 });

    // A document without a footer has no unsubscribe link: blocking.
    const noFooter = readyDoc();
    for (const s of noFooter.sections)
      for (const col of s.columns) col.blocks = col.blocks.filter((b) => b.type !== "footer");
    await so.client.patch(`/campaigns/${camp.id}`, { document: noFooter });
    const r3 = data(await so.client.get(`/campaigns/${camp.id}/readiness`));
    expect(r3.blocking.map((b: any) => b.code)).toContain("missing_unsubscribe");
  });

  it("starts from a template of the brand, and refuses a template of another brand", async () => {
    const o = await sendingOrg("Template Co");
    const t = data(
      await o.client.post("/email-templates", {
        name: "Base",
        brand_id: o.defaultBrandId,
        subject: "From template",
        document: readyDoc(),
      }),
    );
    const c = data(
      await o.client.post("/campaigns", { name: "From T", brand_id: o.defaultBrandId, template_id: t.id }),
    );
    expect(c).toMatchObject({ subject: "From template", template_id: t.id });
    const other = data(await o.client.post("/brands", { name: "Other brand" }));
    expectStatus(
      await o.client.post("/campaigns", { name: "X", brand_id: other.id, template_id: t.id }),
      422,
    );
  });

  it("rejects a list that is both included and excluded, and a time in the past", async () => {
    const o = await sendingOrg("Rules Co");
    const { listId } = await seedList(o, 1);
    const c = await readyCampaign(o, listId);
    expectStatus(
      await o.client.patch(`/campaigns/${c.id}`, {
        audience: {
          include_lists: [listId],
          include_segments: [],
          exclude_lists: [listId],
          exclude_segments: [],
        },
      }),
      422,
    );
    expectStatus(
      await o.client.patch(`/campaigns/${c.id}`, {
        scheduled_at: new Date(Date.now() - 60_000).toISOString(),
      }),
      422,
    );
  });
});

describe("sending a campaign", () => {
  it("CMP-03: 1,000 contacts, 50 unsubscribed and 10 hard-bounced → 940 emails, 60 excluded with reasons", async () => {
    const o = await sendingOrg("Snapshot Co");
    const { listId, contacts } = await seedList(o, 1000, { unsubscribed: 50, bounced: 10 });
    const c = await readyCampaign(o, listId, {
      utm: { source: "newsletter", medium: "email", campaign: "spring" },
    });

    const r = data(await o.client.get(`/campaigns/${c.id}/readiness`));
    expect(r.audience).toEqual({
      included: 1000,
      eligible: 940,
      excluded: 60,
      exclusions: { unsubscribed: 50, suppressed_hard_bounce: 10 },
    });
    // 940 is more than a new organization's 500 a day: a warning, not a block.
    expect(r.warnings.map((w: any) => w.code)).toContain("over_daily_limit");
    expect(r.warnings.find((w: any) => w.code === "over_daily_limit").message).toContain("about 2 days");
    // This test is about the snapshot and batches, so the organization gets the next send tier.
    await env.services.policies.setTier(o.orgId, 1, "test: batches of 500");
    const launched = await o.client.post(`/campaigns/${c.id}/launch`, {});
    expectStatus(launched, 200);
    expect(data(launched).status).toBe("sending");

    // First step: the snapshot; then batches of 500.
    expect(await dispatcher.dispatch(o.orgId, c.id)).toBe("snapshot: 940 recipients, 60 excluded");
    expect(await dispatcher.dispatch(o.orgId, c.id)).toBe("queued 500, 440 left");

    // Pause: nothing more is queued until it is resumed.
    expectStatus(await o.client.post(`/campaigns/${c.id}/pause`), 200);
    expect(await dispatcher.dispatch(o.orgId, c.id)).toBe("skipped (paused)");
    expectStatus(await o.client.post(`/campaigns/${c.id}/pause`), 409);
    expectStatus(await o.client.post(`/campaigns/${c.id}/resume`), 200);
    expect(await dispatcher.dispatch(o.orgId, c.id)).toBe("queued 440, 0 left");

    const done = data(await o.client.get(`/campaigns/${c.id}`));
    expect(done).toMatchObject({
      status: "completed",
      recipient_count: 940,
      excluded_count: 60,
      queued_count: 940,
      exclusions: { unsubscribed: 50, suppressed_hard_bounce: 10 },
    });

    const { rows } = await env.owner.query(
      "SELECT count(*)::int AS n FROM messages WHERE source_type = 'campaign' AND source_id = $1 AND category = 'marketing'",
      [c.id],
    );
    expect(rows[0].n).toBe(940);
    const excluded = data<any[]>(
      await o.client.get(`/campaigns/${c.id}/recipients?status=excluded&limit=100`),
    );
    expect(excluded).toHaveLength(60);
    expect(new Set(excluded.map((e) => e.reason))).toEqual(
      new Set(["unsubscribed", "suppressed_hard_bounce"]),
    );

    // A recipient's email: personalized, UTM on the shop link, unsubscribe link and RFC 8058 headers.
    const person = contacts[100]!;
    const msg = (
      await env.owner.query(
        `SELECT m.id, p.subject, p.html, p.headers FROM messages m JOIN message_payloads p ON p.message_id = m.id
         WHERE m.source_id = $1 AND m.contact_id = $2`,
        [c.id, person.id],
      )
    ).rows[0];
    expect(msg.subject).toBe("Hello Person 101");
    // Click tracking is on by default: the shop link (with its UTM parameters) is behind a tracked link.
    expect(msg.html).not.toContain("https://shop.example.com/offer");
    expect(msg.html).toMatch(/http:\/\/localhost:4000\/api\/v1\/public\/r\/[A-Za-z0-9_-]+/);
    const link = await env.owner.query("SELECT url FROM tracked_links WHERE source_id = $1", [c.id]);
    expect(link.rows.map((l) => l.url)).toEqual([
      "https://shop.example.com/offer?x=1&utm_source=newsletter&utm_medium=email&utm_campaign=spring",
    ]);
    expect(msg.html).toContain("http://localhost:3000/unsubscribe?token=");
    expect(msg.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    const oneClick = /^<(.+)>$/.exec(msg.headers["List-Unsubscribe"])![1]!;
    expect(oneClick).toMatch(/^http:\/\/localhost:4000\/api\/v1\/public\/unsubscribe\/one-click\?token=/);

    // One-click unsubscribe, as a mail client does it: form-encoded POST to the header's address.
    const url = new URL(oneClick);
    const res = await env.app.inject({
      method: "POST",
      url: `${url.pathname}${url.search}`,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "List-Unsubscribe=One-Click",
    });
    expectStatus(res, 200);
    const sub = await env.owner.query(
      "SELECT status FROM contact_subscriptions WHERE contact_id = $1 AND channel = 'email' AND topic_id IS NULL",
      [person.id],
    );
    expect(sub.rows[0].status).toBe("opted_out");
    const record = await env.owner.query(
      "SELECT source, source_ref, evidence FROM consent_records WHERE contact_id = $1 AND status = 'opted_out'",
      [person.id],
    );
    expect(record.rows[0]).toMatchObject({
      source: "unsubscribe_link",
      source_ref: `campaign:${c.id}`,
      evidence: { via: "one_click" },
    });
    // The page shows the masked address; a forged token is refused.
    const token = url.searchParams.get("token")!;
    const view = data(
      await env.app.inject({ method: "POST", url: "/api/v1/public/unsubscribe/view", payload: { token } }),
    );
    expect(view).toMatchObject({
      organization: "Snapshot Co",
      unsubscribed: true,
      email: expect.stringContaining("***"),
    });
    const forged = token.slice(0, -2) + (token.endsWith("AA") ? "BB" : "AA");
    expectStatus(
      await env.app.inject({ method: "POST", url: "/api/v1/public/unsubscribe", payload: { token: forged } }),
      404,
    );

    // The messages go out through the pipeline (capture mode) and land in the test inbox.
    expect(await env.services.messaging.deliver(o.orgId, msg.id, false)).toBe("accepted");
  });

  it("excludes lists, duplicates, contacts without consent and contacts at the frequency cap", async () => {
    const o = await sendingOrg("Exclusions Co");
    const { listId, contacts } = await seedList(o, 6);
    const { listId: excludeId } = await seedList(o, 0);
    // contact 0 is in the excluded list; contact 1 shares contact 2's address (first one wins);
    // contact 3 never opted in; contact 4 reached the frequency cap.
    await env.owner.query(
      "INSERT INTO list_memberships (organization_id, list_id, contact_id) VALUES ($1, $2, $3)",
      [o.orgId, excludeId, contacts[0]!.id],
    );
    const [a, b] = [contacts[1]!, contacts[2]!].sort((x, y) => (x.id < y.id ? -1 : 1));
    await env.owner.query("UPDATE contacts SET primary_email = $2 WHERE id = $1", [
      b!.id,
      a!.primary_email.toUpperCase(),
    ]);
    await env.owner.query("DELETE FROM contact_subscriptions WHERE contact_id = $1", [contacts[3]!.id]);
    for (let i = 0; i < 3; i++)
      await env.owner.query(
        `INSERT INTO messages (id, organization_id, category, source_type, contact_id, to_address, status, idempotency_key)
         VALUES (gen_random_uuid(), $1, 'marketing', 'campaign', $2, $3, 'delivered', gen_random_uuid()::text)`,
        [o.orgId, contacts[4]!.id, contacts[4]!.primary_email],
      );
    const c = await readyCampaign(o, listId, {
      audience: {
        include_lists: [listId],
        include_segments: [],
        exclude_lists: [excludeId],
        exclude_segments: [],
      },
    });
    const r = data(await o.client.get(`/campaigns/${c.id}/readiness`));
    expect(r.audience).toEqual({
      included: 6,
      eligible: 2,
      excluded: 4,
      exclusions: { excluded_audience: 1, duplicate_address: 1, no_consent: 1, frequency_cap: 1 },
    });
  });

  it("CMP-05: from the threshold, launching needs the recipient count typed", async () => {
    const o = await sendingOrg("Confirm Co");
    expectStatus(
      await o.client.put("/campaign-settings", { approval_required: false, confirm_threshold: 5 }),
      200,
    );
    const { listId } = await seedList(o, 7);
    const c = await readyCampaign(o, listId);
    const r = data(await o.client.get(`/campaigns/${c.id}/readiness`));
    expect(r).toMatchObject({ requires_typed_count: true, confirm_threshold: 5 });
    const missing = await o.client.post(`/campaigns/${c.id}/launch`, {});
    expectStatus(missing, 422);
    expect(missing.json().error.details[0]).toMatchObject({
      field: "confirm_count",
      message: "Type 7 to confirm",
    });
    expectStatus(await o.client.post(`/campaigns/${c.id}/launch`, { confirm_count: 6 }), 422);
    expectStatus(await o.client.post(`/campaigns/${c.id}/launch`, { confirm_count: 7 }), 200);
  });

  it("CMP-06: schedules, starts only when due, can be unscheduled and cancelled", async () => {
    const o = await sendingOrg("Schedule Co");
    const { listId } = await seedList(o, 2);
    const at = new Date(env.clock.now().getTime() + 3 * 3600_000);
    const c = await readyCampaign(o, listId, { scheduled_at: at.toISOString() });
    const launched = data(await o.client.post(`/campaigns/${c.id}/launch`, {}));
    expect(launched).toMatchObject({ status: "scheduled", scheduled_at: at.toISOString() });
    const job = await env.owner.query("SELECT run_at FROM graphile_worker.jobs WHERE key = $1", [
      `campaign:${c.id}`,
    ]);
    expect(new Date(job.rows[0].run_at).toISOString()).toBe(at.toISOString());
    expect(await dispatcher.dispatch(o.orgId, c.id)).toBe("skipped (not due)");
    // Locked while scheduled; unschedule to change it.
    expectStatus(await o.client.patch(`/campaigns/${c.id}`, { subject: "Changed" }), 409);
    expect(data(await o.client.post(`/campaigns/${c.id}/unschedule`)).status).toBe("draft");
    expect(await dispatcher.dispatch(o.orgId, c.id)).toBe("skipped (draft)");
    await o.client.post(`/campaigns/${c.id}/launch`, {});
    expect(data(await o.client.post(`/campaigns/${c.id}/cancel`)).status).toBe("cancelled");
    expect(await dispatcher.dispatch(o.orgId, c.id)).toBe("skipped (cancelled)");
    expectStatus(await o.client.post(`/campaigns/${c.id}/resume`), 409);

    // A second campaign that is due starts and sends.
    const d = await readyCampaign(o, listId, {
      scheduled_at: new Date(env.clock.now().getTime() + 2 * 60_000).toISOString(),
    });
    await o.client.post(`/campaigns/${d.id}/launch`, {});
    expect(await dispatcher.dispatch(o.orgId, d.id)).toBe("skipped (not due)");
    env.clock.advance(3 * 60_000);
    const steps = await runDispatch(o.orgId, d.id);
    expect(steps).toEqual(["snapshot: 2 recipients, 0 excluded", "queued 2, 0 left"]);
  });

  it("stops at once when the organization's sending is paused", async () => {
    const o = await sendingOrg("Paused Co");
    const { listId } = await seedList(o, 2);
    const c = await readyCampaign(o, listId);
    await o.client.post(`/campaigns/${c.id}/launch`, {});
    await env.owner.query(
      "INSERT INTO sending_policies (organization_id, paused_at, pause_reason) VALUES ($1, now(), 'Complaint rate 0.5%') ON CONFLICT (organization_id) DO UPDATE SET paused_at = now(), pause_reason = 'Complaint rate 0.5%'",
      [o.orgId],
    );
    expect(await dispatcher.dispatch(o.orgId, c.id)).toBe("paused (organization sending paused)");
    const paused = data(await o.client.get(`/campaigns/${c.id}`));
    expect(paused).toMatchObject({
      status: "paused",
      status_reason: expect.stringContaining("Complaint rate"),
    });
    // Members cannot resume until operators lift the pause.
    expectStatus(await o.client.post(`/campaigns/${c.id}/resume`), 409);
    const other = await readyCampaign(o, listId);
    const r = data(await o.client.get(`/campaigns/${other.id}/readiness`));
    expect(r.blocking.map((b: any) => b.code)).toContain("sending_paused");
  });

  it("completes at once when nobody in the audience can receive it", async () => {
    const o = await sendingOrg("Empty Co");
    const { listId } = await seedList(o, 2);
    const c = await readyCampaign(o, listId);
    await o.client.post(`/campaigns/${c.id}/launch`, {});
    await env.owner.query(
      "UPDATE contact_subscriptions SET status = 'opted_out', basis = NULL WHERE organization_id = $1",
      [o.orgId],
    );
    expect(await dispatcher.dispatch(o.orgId, c.id)).toBe("snapshot: 0 recipients, 2 excluded");
    expect(data(await o.client.get(`/campaigns/${c.id}`))).toMatchObject({
      status: "completed",
      recipient_count: 0,
    });
  });
});

describe("test sends", () => {
  it("CMP-07: sends to up to 10 addresses, inside or outside the organization, and records the test", async () => {
    const o = await sendingOrg("Test Co");
    const { listId } = await seedList(o, 1);
    const c = await readyCampaign(o, listId, { utm: { source: "nl", medium: "email", campaign: "t" } });
    const eleven = Array.from({ length: 11 }, (_, i) => `t${i}@example.org`);
    expectStatus(await o.client.post(`/campaigns/${c.id}/test-send`, { to: eleven }), 422);
    const sent = await o.client.post(`/campaigns/${c.id}/test-send`, {
      to: ["reviewer@agency.example", o.email],
    });
    expectStatus(sent, 202);
    const { messages } = data(sent);
    expect(messages).toHaveLength(2);
    const payload = (
      await env.owner.query("SELECT subject, html FROM message_payloads WHERE message_id = $1", [
        messages[0].id,
      ])
    ).rows[0];
    expect(payload.subject).toMatch(/^\[Test\] Hello /);
    expect(payload.html).toContain("utm_source=nl");
    const r = data(await o.client.get(`/campaigns/${c.id}/readiness`));
    expect(r.warnings.map((w: any) => w.code)).not.toContain("no_test_send");
    // A change to the content asks for a new test.
    await o.client.patch(`/campaigns/${c.id}`, { subject: "New subject" });
    const r2 = data(await o.client.get(`/campaigns/${c.id}/readiness`));
    expect(r2.warnings.map((w: any) => w.code)).toContain("no_test_send");
  });
});

describe("approvals", () => {
  it("CMP-08: with approvals on, a reviewer other than the submitter approves before launch", async () => {
    const o = await sendingOrg("Approval Co");
    expectStatus(
      await o.client.put("/campaign-settings", { approval_required: true, confirm_threshold: 10000 }),
      200,
    );
    const manager = await addMember(env, o.client, "marketing_manager");
    const builder = await addMember(env, o.client, "campaign_manager");
    const { listId } = await seedList(o, 2);
    const c = await readyCampaign(o, listId);

    const r = data(await o.client.get(`/campaigns/${c.id}/readiness`));
    expect(r.blocking.map((b: any) => b.code)).toEqual(["approval_required"]);
    expectStatus(await o.client.post(`/campaigns/${c.id}/launch`, {}), 422);

    expect(data(await o.client.post(`/campaigns/${c.id}/submit`, { comment: "Please check" }))).toMatchObject(
      {
        status: "in_review",
        approval_status: "pending",
      },
    );
    // Not the submitter, and only with campaigns.approve.
    expectStatus(await o.client.post(`/campaigns/${c.id}/approve`, {}), 403);
    expectStatus(await builder.client.post(`/campaigns/${c.id}/approve`, {}), 403);
    // Rejecting needs a comment and returns the campaign to draft.
    expectStatus(await manager.client.post(`/campaigns/${c.id}/reject`, { comment: " " }), 422);
    const rejected = data(
      await manager.client.post(`/campaigns/${c.id}/reject`, { comment: "Fix the subject" }),
    );
    expect(rejected).toMatchObject({ status: "draft", approval_status: "rejected" });

    await o.client.post(`/campaigns/${c.id}/submit`, {});
    const approved = data(await manager.client.post(`/campaigns/${c.id}/approve`, { comment: "Looks good" }));
    expect(approved).toMatchObject({ status: "in_review", approval_status: "approved" });
    expect(approved.reviews.map((x: any) => x.action)).toEqual([
      "submitted",
      "rejected",
      "submitted",
      "approved",
    ]);

    // Any change clears the approval.
    await o.client.patch(`/campaigns/${c.id}`, { preheader: "Changed" });
    expect(data(await o.client.get(`/campaigns/${c.id}`))).toMatchObject({
      status: "draft",
      approval_status: null,
    });
    await o.client.post(`/campaigns/${c.id}/submit`, {});
    await manager.client.post(`/campaigns/${c.id}/approve`, {});
    // campaign_manager may launch (campaigns.send) once approved.
    expect(data(await builder.client.post(`/campaigns/${c.id}/launch`, {})).status).toBe("sending");
  });

  it("refuses review when approvals are off, and settings changes need campaigns.approve", async () => {
    const o = await sendingOrg("No Review Co");
    const { listId } = await seedList(o, 1);
    const c = await readyCampaign(o, listId);
    expectStatus(await o.client.post(`/campaigns/${c.id}/submit`, {}), 409);
    const builder = await addMember(env, o.client, "campaign_manager");
    expectStatus(
      await builder.client.put("/campaign-settings", { approval_required: true, confirm_threshold: 1 }),
      403,
    );
  });
});

describe("duplicate, archive and permissions", () => {
  it("duplicates into a new draft and archives only finished or draft campaigns", async () => {
    const o = await sendingOrg("Copy Co");
    const { listId } = await seedList(o, 1);
    const c = await readyCampaign(o, listId);
    const copy = data(await o.client.post(`/campaigns/${c.id}/duplicate`));
    expect(copy).toMatchObject({
      status: "draft",
      name: `${c.name} (copy)`,
      subject: c.subject,
      audience: c.audience,
    });
    await o.client.post(`/campaigns/${c.id}/launch`, {});
    expectStatus(await o.client.post(`/campaigns/${c.id}/archive`), 409);
    expect(data(await o.client.post(`/campaigns/${copy.id}/archive`)).archived_at).not.toBeNull();
    const list = data<any[]>(await o.client.get("/campaigns"));
    expect(list.map((x) => x.id)).toContain(c.id);
    expect(list.map((x) => x.id)).not.toContain(copy.id);
  });

  it("hides campaigns of brands a member cannot access, and content editors cannot send", async () => {
    const o = await sendingOrg("Brands Co");
    const other = data(await o.client.post("/brands", { name: "Second brand" }));
    const hidden = data(await o.client.post("/campaigns", { name: "Hidden", brand_id: other.id }));
    const limited = await addMember(env, o.client, "marketing_manager", {
      brand_access: "selected",
      brand_ids: [o.defaultBrandId],
    });
    expectStatus(await limited.client.get(`/campaigns/${hidden.id}`), 404);
    expect(data<any[]>(await limited.client.get("/campaigns")).map((x) => x.id)).not.toContain(hidden.id);
    const editor = await addMember(env, o.client, "content_editor");
    expectStatus(await editor.client.post(`/campaigns/${hidden.id}/launch`, {}), 403);
    expectStatus(await editor.client.post("/campaigns", { name: "X", brand_id: o.defaultBrandId }), 403);
  });
});

describe("campaign report (3d)", () => {
  it("ANL-02: counts delivery, bounces, complaints, opens, clicks and unsubscribes, by day, domain and link", async () => {
    const o = await sendingOrg("Report Co");
    const { listId } = await seedList(o, 10);
    const c = await readyCampaign(o, listId, { track_opens: true });
    await o.client.post(`/campaigns/${c.id}/launch`, {});
    await runDispatch(o.orgId, c.id);

    const msgs = (
      await env.owner.query<{ id: string; contact_id: string; html: string }>(
        `SELECT m.id, m.contact_id, p.html FROM messages m JOIN message_payloads p ON p.message_id = m.id
         WHERE m.source_id = $1 ORDER BY m.to_address`,
        [c.id],
      )
    ).rows;
    expect(msgs).toHaveLength(10);
    // Everything goes to the test inbox (capture mode), then the provider reports what happened.
    for (const m of msgs) expect(await env.services.messaging.deliver(o.orgId, m.id, false)).toBe("accepted");
    const captured = (
      await env.owner.query<{ id: string; message_id: string }>(
        "SELECT id, message_id FROM captured_emails WHERE message_id = ANY($1::uuid[])",
        [msgs.map((m) => m.id)],
      )
    ).rows;
    const cap = (i: number) => captured.find((x) => x.message_id === msgs[i]!.id)!.id;
    const simulate = async (i: number, type: string) =>
      expectStatus(await o.client.post(`/captured-emails/${cap(i)}/simulate`, { type }), 200);
    for (let i = 0; i < 8; i++) await simulate(i, "delivered");
    await simulate(7, "complained");
    await simulate(8, "bounced_hard");

    const person = { "user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36" };
    const open = (i: number) =>
      env.app.inject({
        method: "GET",
        url: new URL(/<img src="([^"]+\/public\/o\/[^"]+)"/.exec(msgs[i]!.html)![1]!).pathname,
        headers: person,
      });
    const click = (i: number) =>
      env.app.inject({
        method: "GET",
        url: new URL(/href="([^"]+\/public\/r\/[^"]+)"/.exec(msgs[i]!.html)![1]!).pathname,
        headers: person,
      });
    // People click a while after delivery (clicks within 10 seconds look like link scanners).
    env.clock.advance(60_000);
    for (let i = 0; i < 4; i++) expect((await open(i)).statusCode).toBe(200);
    expect((await click(0)).statusCode).toBe(302);
    expect((await click(0)).statusCode).toBe(302);
    expect((await click(1)).statusCode).toBe(302);
    // One recipient unsubscribes with one click.
    const unsub = /^<(.+)>$/.exec(
      (await env.owner.query("SELECT headers FROM captured_emails WHERE id = $1", [cap(2)])).rows[0].headers[
        "List-Unsubscribe"
      ],
    )![1]!;
    expectStatus(
      await env.app.inject({
        method: "POST",
        url: new URL(unsub).pathname + new URL(unsub).search,
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: "List-Unsubscribe=One-Click",
      }),
      200,
    );

    // Changes ask for a rollup a minute later (one pending job per campaign).
    const jobs = await env.owner.query("SELECT run_at FROM graphile_worker.jobs WHERE key = $1", [
      `rollup:${c.id}`,
    ]);
    expect(jobs.rows).toHaveLength(1);
    expect(await new RollupService(env.db, env.clock).rollup(o.orgId, "campaign", c.id)).toBe(
      "10 messages, 8 delivered, 2 clicked",
    );

    const r = data(await o.client.get(`/campaigns/${c.id}/report`));
    expect(r.counts).toEqual({
      recipients: 10,
      excluded: 0,
      queued: 10,
      sent: 10,
      delivered: 8,
      deferred: 0,
      bounced_hard: 1,
      bounced_soft: 0,
      complained: 1,
      rejected: 0,
      failed: 0,
      unsubscribed: 1,
      opened: 4,
      clicked: 2,
      clicks: 3,
    });
    expect(r.rates).toMatchObject({
      delivery_rate: 0.8,
      bounce_rate: 0.1,
      complaint_rate: 0.125,
      unsubscribe_rate: 0.125,
      open_rate: 0.5,
      click_rate: 0.25,
      click_to_open_rate: 0.5,
    });
    expect(r.by_link).toEqual([
      expect.objectContaining({ url: "https://shop.example.com/offer?x=1", clicked: 2, clicks: 3 }),
    ]);
    expect(r.by_domain).toEqual([
      { domain: "example.org", accepted: 10, delivered: 8, bounced: 1, complained: 1, opened: 4, clicked: 2 },
    ]);
    expect(r.by_day).toHaveLength(1);
    expect(r.by_day[0]).toMatchObject({ delivered: 8, bounced: 1, opened: 4, clicked: 2 });
    expect(r.metrics.open_rate.formula).toBe("Opened ÷ delivered");
    expect(r.metrics.opened.caveat).toMatch(/estimate/);

    // CSV export, with spreadsheet formulas neutralised.
    const csv = await o.client.get(`/campaigns/${c.id}/report.csv`);
    expectStatus(csv, 200);
    expect(csv.headers["content-type"]).toMatch(/^text\/csv/);
    expect(csv.headers["content-disposition"]).toMatch(
      /attachment; filename="campaign-report-campaign-0-[0-9]+\.csv"/,
    );
    expect(csv.body).toContain("Delivered,8,");
    expect(csv.body).toContain("https://shop.example.com/offer?x=1,2,3");

    // Without open tracking, opens are not reported (rather than shown as zero).
    const plain = await readyCampaign(o, listId);
    const pr = data(await o.client.get(`/campaigns/${plain.id}/report`));
    expect(pr.counts.opened).toBeNull();
    expect(pr.rates.open_rate).toBeNull();
    expect(pr.counts.sent).toBe(0);
    expect(pr.rates.delivery_rate).toBeNull();
  });
});

describe("engagement and send time (3c part 2)", () => {
  const person = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15";

  async function emailOf(campaignId: string, contactId: string) {
    return (
      await env.owner.query<{ id: string; html: string }>(
        `SELECT m.id, p.html FROM messages m JOIN message_payloads p ON p.message_id = m.id
         WHERE m.source_id = $1 AND m.contact_id = $2`,
        [campaignId, contactId],
      )
    ).rows[0]!;
  }
  const path = (u: string) => new URL(u).pathname;

  it("EML-04: tracked clicks go to the address once recorded; opens are recorded once; scanners do not count", async () => {
    const o = await sendingOrg("Engage Co");
    const { listId, contacts } = await seedList(o, 3);
    const c = await readyCampaign(o, listId, { track_opens: true });
    expect(c).toMatchObject({ track_clicks: true, track_opens: true, send_time: "organization" });
    await o.client.post(`/campaigns/${c.id}/launch`, {});
    await runDispatch(o.orgId, c.id);

    const who = contacts[0]!;
    const msg = await emailOf(c.id, who.id);
    const click = /href="(http:\/\/localhost:4000\/api\/v1\/public\/r\/[^"]+)"/.exec(msg.html)![1]!;
    const pixel = /<img src="(http:\/\/localhost:4000\/api\/v1\/public\/o\/[^"]+)"/.exec(msg.html)![1]!;
    // Our own links are not tracked.
    expect(msg.html).toContain("http://localhost:3000/unsubscribe?token=");

    const go = (url: string, method: "GET" | "HEAD" = "GET", ua: string | undefined = person) =>
      env.app.inject({ method, url: path(url), headers: ua ? { "user-agent": ua } : {} });

    // A link scanner first (HEAD): it still gets the address, but is kept apart.
    const scan = await go(click, "HEAD");
    expect(scan.statusCode).toBe(302);
    expect(scan.headers.location).toBe("https://shop.example.com/offer?x=1");
    // The person clicks twice.
    for (let i = 0; i < 2; i++) {
      const res = await go(click);
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe("https://shop.example.com/offer?x=1");
      expect(res.headers["cache-control"]).toBe("no-store");
    }
    const counts = await env.owner.query("SELECT clicks FROM link_clicks WHERE message_id = $1", [msg.id]);
    expect(counts.rows).toEqual([{ clicks: 2 }]);
    const events = await env.owner.query(
      "SELECT type, data->>'automated' AS automated FROM message_events WHERE message_id = $1 AND type IN ('clicked', 'opened') ORDER BY occurred_at",
      [msg.id],
    );
    expect(events.rows).toEqual([
      { type: "clicked", automated: "true" },
      { type: "clicked", automated: "false" },
    ]);

    // Opens: the pixel is a GIF and is recorded once.
    for (let i = 0; i < 2; i++) {
      const res = await go(pixel);
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toBe("image/gif");
    }
    const m = await env.owner.query("SELECT first_opened_at, first_clicked_at FROM messages WHERE id = $1", [
      msg.id,
    ]);
    expect(m.rows[0].first_opened_at).not.toBeNull();
    expect(m.rows[0].first_clicked_at).not.toBeNull();
    const outbox = await env.owner.query(
      "SELECT event_type, payload FROM outbox_events WHERE subject_id = $1 ORDER BY occurred_at",
      [msg.id],
    );
    expect(outbox.rows.map((r) => r.event_type)).toEqual(["message.clicked", "message.opened"]);
    expect(outbox.rows[0].payload).toMatchObject({
      contact_id: who.id,
      source_type: "campaign",
      source_id: c.id,
      url: "https://shop.example.com/offer?x=1",
    });

    // Both appear on the contact's timeline.
    await env.services.tracking.projectTimeline();
    const timeline = await env.owner.query(
      "SELECT type FROM contact_events WHERE contact_id = $1 AND type LIKE 'message.%' ORDER BY type",
      [who.id],
    );
    expect(timeline.rows.map((r) => r.type)).toEqual(["message.clicked", "message.opened"]);

    // Forged tokens, and the pixel's token used as a link, never redirect.
    const token = click.split("/").pop()!;
    const forged = token.slice(0, 10) + (token[10] === "A" ? "B" : "A") + token.slice(11);
    const bad = await env.app.inject({ method: "GET", url: `/api/v1/public/r/${forged}` });
    expect(bad.statusCode).toBe(404);
    expect(bad.headers.location).toBeUndefined();
    expect((await go(pixel.replace("/public/o/", "/public/r/"))).statusCode).toBe(404);
    // A forged pixel still answers with the GIF, and records nothing.
    expect((await env.app.inject({ method: "GET", url: `/api/v1/public/o/${forged}` })).statusCode).toBe(200);
  });

  it("leaves links alone when click tracking is off, and adds no pixel unless opens are tracked", async () => {
    const o = await sendingOrg("Plain Co");
    const { listId, contacts } = await seedList(o, 1);
    const c = await readyCampaign(o, listId, { track_clicks: false });
    await o.client.post(`/campaigns/${c.id}/launch`, {});
    await runDispatch(o.orgId, c.id);
    const msg = await emailOf(c.id, contacts[0]!.id);
    expect(msg.html).toContain('href="https://shop.example.com/offer?x=1"');
    expect(msg.html).not.toContain("/public/r/");
    expect(msg.html).not.toContain("/public/o/");
  });

  it("MSG-06: the hourly limit holds sending back and tries again later", async () => {
    const o = await sendingOrg("Rate Co");
    const base = {
      frequency_cap_count: 3,
      frequency_cap_days: 7,
      quiet_hours_start: null,
      quiet_hours_end: null,
    };
    expectStatus(await o.client.req("PUT", "/sending/policy", { ...base, max_per_hour: 50 }), 422);
    const p = data(await o.client.req("PUT", "/sending/policy", { ...base, max_per_hour: 100 }));
    expect(p.max_per_hour).toBe(100);
    const { listId } = await seedList(o, 150);
    const c = await readyCampaign(o, listId);
    await o.client.post(`/campaigns/${c.id}/launch`, {});
    expect(await dispatcher.dispatch(o.orgId, c.id)).toBe("snapshot: 150 recipients, 0 excluded");
    expect(await dispatcher.dispatch(o.orgId, c.id)).toBe("queued 100, 50 left");
    expect(await dispatcher.dispatch(o.orgId, c.id)).toBe("waiting (hourly limit reached)");
    const job = await env.owner.query("SELECT run_at FROM graphile_worker.jobs WHERE key = $1", [
      `campaign:${c.id}`,
    ]);
    expect(new Date(job.rows[0].run_at).getTime()).toBeGreaterThan(env.clock.now().getTime() + 4 * 60_000);
    // Without a limit the rest goes.
    expectStatus(await o.client.req("PUT", "/sending/policy", { ...base, max_per_hour: null }), 200);
    expect(await dispatcher.dispatch(o.orgId, c.id)).toBe("queued 50, 0 left");
  });

  it("MSG-06: the send tier's daily limit holds sending back until VEYRA or the review raises it", async () => {
    const o = await sendingOrg("Tier Co");
    const { listId } = await seedList(o, 600);
    const c = await readyCampaign(o, listId);
    await o.client.post(`/campaigns/${c.id}/launch`, {});
    expect(await dispatcher.dispatch(o.orgId, c.id)).toBe("snapshot: 600 recipients, 0 excluded");
    expect(await dispatcher.dispatch(o.orgId, c.id)).toBe("queued 500, 100 left");
    expect(await dispatcher.dispatch(o.orgId, c.id)).toBe("waiting (daily limit reached)");
    const job = await env.owner.query("SELECT run_at FROM graphile_worker.jobs WHERE key = $1", [
      `campaign:${c.id}`,
    ]);
    expect(new Date(job.rows[0].run_at).getTime()).toBeGreaterThan(env.clock.now().getTime() + 14 * 60_000);
    const home = data<any[]>(await o.client.get("/home/attention"));
    expect(home.map((i) => i.rule)).toContain("daily_limit_reached");
    const policy = data(await o.client.get("/sending/policy"));
    expect(policy.send_tier).toMatchObject({ tier: 0, daily_limit: 500 });

    await env.services.policies.setTier(o.orgId, 1, "test: reviewed by operations");
    expect(await dispatcher.dispatch(o.orgId, c.id)).toBe("queued 100, 0 left");
    const audit = await env.owner.query(
      "SELECT changes FROM audit_logs WHERE organization_id = $1 AND action = 'sending.tier_changed'",
      [o.orgId],
    );
    expect(audit.rows[0].changes).toMatchObject({
      tier: { from: 0, to: 1 },
      daily_limit: { from: 500, to: 2000 },
    });
  });

  // Last in the file: it moves the test clock forward by most of a day.
  it("CMP-06: sends at the same clock time in each contact's time zone", async () => {
    const o = await sendingOrg("Local Co");
    const { listId, contacts } = await seedList(o, 3);
    const [india, newYork, unknown] = contacts as [
      (typeof contacts)[0],
      (typeof contacts)[0],
      (typeof contacts)[0],
    ];
    await env.owner.query("UPDATE contacts SET time_zone = 'Asia/Kolkata' WHERE id = $1", [india.id]);
    await env.owner.query("UPDATE contacts SET time_zone = 'America/New_York' WHERE id = $1", [newYork.id]);

    // A clock time that UTC+14 reaches in 2 minutes, chosen in the organization's zone (Berlin).
    const wall = wallTime(new Date(env.clock.now().getTime() + 2 * 60_000 + 59_000), "Etc/GMT-14");
    const start = zonedInstant(wall, "Etc/GMT-14");
    const scheduledAt = zonedInstant(wall, "Europe/Berlin");

    // Contact-local sending needs a time, and one far enough ahead.
    const draft = await readyCampaign(o, listId, { send_time: "contact_local" });
    const blocked = data(await o.client.get(`/campaigns/${draft.id}/readiness`));
    expect(blocked.blocking.map((b: { code: string }) => b.code)).toContain("local_time_needs_schedule");
    const soon = new Date(env.clock.now().getTime() + 30 * 60_000).toISOString();
    expectStatus(await o.client.patch(`/campaigns/${draft.id}`, { scheduled_at: soon }), 200);
    const tooSoon = data(await o.client.get(`/campaigns/${draft.id}/readiness`));
    expect(tooSoon.blocking.map((b: { code: string }) => b.code)).toContain("schedule_in_past");

    const c = await readyCampaign(o, listId, {
      send_time: "contact_local",
      scheduled_at: scheduledAt.toISOString(),
    });
    expect(data(await o.client.post(`/campaigns/${c.id}/launch`, {})).status).toBe("scheduled");
    const job = await env.owner.query("SELECT run_at FROM graphile_worker.jobs WHERE key = $1", [
      `campaign:${c.id}`,
    ]);
    expect(new Date(job.rows[0].run_at).toISOString()).toBe(start.toISOString());
    expect(await dispatcher.dispatch(o.orgId, c.id)).toBe("skipped (not due)");

    env.clock.advance(start.getTime() + 1000 - env.clock.now().getTime());
    expect(await dispatcher.dispatch(o.orgId, c.id)).toBe("snapshot: 3 recipients, 0 excluded");
    const due = (
      await env.owner.query<{ contact_id: string; send_at: Date }>(
        "SELECT contact_id, send_at FROM campaign_recipients WHERE campaign_id = $1",
        [c.id],
      )
    ).rows;
    const at = (id: string) => due.find((d) => d.contact_id === id)!.send_at.toISOString();
    expect(at(india.id)).toBe(zonedInstant(wall, "Asia/Kolkata").toISOString());
    expect(at(newYork.id)).toBe(zonedInstant(wall, "America/New_York").toISOString());
    expect(at(unknown.id)).toBe(scheduledAt.toISOString());

    // Nobody is due yet (India is the earliest of the three): the next run waits for India.
    expect(await dispatcher.dispatch(o.orgId, c.id)).toBe("queued 0, 3 left");
    const next = await env.owner.query("SELECT run_at FROM graphile_worker.jobs WHERE key = $1", [
      `campaign:${c.id}`,
    ]);
    expect(new Date(next.rows[0].run_at).toISOString()).toBe(at(india.id));

    for (const [id, left] of [
      [india.id, 2],
      [unknown.id, 1],
      [newYork.id, 0],
    ] as const) {
      env.clock.advance(new Date(at(id)).getTime() + 1000 - env.clock.now().getTime());
      expect(await dispatcher.dispatch(o.orgId, c.id)).toBe(`queued 1, ${left} left`);
    }
    const done = await env.owner.query("SELECT status FROM campaigns WHERE id = $1", [c.id]);
    expect(done.rows[0].status).toBe("completed");
  });
});

describe("A/B subject-line test (Phase 7, CMP-09)", () => {
  const abTest = { subject_b: "Last chance this week", test_percent: 20, metric: "opens", wait_hours: 4 };

  it("checks the settings and what the test needs before launch", async () => {
    const o = await sendingOrg("Ab Rules Co");
    const { listId } = await seedList(o, 20);
    const c = await readyCampaign(o, listId);
    expectStatus(
      await o.client.patch(`/campaigns/${c.id}`, { ab_test: { ...abTest, test_percent: 5 } }),
      422,
    );
    expectStatus(
      await o.client.patch(`/campaigns/${c.id}`, { ab_test: { ...abTest, wait_hours: 100 } }),
      422,
    );
    expectStatus(
      await o.client.patch(`/campaigns/${c.id}`, {
        ab_test: { ...abTest, subject_b: "Hello {{ contact.first_name | default: 'there' }}" },
        track_opens: false,
      }),
      200,
    );
    const r = data(await o.client.get(`/campaigns/${c.id}/readiness`));
    const codes = r.blocking.map((b: any) => b.code);
    expect(codes).toContain("ab_subject_b");
    expect(codes).toContain("ab_needs_tracking");
    expect(r.warnings.map((w: any) => w.code)).toContain("ab_small_audience");
    // Subject B gets the same personalization checks as subject A.
    expectStatus(
      await o.client.patch(`/campaigns/${c.id}`, {
        ab_test: { ...abTest, subject_b: "Hi {{ contact.no_such_field }}" },
      }),
      200,
    );
    const r2 = data(await o.client.get(`/campaigns/${c.id}/readiness`));
    expect(r2.blocking.map((b: any) => b.code)).toContain("ab_subject_b_issues");

    // Under 100 recipients no test runs: everyone gets subject A and the report says why.
    expectStatus(await o.client.patch(`/campaigns/${c.id}`, { ab_test: abTest, track_opens: true }), 200);
    expectStatus(await o.client.post(`/campaigns/${c.id}/launch`, {}), 200);
    await runDispatch(o.orgId, c.id);
    const report = data(await o.client.get(`/campaigns/${c.id}/report`));
    expect(report.ab.result.reason).toContain("Fewer than 100");
    const { rows } = await env.owner.query("SELECT DISTINCT subject FROM messages WHERE source_id = $1", [
      c.id,
    ]);
    expect(rows.some((x) => x.subject === abTest.subject_b)).toBe(false);
  });

  it("sends A and B to test groups, waits, then sends the winning subject to everyone else", async () => {
    const o = await sendingOrg("Ab Test Co");
    const { listId } = await seedList(o, 300);
    const c = await readyCampaign(o, listId, { track_opens: true, ab_test: abTest });
    expect(c.ab_test).toMatchObject(abTest);
    expectStatus(await o.client.post(`/campaigns/${c.id}/launch`, {}), 200);
    expect(await dispatcher.dispatch(o.orgId, c.id)).toBe("snapshot: 300 recipients, 0 excluded");

    const groups = async () =>
      Object.fromEntries(
        (
          await env.owner.query<{ variant: string; status: string; n: number }>(
            "SELECT variant, status, count(*)::int AS n FROM campaign_recipients WHERE campaign_id = $1 GROUP BY 1, 2",
            [c.id],
          )
        ).rows.map((x) => [`${x.variant}:${x.status}`, x.n]),
      );
    const g = await groups();
    const tested = (g["a:pending"] ?? 0) + (g["b:pending"] ?? 0);
    // About 20% of 300 in the two test groups, the rest held.
    expect(tested).toBeGreaterThan(30);
    expect(tested).toBeLessThan(90);
    expect(g["rest:held"]).toBe(300 - tested);

    const first = await dispatcher.dispatch(o.orgId, c.id);
    expect(first).toMatch(new RegExp(`^queued ${tested}, testing until `));
    // Waiting: nothing more goes out before the decision time.
    expect(await dispatcher.dispatch(o.orgId, c.id)).toMatch(/^testing until /);
    const waiting = data(await o.client.get(`/campaigns/${c.id}`));
    expect(waiting.status).toBe("sending");
    expect(waiting.status_reason).toContain("Testing subject lines");

    // The emails of each group carry their own subject.
    const subjects = (
      await env.owner.query<{ variant: string; subject: string; id: string }>(
        `SELECT r.variant, m.subject, m.id FROM campaign_recipients r JOIN messages m ON m.id = r.message_id
         WHERE r.campaign_id = $1`,
        [c.id],
      )
    ).rows;
    expect(subjects.filter((x) => x.variant === "b").every((x) => x.subject === abTest.subject_b)).toBe(true);
    expect(subjects.filter((x) => x.variant === "a").every((x) => x.subject.startsWith("Hello "))).toBe(true);

    // Every test email is delivered; B's are all opened, A's are not.
    await env.owner.query("UPDATE messages SET status = 'delivered' WHERE id = ANY($1::uuid[])", [
      subjects.map((x) => x.id),
    ]);
    await env.owner.query("UPDATE messages SET first_opened_at = now() WHERE id = ANY($1::uuid[])", [
      subjects.filter((x) => x.variant === "b").map((x) => x.id),
    ]);
    const live = data(await o.client.get(`/campaigns/${c.id}/report`)).ab;
    expect(live.winner).toBeNull();
    expect(live.live.b.rate).toBe(1);
    expect(live.live.a.rate).toBe(0);

    // Four hours pass (the user stays signed in: sessions end after 30 idle minutes).
    const decideAt = new Date(waiting.ab_decide_at).getTime();
    let result = "";
    for (let i = 0; i < 13 && !result.startsWith("queued"); i++) {
      env.clock.advance(20 * 60_000);
      result = await dispatcher.dispatch(o.orgId, c.id);
      expect(result.startsWith("queued")).toBe(env.clock.now().getTime() >= decideAt);
      expectStatus(await o.client.get(`/campaigns/${c.id}`), 200);
    }
    expect(result).toBe(`queued ${300 - tested}, 0 left`);
    const after = await groups();
    expect(after["rest:held"]).toBeUndefined();
    const rest = (
      await env.owner.query<{ subject: string }>(
        `SELECT DISTINCT m.subject FROM campaign_recipients r JOIN messages m ON m.id = r.message_id
         WHERE r.campaign_id = $1 AND r.variant = 'rest'`,
        [c.id],
      )
    ).rows;
    expect(rest).toEqual([{ subject: abTest.subject_b }]);

    const report = data(await o.client.get(`/campaigns/${c.id}/report`));
    expect(report.ab).toMatchObject({ winner: "b", live: null });
    expect(report.ab.result.reason).toBe("Subject B had the higher open rate");
    expect(data(await o.client.get(`/campaigns/${c.id}`)).status).toBe("completed");
    const audit = await env.owner.query(
      "SELECT changes FROM audit_logs WHERE subject_id = $1 AND action = 'campaign.ab_decided'",
      [c.id],
    );
    expect(audit.rows[0].changes.winner).toBe("b");
  });

  it("cancelling skips the held recipients too", async () => {
    const o = await sendingOrg("Ab Cancel Co");
    const { listId } = await seedList(o, 150);
    const c = await readyCampaign(o, listId, { track_opens: true, ab_test: abTest });
    expectStatus(await o.client.post(`/campaigns/${c.id}/launch`, {}), 200);
    await dispatcher.dispatch(o.orgId, c.id);
    await dispatcher.dispatch(o.orgId, c.id);
    expectStatus(await o.client.post(`/campaigns/${c.id}/cancel`), 200);
    const { rows } = await env.owner.query(
      "SELECT count(*)::int AS n FROM campaign_recipients WHERE campaign_id = $1 AND status IN ('held', 'pending')",
      [c.id],
    );
    expect(rows[0].n).toBe(0);
  });
});
