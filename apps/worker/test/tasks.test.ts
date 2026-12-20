import { randomUUID } from "node:crypto";
import { quickAddJob, runOnce } from "graphile-worker";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { starterDocument } from "@veyra-marketing/content-model";
import { loadConfig } from "../src/config.js";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDb, createJobHandlers, createStorage, systemClock } from "@veyra-marketing/api/jobs";
import { AUDIENCE_CLEANUP_TASK, IMPORT_TASK, audienceTasks } from "../src/tasks/audience.js";
import { MAINTENANCE_TASK, maintenanceTask } from "../src/tasks/maintenance.js";
import { OPS_HEALTH_TASK, opsHealthTask, toOpsHealth } from "../src/tasks/health.js";
import { SEGMENT_REFRESH_TASK, SEGMENTS_SCHEDULE_TASK, segmentTasks } from "../src/tasks/segments.js";
import { TIMELINE_PROJECT_TASK, TRACKING_MAINTENANCE_TASK, trackingTasks } from "../src/tasks/tracking.js";
import {
  MESSAGE_SEND_TASK,
  MESSAGING_MAINTENANCE_TASK,
  WEBHOOK_PROCESS_TASK,
  messagingTasks,
} from "../src/tasks/messaging.js";
import { CAMPAIGN_DISPATCH_TASK, campaignTasks } from "../src/tasks/campaigns.js";
import { SYSTEM_EMAIL_TASK, systemEmailTask, type SystemEmail } from "../src/tasks/system-email.js";
import { OWNER_URL, appUrl } from "./env.js";

const CAPTURE = { mode: "capture" as const, region: "test-region-1", allowlist: [] };
const LINKS = {
  urls: { web: "http://localhost:3000", api: "http://localhost:4000" },
  secret: "worker-test-secret-that-is-long-enough-0123456789",
};

let owner: pg.Pool;
beforeAll(() => (owner = new pg.Pool({ connectionString: OWNER_URL, max: 2 })));
afterAll(() => owner.end());

describe("system_email:send", () => {
  it("runs as the application role and sends the queued email", async () => {
    const sent: (SystemEmail & { from: string })[] = [];
    const mailer = { send: async (m: SystemEmail & { from: string }) => void sent.push(m) };
    const to = `${randomUUID()}@example.test`;
    await quickAddJob({ connectionString: appUrl() }, SYSTEM_EMAIL_TASK, {
      to,
      subject: "Hi",
      text: "Body",
      template: "invitation",
    });
    await runOnce({
      connectionString: appUrl(),
      taskList: { [SYSTEM_EMAIL_TASK]: systemEmailTask(mailer, "VEYRA <no-reply@x.test>") },
    });
    expect(sent).toEqual([
      { to, subject: "Hi", text: "Body", template: "invitation", from: "VEYRA <no-reply@x.test>" },
    ]);
  });

  it("drops malformed payloads instead of retrying forever", async () => {
    const sent: unknown[] = [];
    await quickAddJob({ connectionString: appUrl() }, SYSTEM_EMAIL_TASK, { to: "not an email" });
    await runOnce({
      connectionString: appUrl(),
      taskList: { [SYSTEM_EMAIL_TASK]: systemEmailTask({ send: async (m) => void sent.push(m) }, "x") },
    });
    expect(sent).toHaveLength(0);
    const { rows } = await owner.query("SELECT count(*)::int AS n FROM graphile_worker._private_jobs");
    expect(rows[0].n).toBe(0);
  });

  it("retries when sending fails", async () => {
    await quickAddJob({ connectionString: appUrl() }, SYSTEM_EMAIL_TASK, {
      to: "a@example.test",
      subject: "S",
      text: "T",
      template: "password_reset",
    });
    await runOnce({
      connectionString: appUrl(),
      taskList: {
        [SYSTEM_EMAIL_TASK]: systemEmailTask(
          {
            send: async () => {
              throw new Error("SMTP down");
            },
          },
          "x",
        ),
      },
    });
    const { rows } = await owner.query("SELECT attempts, last_error FROM graphile_worker._private_jobs");
    expect(rows[0]).toMatchObject({ attempts: 1, last_error: expect.stringContaining("SMTP down") });
    await owner.query("DELETE FROM graphile_worker._private_jobs");
  });
});

