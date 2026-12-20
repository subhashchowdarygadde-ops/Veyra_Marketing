import { starterDocument } from "@veyra-marketing/content-model";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { JourneyEngine, emptyDefinition, validate, type Node } from "../src/modules/journeys/index.js";
import {
  Definition,
  addDays,
  dueDateRuns,
  localDate,
  nextTimeOfDay,
} from "../src/modules/journeys/domain/definition.js";
import { DAY, HOUR } from "../src/shared/clock.js";
import {
  Client,
  addMember,
  createTestEnv,
  data,
  expectStatus,
  ownerWithOrg,
  type TestEnv,
} from "./helpers.js";

/**
 * Journeys (Phase 4 slice 4a): the definition and its validator, drafts and immutable published
 * versions, entry rules, the engine's steps, waits, conditions, goals and failures, and the brief's
 * e-book journey (J4) at the API level.
 */

let env: TestEnv;
let anon: Client;

beforeAll(async () => {
  env = await createTestEnv({ DNS_TEST_DOMAINS: "true" });
  anon = new Client(env.app);
});
afterAll(async () => env?.close());

// Each test moves the clock forward through waits; the next one starts at the real time again, as
// the domain events it routes carry the database's time.
let advanced = 0;
const advance = (ms: number) => {
  env.clock.advance(ms);
  advanced += ms;
};
/** API calls run at the real time: sessions expire when the clock jumps days ahead. */
async function realTime<T>(fn: () => Promise<T>): Promise<T> {
  env.clock.advance(-advanced);
  try {
    return await fn();
  } finally {
    env.clock.advance(advanced);
  }
}
afterEach(() => {
  env.clock.advance(-advanced);
  advanced = 0;
});

const engine = () => env.services.journeyEngine;

function readyDoc() {
  const d = starterDocument();
  for (const s of d.sections)
    for (const c of s.columns) {
      c.blocks = c.blocks.filter((b) => b.type !== "logo");
      for (const b of c.blocks) if (b.type === "button") b.url = "https://shop.example.com/offer";
    }
  return d;
}

/** An organization ready to send, with a template and a published form with email consent. */
async function setup(name: string) {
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
  const template = async (subject: string) =>
    data(
      await o.client.post("/email-templates", {
        name: subject,
        brand_id: o.defaultBrandId,
        subject,
        preheader: "",
        document: readyDoc(),
      }),
    ).id as string;
  const form = data(
    await o.client.post("/forms", {
      name: "E-book",
      brand_id: o.defaultBrandId,
      definition: {
        title: "Get the e-book",
        submit_label: "Send it",
        fields: [
          { id: "email", type: "email", label: "Email", required: true, maps_to: "email" },
          {
            id: "news",
            type: "consent",
            label: "News",
            consent: { channel: "email", topic_id: null, text: "Send me news by email." },
          },
        ],
      },
      settings: {},
    }),
  );
  expectStatus(await o.client.post(`/forms/${form.id}/publish`), 200);
  const tag = data(await o.client.post("/tags", { name: "ebook" })).id as string;
  const submit = async (email: string) => {
    const res = await anon.req("POST", `/public/forms/${form.public_key}/submit`, {
      values: { email, news: true },
      elapsed_ms: 5000,
    });
    expect(res.statusCode).toBeLessThan(300);
    const contacts = data<any[]>(await o.client.get(`/contacts?q=${encodeURIComponent(email)}`));
    return contacts[0].id as string;
  };
  return { ...o, senderId: sender.id as string, template, formId: form.id as string, tag, submit };
}
type Org = Awaited<ReturnType<typeof setup>>;

/** Routes every pending domain event (as the worker's every-minute job does). */
async function route() {
  const total = { entered: 0, resumed: 0 };
  for (let i = 0; i < 50; i++) {
    const r = await engine().route(5000);
    total.entered += r.entered;
    total.resumed += r.resumed;
    if (r.events === 0) break;
  }
  return total;
}

async function runsOf(o: Org, journeyId: string) {
  return realTime(async () => data<any[]>(await o.client.get(`/journeys/${journeyId}/runs`)));
}

async function trace(o: Org, runId: string) {
  return realTime(async () => data<any>(await o.client.get(`/journey-runs/${runId}`)));
}

async function journey(o: Org, def: Partial<Definition>, publish = true) {
  const j = data(
    await o.client.post("/journeys", { name: `Journey ${Math.random()}`, brand_id: o.defaultBrandId }),
  );
  const saved = await o.client.patch(`/journeys/${j.id}`, { draft: { ...emptyDefinition(), ...def } });
  expectStatus(saved, 200);
  if (publish) expectStatus(await o.client.post(`/journeys/${j.id}/publish`), 200);
  return data(saved) as { id: string; version: number };
}

const email = (id: string, template: string, sender: string, next: string | null): Node => ({
  id,
  type: "send_email",
  template_id: template,
  sender_identity_id: sender,
  track_clicks: true,
  track_opens: false,
  next,
});

describe("journey definitions", () => {
  const base = { ...emptyDefinition(), trigger: { type: "contact_created" as const } };

  it("finds loops, unreachable steps, missing links and email references", () => {
    const d = Definition.parse({
      ...base,
      start: "a",
      nodes: [
        { id: "a", type: "wait", duration: { amount: 1, unit: "days" }, next: "b" },
        {
          id: "b",
          type: "condition",
          condition: { type: "clicked_email", node_id: "a" },
          yes: "a",
          no: "zz",
        },
        { id: "c", type: "exit" },
      ],
    });
    const messages = validate(d).map((i) => i.message);
    expect(messages).toEqual(
      expect.arrayContaining([
        "Goes to a step that does not exist (zz)",
        '"a" is not an email step of this journey',
        "Steps cannot lead back to an earlier step",
        "Nothing leads to this step",
      ]),
    );
  });

  it("asks for a trigger and a first step", () => {
    expect(validate(emptyDefinition()).map((i) => i.path)).toEqual(["trigger", "nodes"]);
  });

  it("finds the next time of day in a time zone, on the chosen weekdays", () => {
    // Thursday 17 Dec 2026, 09:00 UTC = 14:30 in Kolkata.
    const from = new Date("2026-12-17T09:00:00Z");
    expect(nextTimeOfDay(from, "15:00", [], "Asia/Kolkata").toISOString()).toBe("2026-12-17T09:30:00.000Z");
    expect(nextTimeOfDay(from, "09:00", [], "Asia/Kolkata").toISOString()).toBe("2026-12-18T03:30:00.000Z");
    expect(nextTimeOfDay(from, "09:00", ["mon"], "Europe/Berlin").toISOString()).toBe(
      "2026-12-21T08:00:00.000Z",
    );
  });
});

describe("drafts and versions", () => {
  it("saves drafts with a version check, validates references and publishes immutable versions", async () => {
    const o = await setup("Drafts Co");
    const t = await o.template("Welcome");
    const j = data(await o.client.post("/journeys", { name: "Welcome", brand_id: o.defaultBrandId }));
    expect(j).toMatchObject({ status: "draft", published_version: null, version: 1 });
    expect(j.issues.length).toBeGreaterThan(0);

    const missing = "00000000-0000-4000-8000-000000000001";
    const draft = {
      ...emptyDefinition(),
      trigger: { type: "tag_added", tag_id: missing },
      start: "send",
      nodes: [email("send", t, o.senderId, null)],
    };
    const saved = data(await o.client.patch(`/journeys/${j.id}`, { draft, version: 1 }));
    expect(saved.version).toBe(2);
    expectStatus(await o.client.patch(`/journeys/${j.id}`, { name: "Old", version: 1 }), 409);
    expectStatus(
      await o.client.patch(`/journeys/${j.id}`, { draft: { ...draft, nodes: [{ id: "x", type: "nope" }] } }),
      422,
    );

    const v = data(await o.client.post(`/journeys/${j.id}/validate`));
    expect(v.issues.map((i: any) => i.message)).toEqual([
      `Tag ${missing} is missing, archived or belongs to another brand`,
    ]);
    expectStatus(await o.client.post(`/journeys/${j.id}/publish`), 422);

    expectStatus(
      await o.client.patch(`/journeys/${j.id}`, {
        draft: { ...draft, trigger: { type: "tag_added", tag_id: o.tag } },
      }),
      200,
    );
    const published = data(await o.client.post(`/journeys/${j.id}/publish`));
    expect(published).toMatchObject({
      status: "active",
      trigger_type: "tag_added",
      published_version: { number: 1 },
    });

    // The version holds the email as it was; changing the template later does not change it.
    expectStatus(await o.client.patch(`/email-templates/${t}`, { subject: "Changed" }), 200);
    const versions = data<any[]>(await o.client.get(`/journeys/${j.id}/versions`));
    expect(versions).toHaveLength(1);
    expect(versions[0].definition.nodes[0].content.subject).toBe("Welcome");

    const list = data<any[]>(await o.client.get("/journeys"));
    expect(list.find((x) => x.id === j.id)).toMatchObject({ published_version: 1, active_runs: 0 });
    const audit = await env.owner.query(
      "SELECT action FROM audit_logs WHERE subject_id = $1 ORDER BY occurred_at",
      [j.id],
    );
    expect(audit.rows.map((r) => r.action)).toEqual([
      "journey.created",
      "journey.updated",
      "journey.updated",
      "journey.published",
    ]);
  });

  it("needs journeys.publish to publish, and hides journeys of other brands", async () => {
    const o = await setup("Perms Co");
    const j = await journey(
      o,
      { trigger: { type: "contact_created" }, start: "end", nodes: [{ id: "end", type: "exit" }] },
      false,
    );
    const viewer = await addMember(env, o.client, "viewer");
    expectStatus(await viewer.client.get(`/journeys/${j.id}`), 200);
    expectStatus(await viewer.client.post(`/journeys/${j.id}/publish`), 403);
    const brand = data(await o.client.post("/brands", { name: "Other brand" }));
    const scoped = await addMember(env, o.client, "marketing_manager", {
      brand_access: "selected",
      brand_ids: [brand.id],
    });
    expectStatus(await scoped.client.get(`/journeys/${j.id}`), 404);
  });
});