describe("maintenance:cleanup", () => {
  it("removes expired sessions and used tokens, and keeps live ones", async () => {
    const user = randomUUID();
    await owner.query("INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, 'U', 'x')", [
      user,
      `${user}@example.test`,
    ]);
    const live = randomUUID();
    const old = randomUUID();
    await owner.query(
      `INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES
        ($1::uuid, $3, decode(md5($1::text), 'hex'), now() + interval '1 hour'),
        ($2::uuid, $3, decode(md5($2::text), 'hex'), now() - interval '8 days')`,
      [live, old, user],
    );
    await owner.query(
      `INSERT INTO user_tokens (id, user_id, purpose, token_hash, expires_at, used_at) VALUES
        (gen_random_uuid(), $1, 'password_reset', decode(md5(random()::text), 'hex'), now() + interval '1 hour', now()),
        (gen_random_uuid(), $1, 'email_verification', decode(md5(random()::text), 'hex'), now() + interval '1 hour', NULL)`,
      [user],
    );
    await quickAddJob({ connectionString: appUrl() }, MAINTENANCE_TASK, {});
    await runOnce({ connectionString: appUrl(), taskList: { [MAINTENANCE_TASK]: maintenanceTask } });
    const sessions = await owner.query("SELECT id FROM sessions WHERE user_id = $1", [user]);
    expect(sessions.rows.map((r) => r.id)).toEqual([live]);
    const tokens = await owner.query("SELECT purpose FROM user_tokens WHERE user_id = $1", [user]);
    expect(tokens.rows.map((r) => r.purpose)).toEqual(["email_verification"]);
  });
});

describe("ops:health", () => {
  it("logs platform health as one JSON line, as the application role, with aggregates only", async () => {
    const lines: string[] = [];
    await quickAddJob({ connectionString: appUrl() }, OPS_HEALTH_TASK, {});
    await runOnce({
      connectionString: appUrl(),
      taskList: { [OPS_HEALTH_TASK]: opsHealthTask((l) => lines.push(l)) },
    });
    expect(lines).toHaveLength(1);
    const health = JSON.parse(lines[0]!);
    expect(health.msg).toBe("ops_health");
    for (const k of [
      "jobs_due",
      "jobs_oldest_due_secs",
      "jobs_failed",
      "webhooks_unprocessed",
      "orgs_sending_paused",
    ])
      expect(typeof health[k], k).toBe("number");
    expect(Object.keys(health).some((k) => k.includes("org_id") || k.includes("email"))).toBe(false);
  });

  it("computes rates only above the minimum volume", () => {
    expect(toOpsHealth({ accepted_today: 100, bounced_hard_today: 50 }).bounce_rate_pct).toBeNull();
    const h = toOpsHealth({ accepted_today: 1000, bounced_hard_today: 25, complained_today: 2 });
    expect(h.bounce_rate_pct).toBe(2.5);
    expect(h.complaint_rate_pct).toBe(0.2);
  });
});