describe("the e-book journey (J4)", () => {
  it("runs form → tag → email → wait → branch on click → email → wait → goal, step by step", async () => {
    const o = await setup("Ebook Co");
    const [first, clicked, notClicked] = [
      await o.template("Your e-book"),
      await o.template("Great, more for you"),
      await o.template("Did you see it?"),
    ];
    const j = await journey(o, {
      trigger: { type: "form_submitted", form_id: o.formId },
      goal: { type: "lifecycle_stage", in: ["customer"] },
      start: "tag",
      nodes: [
        { id: "tag", type: "add_tag", tag_id: o.tag, next: "ebook" },
        email("ebook", first, o.senderId, "wait2"),
        { id: "wait2", type: "wait", duration: { amount: 2, unit: "days" }, next: "clicked" },
        {
          id: "clicked",
          type: "condition",
          condition: { type: "clicked_email", node_id: "ebook" },
          yes: "more",
          no: "nudge",
        },
        email("more", clicked, o.senderId, "wait3"),
        email("nudge", notClicked, o.senderId, "wait3"),
        { id: "wait3", type: "wait", duration: { amount: 3, unit: "days" }, next: null },
      ],
    });

    const emailA = `a.${Date.now()}@example.org`;
    const a = await o.submit(emailA);
    const b = await o.submit(`b.${Date.now()}@example.org`);
    expect((await route()).entered).toBe(2);
    const runs = await runsOf(o, j.id);
    const runA = runs.find((r) => r.contact_id === a)!;
    const runB = runs.find((r) => r.contact_id === b)!;
    expect(runA).toMatchObject({ status: "active", version: 1, current_node: "tag" });

    expect(await engine().step(o.orgId, runA.id)).toMatch(/^waiting until/);
    expect(await engine().step(o.orgId, runB.id)).toMatch(/^waiting until/);
    let t = await trace(o, runA.id);
    expect(t.steps.map((s: any) => [s.node_id, s.outcome, s.reason])).toEqual([
      ["tag", "done", "Tag added"],
      ["ebook", "done", "Email queued"],
      ["wait2", "waiting", "Waiting"],
    ]);
    expect(t).toMatchObject({ status: "waiting", current_node: "wait2" });
    const msgA = t.steps[1].message_id;
    const msg = await env.owner.query(
      "SELECT source_type, source_id, idempotency_key, subject FROM messages WHERE id = $1",
      [msgA],
    );
    expect(msg.rows[0]).toMatchObject({
      source_type: "journey",
      source_id: j.id,
      idempotency_key: `journey:${runA.id}:ebook`,
      subject: "Your e-book",
    });
    const tags = data<any>(await o.client.get(`/contacts/${a}`)).tags.map((x: any) => x.id);
    expect(tags).toContain(o.tag);

    // A clicks the first email; B does not.
    await env.owner.query("UPDATE messages SET first_clicked_at = now() WHERE id = $1", [msgA]);
    expect(await engine().step(o.orgId, runA.id)).toBe("skipped (not due)");
    advance(2 * DAY + HOUR);
    await engine().step(o.orgId, runA.id);
    await engine().step(o.orgId, runB.id);
    t = await trace(o, runA.id);
    expect(t.steps.slice(3).map((s: any) => [s.node_id, s.outcome, s.reason])).toEqual([
      ["wait2", "done", "Waited"],
      ["clicked", "done", "Yes"],
      ["more", "done", "Email queued"],
      ["wait3", "waiting", "Waiting"],
    ]);
    const tb = await trace(o, runB.id);
    expect(tb.steps.slice(3).map((s: any) => [s.node_id, s.reason])).toEqual([
      ["wait2", "Waited"],
      ["clicked", "No"],
      ["nudge", "Email queued"],
      ["wait3", "Waiting"],
    ]);

    // A becomes a customer: the goal ends the run. B reaches the end.
    await realTime(async () =>
      expectStatus(await o.client.patch(`/contacts/${a}`, { lifecycle_stage: "customer" }), 200),
    );
    advance(3 * DAY + HOUR);
    expect(await engine().step(o.orgId, runA.id)).toBe("goal reached");
    expect(await engine().step(o.orgId, runB.id)).toBe("completed");
    expect((await trace(o, runA.id)).status).toBe("goal_reached");
    expect(await trace(o, runB.id)).toMatchObject({
      status: "completed",
      end_reason: "Reached the end of the journey",
    });

    const events = await env.owner.query(
      "SELECT event_type, count(*)::int AS n FROM outbox_events WHERE organization_id = $1 AND event_type LIKE 'journey.%' GROUP BY 1 ORDER BY 1",
      [o.orgId],
    );
    expect(events.rows).toEqual([
      { event_type: "journey.entered", n: 2 },
      { event_type: "journey.exited", n: 1 },
      { event_type: "journey.goal_reached", n: 1 },
      { event_type: "journey.published", n: 1 },
    ]);

    // Entry rule "once": submitting the form again does not start a second run.
    await realTime(() => o.submit(emailA));
    expect((await route()).entered).toBe(0);
  });
});

describe("the engine", () => {
  it("keeps contacts on the version they entered when a new version is published (JRN-06)", async () => {
    const o = await setup("Versions Co");
    const j = await journey(o, {
      trigger: { type: "form_submitted", form_id: o.formId },
      start: "wait",
      nodes: [
        { id: "wait", type: "wait", duration: { amount: 2, unit: "days" }, next: "tag" },
        { id: "tag", type: "add_tag", tag_id: o.tag, next: null },
      ],
    });
    const early = await o.submit(`early.${Date.now()}@example.org`);
    await route();
    const [r1] = await runsOf(o, j.id);
    expect(await engine().step(o.orgId, r1.id)).toMatch(/^waiting/);

    // v2 removes the wait.
    expectStatus(
      await o.client.patch(`/journeys/${j.id}`, {
        draft: {
          ...emptyDefinition(),
          trigger: { type: "form_submitted", form_id: o.formId },
          start: "tag",
          nodes: [{ id: "tag", type: "add_tag", tag_id: o.tag, next: null }],
        },
      }),
      200,
    );
    expectStatus(await o.client.post(`/journeys/${j.id}/publish`), 200);
    const late = await o.submit(`late.${Date.now()}@example.org`);
    await route();
    const runs = await runsOf(o, j.id);
    const r2 = runs.find((r) => r.contact_id === late)!;
    expect(r2.version).toBe(2);
    expect(await engine().step(o.orgId, r2.id)).toBe("completed");
    expect(runs.find((r) => r.contact_id === early)).toMatchObject({ version: 1, status: "waiting" });
    const versions = data<any[]>(await o.client.get(`/journeys/${j.id}/versions`));
    expect(versions.map((v) => [v.number, v.active_runs])).toEqual([
      [2, 0],
      [1, 1],
    ]);
    advance(2 * DAY + HOUR);
    expect(await engine().step(o.orgId, r1.id)).toBe("completed");
    expect((await trace(o, r1.id)).steps.map((s: any) => s.node_id)).toEqual(["wait", "wait", "tag"]);
  });

  it("waits for an event until it happens or the timeout, and skips emails a contact may not get", async () => {
    const o = await setup("Waits Co");
    const t = await o.template("Hello");
    const vip = data(await o.client.post("/tags", { name: "vip" })).id;
    const j = await journey(o, {
      trigger: { type: "tag_added", tag_id: o.tag },
      entry: { mode: "every_time", period_days: null },
      start: "await",
      nodes: [
        {
          id: "await",
          type: "wait_for_event",
          event: { type: "tag_added", tag_id: vip },
          timeout: { amount: 1, unit: "days" },
          next: "hello",
          timeout_next: "gone",
        },
        email("hello", t, o.senderId, null),
        { id: "gone", type: "exit" },
      ],
    });
    // Contacts created through the API have no consent: the email is skipped with the reason.
    const c1 = data(await o.client.post("/contacts", { email: `w1.${Date.now()}@example.org` })).id;
    const c2 = data(await o.client.post("/contacts", { email: `w2.${Date.now()}@example.org` })).id;
    for (const c of [c1, c2]) expectStatus(await o.client.post(`/contacts/${c}/tags`, { add: [o.tag] }), 200);
    expect((await route()).entered).toBe(2);
    const runs = await runsOf(o, j.id);
    for (const r of runs) expect(await engine().step(o.orgId, r.id)).toMatch(/^waiting until/);
    const r1 = runs.find((r) => r.contact_id === c1)!;
    const r2 = runs.find((r) => r.contact_id === c2)!;
    expect((await trace(o, r1.id)).wait).toMatchObject({ node_id: "await", event_type: "contact.tag_added" });

    expectStatus(await o.client.post(`/contacts/${c1}/tags`, { add: [vip] }), 200);
    expect((await route()).resumed).toBe(1);
    expect(await engine().step(o.orgId, r1.id)).toBe("completed");
    const t1 = await trace(o, r1.id);
    expect(t1.steps.map((s: any) => [s.node_id, s.outcome, s.reason])).toEqual([
      ["await", "waiting", "Waiting for tag added"],
      ["await", "done", "The event happened"],
      ["hello", "skipped", expect.any(String)],
    ]);
    expect(t1.wait).toBeNull();

    advance(DAY + HOUR);
    expect(await engine().step(o.orgId, r2.id)).toBe("exited");
    expect((await trace(o, r2.id)).steps.map((s: any) => s.reason)).toEqual([
      "Waiting for tag added",
      "Timed out: the event did not happen",
      "Reached an exit step",
    ]);
  });

  it("holds runs while the journey is paused, retries failing steps and then stops the run as failed", async () => {
    const o = await setup("Failures Co");
    const t = await o.template("Hello");
    const j = await journey(o, {
      trigger: { type: "form_submitted", form_id: o.formId },
      start: "hello",
      nodes: [email("hello", t, o.senderId, null)],
    });
    await o.submit(`f.${Date.now()}@example.org`);
    await route();
    const [run] = await runsOf(o, j.id);

    expectStatus(await o.client.post(`/journeys/${j.id}/pause`), 200);
    expect(await engine().step(o.orgId, run.id)).toBe("held (journey paused)");
    expect((await o.submit(`g.${Date.now()}@example.org`)) && (await route()).entered).toBe(0);
    expectStatus(await o.client.post(`/journeys/${j.id}/resume`), 200);
    const job = await env.owner.query("SELECT 1 FROM graphile_worker.jobs WHERE key = $1", [
      `journey-run:${run.id}`,
    ]);
    expect(job.rowCount).toBe(1);

    const broken = new JourneyEngine(env.db, env.clock, {
      ...env.services.journeyPorts,
      queue: () => Promise.reject(new Error("provider down")),
    });
    await expect(broken.step(o.orgId, run.id)).rejects.toThrow("provider down");
    expect((await trace(o, run.id)).steps).toEqual([]);
    expect(await broken.step(o.orgId, run.id, { lastAttempt: true })).toBe("failed (provider down)");
    const tr = await trace(o, run.id);
    expect(tr.status).toBe("failed");
    expect(tr.steps).toMatchObject([
      { node_id: "hello", outcome: "failed", reason: "The step failed after 5 attempts: provider down" },
    ]);
    const failed = await env.owner.query(
      "SELECT payload FROM outbox_events WHERE event_type = 'journey.step_failed' AND subject_id = $1",
      [run.id],
    );
    expect(failed.rows[0].payload).toMatchObject({ node_id: "hello", run_id: run.id });

    expectStatus(await o.client.post(`/journeys/${j.id}/archive`), 409);
    expectStatus(await o.client.post(`/journeys/${j.id}/pause`), 200);
    expect(data(await o.client.post(`/journeys/${j.id}/archive`)).status).toBe("archived");
  });

  it("cancels a run on request", async () => {
    const o = await setup("Cancel Co");
    const j = await journey(o, {
      trigger: { type: "form_submitted", form_id: o.formId },
      start: "wait",
      nodes: [{ id: "wait", type: "wait", duration: { amount: 1, unit: "days" }, next: null }],
    });
    await o.submit(`c.${Date.now()}@example.org`);
    await route();
    const [run] = await runsOf(o, j.id);
    await engine().step(o.orgId, run.id);
    expect(data(await o.client.post(`/journey-runs/${run.id}/cancel`))).toMatchObject({
      status: "cancelled",
      end_reason: "Cancelled by a person",
    });
    expectStatus(await o.client.post(`/journey-runs/${run.id}/cancel`), 409);
    expect(await engine().step(o.orgId, run.id)).toBe("skipped (cancelled)");
  });
});