describe("audience tasks", () => {
  it("runs a queued contact import as the application role, through the API's audience module", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vm-worker-files-"));
    const { db } = createDb(appUrl(), 2);
    const tasks = audienceTasks(
      createJobHandlers({
        db,
        clock: systemClock,
        storage: createStorage({ driver: "local", localDir: dir }),
        sending: CAPTURE,
        ...LINKS,
      }),
    );
    try {
      const org = randomUUID();
      const file = randomUUID();
      const imp = randomUUID();
      await owner.query(
        `INSERT INTO organizations (id, slug, legal_name, display_name, country, default_locale, time_zone, currency, data_region)
         VALUES ($1, $2, 'W', 'W', 'IN', 'en-IN', 'Asia/Kolkata', 'INR', 'ap-south-1')`,
        [org, `w-${org.slice(0, 8)}`],
      );
      const key = `orgs/${org}/files/${file}`;
      const csv = "email,first_name\nworker@example.test,Wanda\nbroken,X\n";
      await mkdir(join(dir, "orgs", org, "files"), { recursive: true });
      await writeFile(join(dir, key), csv);
      await owner.query(
        `INSERT INTO files (id, organization_id, purpose, storage_key, filename, mime_type, size_bytes, status)
         VALUES ($1, $2, 'import', $3, 'w.csv', 'text/csv', $4, 'uploaded')`,
        [file, org, key, csv.length],
      );
      await owner.query(
        `INSERT INTO imports (id, organization_id, file_id, filename, status, columns, mapping, total_rows)
         VALUES ($1, $2, $3, 'w.csv', 'queued', '["email","first_name"]', '{"0":"email","1":"first_name"}', 2)`,
        [imp, org, file],
      );
      await quickAddJob({ connectionString: appUrl() }, IMPORT_TASK, {
        organization_id: org,
        import_id: imp,
      });
      await quickAddJob({ connectionString: appUrl() }, IMPORT_TASK, { organization_id: "nope" });
      await quickAddJob({ connectionString: appUrl() }, AUDIENCE_CLEANUP_TASK, {});
      await runOnce({ connectionString: appUrl(), taskList: tasks });
      const { rows } = await owner.query(
        "SELECT status, created_count, failed_count FROM imports WHERE id = $1",
        [imp],
      );
      expect(rows[0]).toEqual({ status: "completed", created_count: 1, failed_count: 1 });
      const contact = await owner.query(
        "SELECT first_name, source FROM contacts WHERE organization_id = $1",
        [org],
      );
      expect(contact.rows).toEqual([{ first_name: "Wanda", source: "import" }]);
      // The malformed job was dropped, not left to retry.
      const left = await owner.query("SELECT count(*)::int AS n FROM graphile_worker._private_jobs");
      expect(left.rows[0].n).toBe(0);
    } finally {
      await db.destroy();
    }
  });
});

describe("segment tasks", () => {
  it("refreshes a segment's membership as the application role and records the change", async () => {
    const { db } = createDb(appUrl(), 2);
    const tasks = segmentTasks(
      createJobHandlers({
        db,
        clock: systemClock,
        storage: createStorage({ driver: "local", localDir: tmpdir() }),
        sending: CAPTURE,
        ...LINKS,
      }),
    );
    try {
      const org = randomUUID();
      const seg = randomUUID();
      await owner.query(
        `INSERT INTO organizations (id, slug, legal_name, display_name, country, default_locale, time_zone, currency, data_region)
         VALUES ($1, $2, 'S', 'S', 'IN', 'en-IN', 'Asia/Kolkata', 'INR', 'ap-south-1')`,
        [org, `s-${org.slice(0, 8)}`],
      );
      for (const [email, country] of [
        ["in1@seg.test", "IN"],
        ["in2@seg.test", "IN"],
        ["de@seg.test", "DE"],
      ])
        await owner.query(
          "INSERT INTO contacts (id, organization_id, primary_email, country, source) VALUES ($1, $2, $3, $4, 'manual')",
          [randomUUID(), org, email, country],
        );
      const rules = {
        type: "group",
        match: "all",
        conditions: [{ type: "field", field: "country", operator: "in", value: ["IN"] }],
      };
      await owner.query(
        "INSERT INTO segments (id, organization_id, name, rules) VALUES ($1, $2, 'India', $3)",
        [seg, org, JSON.stringify(rules)],
      );
      await quickAddJob({ connectionString: appUrl() }, SEGMENT_REFRESH_TASK, {
        organization_id: org,
        segment_id: seg,
        trigger: "manual",
      });
      await quickAddJob({ connectionString: appUrl() }, SEGMENT_REFRESH_TASK, {
        organization_id: org,
        segment_id: seg,
      });
      await quickAddJob({ connectionString: appUrl() }, SEGMENTS_SCHEDULE_TASK, {});
      await runOnce({ connectionString: appUrl(), taskList: tasks });
      const { rows } = await owner.query("SELECT member_count, refresh_status FROM segments WHERE id = $1", [
        seg,
      ]);
      expect(rows[0]).toEqual({ member_count: 2, refresh_status: "ready" });
      const entered = await owner.query(
        "SELECT count(*)::int AS n FROM outbox_events WHERE organization_id = $1 AND event_type = 'segment.entered'",
        [org],
      );
      expect(entered.rows[0].n).toBe(2);
    } finally {
      await owner.query("DELETE FROM graphile_worker._private_jobs");
      await db.destroy();
    }
  });
});