describe("monitoring, retries, migration and test runs (4c)", () => {
  it("counts contacts per step, alerts Home about failures, and retries a failed contact", async () => {
    const o = await setup("Monitor Co");
    const t = await o.template("Hello");
    const j = await journey(o, {
      trigger: { type: "form_submitted", form_id: o.formId },
      start: "tag",
      nodes: [
        { id: "tag", type: "add_tag", tag_id: o.tag, next: "hello" },
        email("hello", t, o.senderId, "wait"),
        { id: "wait", type: "wait", duration: { amount: 1, unit: "days" }, next: null },
      ],
    });
    await o.submit(`m1.${Date.now()}@example.org`);
    await o.submit(`m2.${Date.now()}@example.org`);
    await route();
    const [r1, r2] = await runsOf(o, j.id);
    expect(await engine().step(o.orgId, r1!.id)).toMatch(/^waiting/);
    const broken = new JourneyEngine(env.db, env.clock, {
      ...env.services.journeyPorts,
      queue: () => Promise.reject(new Error("provider down")),
    });
    expect(await broken.step(o.orgId, r2!.id, { lastAttempt: true })).toBe("failed (provider down)");
    // The failed run stopped where it was saved: at the first step, since the job rolled back.
    expect((await trace(o, r2!.id)).current_node).toBe("tag");

    const stats = data<any>(await o.client.get(`/journeys/${j.id}/stats`));
    expect(stats.totals).toMatchObject({ entered: 2, waiting: 1, failed: 1 });
    expect(stats.failure_rate).toBe(1);
    expect(stats.nodes.tag).toMatchObject({ passed: 1, failed: 1 });
    expect(stats.nodes.hello).toMatchObject({ passed: 1 });
    expect(stats.nodes.wait).toMatchObject({ now: 1 });

    const home = data<any[]>(await o.client.get("/home/attention"));
    expect(home.find((i) => i.rule === "journey_failing")).toMatchObject({
      title: expect.stringContaining("1 contact stopped on a failed step"),
      action: { href: `/journeys/${j.id}?tab=contacts&status=failed` },
    });

    expectStatus(await o.client.post(`/journey-runs/${r1!.id}/retry`), 409);
    const retried = data<any>(await o.client.post(`/journey-runs/${r2!.id}/retry`));
    expect(retried).toMatchObject({ status: "active", end_reason: null });
    expect(retried.steps.at(-1)).toMatchObject({ node_id: "tag", outcome: "retried" });
    expect(await engine().step(o.orgId, r2!.id)).toMatch(/^waiting/);
    expect((await trace(o, r2!.id)).steps.map((s: any) => s.node_id)).toEqual([
      "tag",
      "tag",
      "tag",
      "hello",
      "wait",
    ]);
  });

  it("moves waiting contacts to the new version only at steps that exist in both", async () => {
    const o = await setup("Migrate Co");
    const def = (nodes: Node[], start: string) => ({
      trigger: { type: "form_submitted" as const, form_id: o.formId },
      start,
      nodes,
    });
    const j = await journey(
      o,
      def(
        [
          { id: "w1", type: "wait", duration: { amount: 1, unit: "days" }, next: "w2" },
          { id: "w2", type: "wait", duration: { amount: 1, unit: "days" }, next: null },
        ],
        "w1",
      ),
    );
    await o.submit(`g1.${Date.now()}@example.org`);
    await o.submit(`g2.${Date.now()}@example.org`);
    await route();
    const [a, b] = await runsOf(o, j.id);
    await engine().step(o.orgId, a!.id);
    await engine().step(o.orgId, b!.id);
    advance(DAY + HOUR);
    await engine().step(o.orgId, b!.id); // b now waits at w2
    // v2 keeps w2 (then tags) and drops w1.
    await realTime(async () => {
      expectStatus(
        await o.client.patch(`/journeys/${j.id}`, {
          draft: {
            ...emptyDefinition(),
            ...def(
              [
                { id: "w2", type: "wait", duration: { amount: 1, unit: "days" }, next: "tag" },
                { id: "tag", type: "add_tag", tag_id: o.tag, next: null },
              ],
              "w2",
            ),
          },
        }),
        200,
      );
      expectStatus(await o.client.post(`/journeys/${j.id}/publish`), 200);
      expect(data(await o.client.post(`/journeys/${j.id}/migrate`))).toEqual({
        moved: 1,
        kept: 1,
        version: 2,
      });
    });
    const runs = await runsOf(o, j.id);
    expect(runs.find((r) => r.id === b!.id)).toMatchObject({ version: 2, current_node: "w2" });
    expect(runs.find((r) => r.id === a!.id)).toMatchObject({ version: 1, current_node: "w1" });
    advance(DAY + HOUR);
    expect(await engine().step(o.orgId, b!.id)).toBe("completed");
    expect((await trace(o, b!.id)).steps.at(-1)).toMatchObject({ node_id: "tag", reason: "Tag added" });
  });

  it("test-runs the draft for a contact without changing anything, and sends the emails to the tester", async () => {
    const o = await setup("Test Run Co");
    const [t1, t2] = [
      await o.template("Welcome {{ contact.first_name | default: 'friend' }}"),
      await o.template("Still there?"),
    ];
    const vip = data(await o.client.post("/tags", { name: "vip" })).id;
    const j = await journey(
      o,
      {
        trigger: { type: "form_submitted", form_id: o.formId },
        goal: { type: "has_tag", tag_id: vip },
        start: "hello",
        nodes: [
          email("hello", t1, o.senderId, "wait"),
          {
            id: "wait",
            type: "wait_for_event",
            event: { type: "email_clicked", node_id: "hello" },
            timeout: { amount: 2, unit: "days" },
            next: "vip",
            timeout_next: "nudge",
          },
          { id: "vip", type: "add_tag", tag_id: vip, next: null },
          email("nudge", t2, o.senderId, null),
        ],
      },
      false,
    );
    const contact = await o.submit(`t.${Date.now()}@example.org`);
    const timedOut = data<any>(await o.client.post(`/journeys/${j.id}/test-run`, { contact_id: contact }));
    expect(timedOut.outcome).toBe("completed");
    expect(timedOut.steps.map((s: any) => [s.node_id, s.reason])).toEqual([
      ["hello", 'Would send "Welcome friend"'],
      ["wait", "Times out (as chosen for the test)"],
      ["nudge", 'Would send "Still there?"'],
    ]);
    const happened = data<any>(
      await o.client.post(`/journeys/${j.id}/test-run`, {
        contact_id: contact,
        events: "happen",
        send_emails: true,
      }),
    );
    expect(happened.outcome).toBe("goal_reached");
    expect(happened.steps.map((s: any) => s.node_id)).toEqual(["hello", "wait", "vip", "end"]);
    expect(happened.sent_to).toBe(o.email);
    const sent = await env.owner.query(
      "SELECT to_address, category, subject FROM messages WHERE id = ANY($1)",
      [happened.message_ids],
    );
    expect(sent.rows).toEqual([{ to_address: o.email, category: "test", subject: "[Test] Welcome friend" }]);
    // Nothing changed for the contact, and nobody entered the journey.
    const tags = data<any>(await o.client.get(`/contacts/${contact}`)).tags.map((x: any) => x.id);
    expect(tags).not.toContain(vip);
    expect(await runsOf(o, j.id)).toEqual([]);
  });
});