describe("tracking tasks", () => {
  it("projects domain events onto the timeline and keeps partitions ahead, as the application role", async () => {
    const { db } = createDb(appUrl(), 2);
    const tasks = trackingTasks(
      createJobHandlers({
        db,
        clock: systemClock,
        storage: createStorage({ driver: "local", localDir: tmpdir() }),
        sending: CAPTURE,
        ...LINKS,
      }),
    );
    try {
      const org = randomUUID();
      const contact = randomUUID();
      await owner.query(
        `INSERT INTO organizations (id, slug, legal_name, display_name, country, default_locale, time_zone, currency, data_region)
         VALUES ($1, $2, 'T', 'T', 'IN', 'en-IN', 'Asia/Kolkata', 'INR', 'ap-south-1')`,
        [org, `t-${org.slice(0, 8)}`],
      );
      await owner.query(
        "INSERT INTO contacts (id, organization_id, primary_email, source) VALUES ($1, $2, 'tl@seg.test', 'manual')",
        [contact, org],
      );
      await owner.query(
        `INSERT INTO outbox_events (id, organization_id, event_type, subject_type, subject_id, actor_type, payload)
         VALUES ($1, $2, 'contact.created', 'contact', $3, 'system', $4)`,
        [randomUUID(), org, contact, JSON.stringify({ contact_id: contact, source: "manual" })],
      );
      await quickAddJob({ connectionString: appUrl() }, TIMELINE_PROJECT_TASK, {});
      await quickAddJob({ connectionString: appUrl() }, TRACKING_MAINTENANCE_TASK, {});
      await runOnce({ connectionString: appUrl(), taskList: tasks });
      const { rows } = await owner.query("SELECT type, source FROM contact_events WHERE contact_id = $1", [
        contact,
      ]);
      expect(rows).toEqual([{ type: "contact.created", source: "outbox" }]);
    } finally {
      await owner.query("DELETE FROM graphile_worker._private_jobs");
      await db.destroy();
    }
  });
});

describe("messaging tasks", () => {
  async function queuedMessage(org: string) {
    const id = randomUUID();
    await owner.query(
      `INSERT INTO messages (id, organization_id, category, source_type, to_address, subject, idempotency_key)
       VALUES ($1, $2, 'test', 'test', 'member@msg.test', 'Hi', $3)`,
      [id, org, `k-${id}`],
    );
    await owner.query(
      `INSERT INTO message_payloads (message_id, organization_id, from_header, subject, html, text)
       VALUES ($1, $2, '"T" <t@msg.test>', 'Hi', '<p>Hi</p>', 'Hi')`,
      [id, org],
    );
    return id;
  }

  it("sends a queued message through the provider as the application role, once", async () => {
    const { db } = createDb(appUrl(), 2);
    const sent: string[] = [];
    let answer: "accepted" | "retryable" = "accepted";
    const tasks = messagingTasks(
      createJobHandlers({
        db,
        clock: systemClock,
        storage: createStorage({ driver: "local", localDir: tmpdir() }),
        sending: CAPTURE,
        ...LINKS,
        emailProvider: {
          name: "ses",
          registerDomain: async () => "pending",
          send: async (_tx, e) => {
            sent.push(e.to);
            return answer === "accepted"
              ? { status: "accepted", providerMessageId: `p-${e.messageId}` }
              : { status: "retryable", reason: "throttled" };
          },
        },
      }),
    );
    try {
      const org = randomUUID();
      await owner.query(
        `INSERT INTO organizations (id, slug, legal_name, display_name, country, default_locale, time_zone, currency, data_region)
         VALUES ($1, $2, 'M', 'M', 'IN', 'en-IN', 'Asia/Kolkata', 'INR', 'ap-south-1')`,
        [org, `m-${org.slice(0, 8)}`],
      );
      const ok = await queuedMessage(org);
      await quickAddJob({ connectionString: appUrl() }, MESSAGE_SEND_TASK, {
        organization_id: org,
        message_id: ok,
      });
      await quickAddJob({ connectionString: appUrl() }, MESSAGE_SEND_TASK, {
        organization_id: org,
        message_id: ok,
      });
      await runOnce({ connectionString: appUrl(), taskList: tasks });
      expect(sent).toEqual(["member@msg.test"]);
      const m = await owner.query(
        "SELECT status, provider, provider_message_id FROM messages WHERE id = $1",
        [ok],
      );
      expect(m.rows[0]).toEqual({ status: "accepted", provider: "ses", provider_message_id: `p-${ok}` });

      // A provider that keeps asking to retry: the last attempt marks the message failed.
      answer = "retryable";
      const failing = await queuedMessage(org);
      await quickAddJob(
        { connectionString: appUrl() },
        MESSAGE_SEND_TASK,
        { organization_id: org, message_id: failing },
        { maxAttempts: 1 },
      );
      await runOnce({ connectionString: appUrl(), taskList: tasks });
      const f = await owner.query("SELECT status, status_reason FROM messages WHERE id = $1", [failing]);
      expect(f.rows[0]).toEqual({ status: "failed", status_reason: "throttled" });

      // A stored provider webhook (a hard bounce) is applied: status and suppression.
      const webhook = randomUUID();
      await owner.query("INSERT INTO inbound_webhooks (id, provider, body) VALUES ($1, 'capture', $2)", [
        webhook,
        JSON.stringify({ provider_message_id: `p-${ok}`, type: "bounced_hard" }),
      ]);
      await owner.query("UPDATE messages SET provider = 'capture' WHERE id = $1", [ok]);
      await quickAddJob({ connectionString: appUrl() }, WEBHOOK_PROCESS_TASK, { webhook_id: webhook });
      await runOnce({ connectionString: appUrl(), taskList: tasks });
      const bounced = await owner.query("SELECT status FROM messages WHERE id = $1", [ok]);
      expect(bounced.rows[0].status).toBe("bounced_hard");
      const sup = await owner.query(
        "SELECT reason FROM suppressions WHERE organization_id = $1 AND source_ref = $2",
        [org, `message:${ok}`],
      );
      expect(sup.rows).toEqual([{ reason: "hard_bounce" }]);

      await quickAddJob({ connectionString: appUrl() }, MESSAGING_MAINTENANCE_TASK, {});
      await runOnce({ connectionString: appUrl(), taskList: tasks });
    } finally {
      await owner.query("DELETE FROM graphile_worker._private_jobs");
      await db.destroy();
    }
  });
});