describe("custom-event and date triggers, and notifications (4d)", () => {
  it("works out which days a date trigger is due, in the organization's time zone", () => {
    // 20 Dec 2026, 10:00 in Kolkata (04:30 UTC); published a week earlier.
    const now = new Date("2026-12-20T04:30:00Z");
    const since = new Date("2026-12-13T00:00:00Z");
    expect(dueDateRuns({ time: "09:00", offset_days: 0 }, now, since, "Asia/Kolkata")).toEqual([
      { day: "2026-12-19", target: "2026-12-19" },
      { day: "2026-12-20", target: "2026-12-20" },
    ]);
    // 7 days before the date: today's run looks for dates a week ahead; 11:00 has not come yet today.
    expect(dueDateRuns({ time: "11:00", offset_days: -7 }, now, since, "Asia/Kolkata")).toEqual([
      { day: "2026-12-19", target: "2026-12-26" },
    ]);
    // Nothing before the version was published.
    expect(
      dueDateRuns({ time: "09:00", offset_days: 0 }, now, new Date("2026-12-20T04:00:00Z"), "Asia/Kolkata"),
    ).toEqual([]);
  });

  it("starts a journey and resumes a wait on events sent to the tracking API", async () => {
    const o = await setup("Custom Event Co");
    const done = data(await o.client.post("/tags", { name: "upgraded" })).id;
    const j = await journey(o, {
      trigger: { type: "custom_event", event: "trial.started" },
      start: "wait",
      nodes: [
        {
          id: "wait",
          type: "wait_for_event",
          event: { type: "custom_event", event: "plan.upgraded" },
          timeout: { amount: 7, unit: "days" },
          next: "tag",
          timeout_next: null,
        },
        { id: "tag", type: "add_tag", tag_id: done, next: null },
      ],
    });
    const contact = await o.submit(`ce.${Date.now()}@example.org`);
    const track = async (event: string) =>
      expectStatus(await o.client.post("/track", { event, contact: { contact_id: contact } }), 202);
    await track("page.viewed");
    await route();
    expect(await runsOf(o, j.id)).toEqual([]);
    await track("trial.started");
    expect((await route()).entered).toBe(1);
    const [run] = await runsOf(o, j.id);
    await engine().step(o.orgId, run.id, { lastAttempt: false });
    expect((await runsOf(o, j.id))[0].status).toBe("waiting");
    await track("plan.upgraded");
    expect((await route()).resumed).toBe(1);
    await engine().step(o.orgId, run.id, { lastAttempt: false });
    expect((await runsOf(o, j.id))[0].status).toBe("completed");
    const tags = data<any>(await o.client.get(`/contacts/${contact}`)).tags.map((x: any) => x.id);
    expect(tags).toContain(done);
  });

  it("enters contacts on their date or its anniversary, once per day, and notifies team members", async () => {
    const o = await setup("Date Trigger Co");
    for (const [key, data_type] of [
      ["renewal_on", "date"],
      ["birthday", "date"],
    ])
      expectStatus(await o.client.post("/custom-fields", { key, label: key, data_type }), 201);
    const members = data<any[]>(await o.client.get("/members"));
    const owner = members[0].id as string;
    // Tomorrow in the organization's time zone (Europe/Berlin), when the test moves the clock.
    const tomorrow = localDate(new Date(env.clock.now().getTime() + DAY), "Europe/Berlin");
    const contact = async (email: string, attributes: Record<string, string>) =>
      data(await o.client.post("/contacts", { email, attributes })).id as string;
    const due = await contact(`renew.${Date.now()}@example.org`, { renewal_on: addDays(tomorrow, 7) });
    await contact(`later.${Date.now()}@example.org`, { renewal_on: addDays(tomorrow, 8) });
    const bday = await contact(`bday.${Date.now()}@example.org`, {
      birthday: `1990${tomorrow.slice(4)}`,
    });

    const unknownMember = "00000000-0000-4000-8000-000000000009";
    const draft = await journey(
      o,
      {
        trigger: {
          type: "date",
          field: "custom:renewal_on",
          match: "on_date",
          offset_days: -7,
          time: "00:00",
        },
        start: "tell",
        nodes: [
          {
            id: "tell",
            type: "notify",
            member_ids: [unknownMember],
            subject: "Renewal coming: {{ contact.email }}",
            message: "Call {{contact.first_name}} about {{ journey.name }}. {{ contact.secret }}",
            next: null,
          },
        ],
      },
      false,
    );
    const issues = data<any>(await o.client.post(`/journeys/${draft.id}/validate`)).issues;
    expect(issues.map((i: any) => i.message)).toContain(
      "A person to notify is no longer an active member with access to this brand and its contacts",
    );
    const renewal = await journey(o, {
      trigger: { type: "date", field: "custom:renewal_on", match: "on_date", offset_days: -7, time: "00:00" },
      start: "tell",
      nodes: [
        {
          id: "tell",
          type: "notify",
          member_ids: [owner],
          subject: "Renewal coming: {{ contact.email }}",
          message: "Call them about {{ journey.name }}. {{ contact.secret }}",
          next: null,
        },
      ],
    });
    const birthday = await journey(o, {
      trigger: {
        type: "date",
        field: "custom:birthday",
        match: "anniversary",
        offset_days: 0,
        time: "00:00",
      },
      start: "x",
      nodes: [{ id: "x", type: "exit" }],
    });

    // Nothing is due before the time comes round after publishing.
    expect((await engine().dates()).entered).toBe(0);
    advance(DAY);
    const first = await engine().dates();
    expect(first.entered).toBe(2);
    expect((await engine().dates()).entered).toBe(0);
    const runs = await runsOf(o, renewal.id);
    expect(runs.map((r) => r.contact_id)).toEqual([due]);
    expect((await runsOf(o, birthday.id)).map((r) => r.contact_id)).toEqual([bday]);

    await engine().step(o.orgId, runs[0].id, { lastAttempt: false });
    const steps = (await trace(o, runs[0].id)).steps;
    expect(steps[0]).toMatchObject({ node_id: "tell", outcome: "done", reason: "Notified 1 person" });
    const { rows } = await env.owner.query<{ payload: any }>(
      `SELECT j.payload FROM graphile_worker._private_jobs j JOIN graphile_worker._private_tasks t ON t.id = j.task_id
        WHERE t.identifier = 'system_email:send' AND j.payload->>'template' = 'journey_notification'
          AND j.payload->>'to' = $1`,
      [o.email],
    );
    expect(rows).toHaveLength(1);
    const sent = rows[0]!.payload;
    expect(sent.subject).toMatch(/^Renewal coming: renew\./);
    expect(sent.text).toContain("Call them about");
    // Unknown placeholders stay as written; nothing is evaluated.
    expect(sent.text).toContain("{{ contact.secret }}");
    expect(sent.text).toContain(`/audience/contacts/${due}`);
  });
});

describe("playbooks and the journey report (4d)", () => {
  it("creates a valid draft from each of the five playbooks, with its emails as new templates", async () => {
    const o = await setup("Playbook Co");
    const list = data(await o.client.post("/lists", { name: "Everyone", brand_id: null })).id;
    const segment = data(
      await o.client.post("/segments", {
        name: "Inactive",
        brand_id: null,
        rules: {
          type: "group",
          match: "all",
          conditions: [{ type: "list", operator: "in_any", list_ids: [list] }],
        },
      }),
    ).id;
    const books = data<any[]>(await o.client.get("/journey-playbooks"));
    expect(books.map((b) => b.key)).toEqual(["welcome", "lead_nurture", "ebook", "reengagement", "webinar"]);

    // What a playbook needs must be chosen.
    const missing = await o.client.post("/journeys", {
      name: "No form",
      brand_id: o.defaultBrandId,
      playbook: { key: "ebook", sender_identity_id: o.senderId },
    });
    expectStatus(missing, 422);

    const before = data<any[]>(await o.client.get(`/email-templates?brand_id=${o.defaultBrandId}`)).length;
    let emails = 0;
    for (const b of books) {
      const j = data<any>(
        await o.client.post("/journeys", {
          name: b.name,
          brand_id: o.defaultBrandId,
          playbook: {
            key: b.key,
            sender_identity_id: o.senderId,
            ...(b.needs.includes("form") && { form_id: o.formId }),
            ...(b.needs.includes("tag") && { tag_id: o.tag }),
            ...(b.needs.includes("segment") && { segment_id: segment }),
          },
        }),
      );
      emails += b.emails.length;
      const issues = data<any>(await o.client.post(`/journeys/${j.id}/validate`)).issues;
      expect({ playbook: b.key, issues }).toEqual({ playbook: b.key, issues: [] });
      expect(j.draft.nodes.length).toBeGreaterThan(2);
    }
    const after = data<any[]>(await o.client.get(`/email-templates?brand_id=${o.defaultBrandId}`));
    expect(after.length - before).toBe(emails);
    expect(after.map((t) => t.name)).toContain("E-book follow-up: Your e-book");
    // The lead nurture and webinar playbooks notify the person who created them.
    const webinar = data<any[]>(await o.client.get("/journeys")).find((x) => x.name === "Webinar");
    const full = data<any>(await o.client.get(`/journeys/${webinar.id}`));
    const tell = full.draft.nodes.find((n: any) => n.type === "notify");
    const me = data<any[]>(await o.client.get("/members"))[0].id;
    expect(tell.member_ids).toEqual([me]);
  });

  it("reports entries, goals, how far contacts got and each email's numbers (J4 from the playbook)", async () => {
    const o = await setup("Report Co");
    const j = data<any>(
      await o.client.post("/journeys", {
        name: "E-book",
        brand_id: o.defaultBrandId,
        playbook: { key: "ebook", sender_identity_id: o.senderId, form_id: o.formId, tag_id: o.tag },
      }),
    );
    expectStatus(await o.client.post(`/journeys/${j.id}/publish`), 200);
    const a = await o.submit(`ra.${Date.now()}@example.org`);
    await o.submit(`rb.${Date.now()}@example.org`);
    expect((await route()).entered).toBe(2);
    for (const r of await runsOf(o, j.id)) await engine().step(o.orgId, r.id, { lastAttempt: false });
    // One of them becomes a customer: the goal ends that run at its next step.
    expectStatus(await o.client.patch(`/contacts/${a}`, { lifecycle_stage: "customer" }), 200);
    advance(2 * DAY + HOUR);
    for (const r of await runsOf(o, j.id)) await engine().step(o.orgId, r.id, { lastAttempt: false });

    const report = await realTime(async () =>
      data<any>(await o.client.get(`/journeys/${j.id}/report?days=7`)),
    );
    expect(report.outcome).toMatchObject({ entered: 2, goal_reached: 1, in_progress: 1 });
    expect(report.conversion_rate).toBe(0.5);
    expect(report.by_day.reduce((n: number, d: any) => n + d.entered, 0)).toBe(2);
    const step = (id: string) => report.steps.find((s: any) => s.node_id === id);
    expect(step("tag")).toMatchObject({ reached: 2, done: 2 });
    expect(step("deliver")).toMatchObject({ reached: 2, done: 2 });
    expect(step("nudge")).toMatchObject({ reached: 1 });
    expect(step("more")).toMatchObject({ reached: 0 });
    const deliver = report.emails.find((e: any) => e.node_id === "deliver");
    expect(deliver).toMatchObject({ subject: "Your e-book is here", track_opens: false, open_rate: null });
    await realTime(async () => expectStatus(await o.client.get(`/journeys/${j.id}/report?days=5`), 422));
  });
});