describe("campaign tasks", () => {
  it("sends a launched campaign: snapshot, batch, then each email through the provider", async () => {
    const { db } = createDb(appUrl(), 2);
    const sent: { to: string; headers: Record<string, string>; html: string }[] = [];
    const handlers = createJobHandlers({
      db,
      clock: systemClock,
      storage: createStorage({ driver: "local", localDir: tmpdir() }),
      sending: CAPTURE,
      ...LINKS,
      emailProvider: {
        name: "ses",
        registerDomain: async () => "pending",
        send: async (_tx, e) => {
          sent.push({ to: e.to, headers: e.headers, html: e.html });
          return { status: "accepted", providerMessageId: `p-${e.messageId}` };
        },
      },
    });
    const taskList = { ...campaignTasks(handlers), ...messagingTasks(handlers) };
    const org = randomUUID();
    const [brand, domain, sender, list, contact, campaign] = Array.from({ length: 6 }, () => randomUUID());
    try {
      await owner.query(
        `INSERT INTO organizations (id, slug, legal_name, display_name, country, default_locale, time_zone, currency, data_region)
         VALUES ($1, $2, 'C', 'Campaign Org', 'IN', 'en-IN', 'Asia/Kolkata', 'INR', 'ap-south-1')`,
        [org, `c-${org.slice(0, 8)}`],
      );
      await owner.query(
        `INSERT INTO brands (id, organization_id, name, slug, is_default, footer_address)
         VALUES ($1, $2, 'Main', 'main', true, '{"lines": ["1 MG Road"], "city": "Bengaluru", "country": "IN"}')`,
        [brand, org],
      );
      await owner.query(
        `INSERT INTO sending_domains (id, organization_id, domain, status, dkim_selector, dkim_public_key, dkim_private_key, mail_from_domain)
         VALUES ($1, $2, 'camp.test', 'verified', 'vm1', 'k', 'k', 'bounce.camp.test')`,
        [domain, org],
      );
      await owner.query(
        `INSERT INTO sender_identities (id, organization_id, sending_domain_id, from_name, from_email)
         VALUES ($1, $2, $3, 'Camp', 'news@camp.test')`,
        [sender, org, domain],
      );
      await owner.query("INSERT INTO lists (id, organization_id, name) VALUES ($1, $2, 'L')", [list, org]);
      await owner.query(
        "INSERT INTO contacts (id, organization_id, primary_email, first_name) VALUES ($1, $2, 'asha@example.org', 'Asha')",
        [contact, org],
      );
      const record = randomUUID();
      await owner.query(
        `INSERT INTO consent_records (id, organization_id, contact_id, channel, status, basis, source, actor_type)
         VALUES ($1, $2, $3, 'email', 'opted_in', 'consent', 'form', 'contact')`,
        [record, org, contact],
      );
      await owner.query(
        `INSERT INTO contact_subscriptions (id, organization_id, contact_id, channel, status, basis, record_id)
         VALUES (gen_random_uuid(), $1, $2, 'email', 'opted_in', 'consent', $3)`,
        [org, contact, record],
      );
      await owner.query(
        "INSERT INTO list_memberships (organization_id, list_id, contact_id) VALUES ($1, $2, $3)",
        [org, list, contact],
      );
      const doc = starterDocument();
      for (const sec of doc.sections)
        for (const col of sec.columns) {
          col.blocks = col.blocks.filter((b) => b.type !== "logo");
          for (const b of col.blocks) if (b.type === "button") b.url = "https://example.org/offer";
        }
      doc.sections[0]!.columns[0]!.blocks.unshift({
        id: "greeting",
        type: "text",
        html: "<p>Hi {{ contact.first_name }}</p>",
        align: "left",
      });
      await owner.query(
        `INSERT INTO campaigns (id, organization_id, brand_id, name, status, sender_identity_id, subject, document, audience)
         VALUES ($1, $2, $3, 'Launch', 'sending', $4, 'Hello {{ contact.first_name }}', $5, $6)`,
        [
          campaign,
          org,
          brand,
          sender,
          JSON.stringify(doc),
          JSON.stringify({
            include_lists: [list],
            include_segments: [],
            exclude_lists: [],
            exclude_segments: [],
          }),
        ],
      );
      await quickAddJob({ connectionString: appUrl() }, CAMPAIGN_DISPATCH_TASK, {
        organization_id: org,
        campaign_id: campaign,
      });
      // Each run handles the jobs that are due: dispatch steps queue the next one and the email.
      for (let i = 0; i < 4; i++) await runOnce({ connectionString: appUrl(), taskList });
      const c = await owner.query(
        "SELECT status, recipient_count, queued_count FROM campaigns WHERE id = $1",
        [campaign],
      );
      expect(c.rows[0]).toEqual({ status: "completed", recipient_count: 1, queued_count: 1 });
      expect(sent).toHaveLength(1);
      expect(sent[0]!.to).toBe("asha@example.org");
      expect(sent[0]!.html).toContain("Hi Asha");
      // Click tracking is on by default: the offer link goes through a signed tracking address.
      expect(sent[0]!.html).toMatch(/href="http:\/\/localhost:4000\/api\/v1\/public\/r\/[A-Za-z0-9_-]+"/);
      expect(sent[0]!.html).not.toContain('href="https://example.org/offer"');
      expect(sent[0]!.headers["List-Unsubscribe"]).toMatch(
        /^<http:\/\/localhost:4000\/api\/v1\/public\/unsubscribe\/one-click\?token=/,
      );
      expect(await handlers[CAMPAIGN_DISPATCH_TASK]({ campaign_id: "x" }, { lastAttempt: false })).toBe(
        false,
      );
    } finally {
      await owner.query("DELETE FROM graphile_worker._private_jobs");
      await owner.query("DELETE FROM organizations WHERE id = $1", [org]);
      await db.destroy();
    }
  });
});

describe("configuration", () => {
  const PROD = {
    NODE_ENV: "production",
    SESSION_SECRET: "a-production-secret-that-is-long-enough-0123456789abcdef",
    API_PUBLIC_URL: "https://marketing.example.test",
    WEB_PUBLIC_URL: "https://marketing.example.test",
  };

  it("needs the API's session secret, long and random in production, and https addresses", () => {
    expect(() => loadConfig({ DATABASE_URL: "postgres://x@y/z" })).toThrow(/SESSION_SECRET/);
    const s3 = {
      STORAGE_DRIVER: "s3",
      S3_BUCKET: "b",
      AWS_REGION: "ap-south-1",
      DATABASE_URL: "postgres://x@y/z",
    };
    expect(() => loadConfig({ ...PROD, ...s3, SESSION_SECRET: "replace-" + "x".repeat(60) })).toThrow(
      /SESSION_SECRET/,
    );
    expect(() => loadConfig({ ...PROD, ...s3, WEB_PUBLIC_URL: "http://marketing.example.test" })).toThrow(
      /https/,
    );
    expect(() => loadConfig({ ...PROD, ...s3, WEBHOOKS_ALLOW_PRIVATE: "true" })).toThrow(
      /WEBHOOKS_ALLOW_PRIVATE/,
    );
    expect(() => loadConfig({ ...PROD, ...s3, TRACKING_PUBLIC_URL: "http://t.example.test" })).toThrow(
      /https/,
    );
    expect(
      loadConfig({ ...PROD, ...s3, TRACKING_PUBLIC_URL: "https://t.example.test" }).TRACKING_PUBLIC_URL,
    ).toBe("https://t.example.test");
    expect(loadConfig({ ...PROD, ...s3 }).WEB_PUBLIC_URL).toBe("https://marketing.example.test");
  });

  it("refuses .test domains without DNS in production", () => {
    expect(() =>
      loadConfig({
        ...PROD,
        DATABASE_URL: "postgres://x@y/z",
        STORAGE_DRIVER: "s3",
        S3_BUCKET: "b",
        AWS_REGION: "ap-south-1",
        DNS_TEST_DOMAINS: "true",
      }),
    ).toThrow(/DNS_TEST_DOMAINS/);
  });

  it("needs S3 storage in production", () => {
    expect(() => loadConfig({ ...PROD, DATABASE_URL: "postgres://x@y/z", STORAGE_DRIVER: "local" })).toThrow(
      /must be s3/,
    );
    expect(() =>
      loadConfig({
        SESSION_SECRET: PROD.SESSION_SECRET,
        DATABASE_URL: "postgres://x@y/z",
        STORAGE_DRIVER: "s3",
      }),
    ).toThrow(/S3_BUCKET/);
  });

  it("refuses the log transport in production", () => {
    expect(() => loadConfig({ ...PROD, DATABASE_URL: "postgres://x@y/z", EMAIL_TRANSPORT: "log" })).toThrow(
      /not allowed/,
    );
  });
});
