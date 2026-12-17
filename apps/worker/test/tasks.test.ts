import { randomUUID } from "node:crypto";
import { quickAddJob, runOnce } from "graphile-worker";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { MAINTENANCE_TASK, maintenanceTask } from "../src/tasks/maintenance.js";
import { SYSTEM_EMAIL_TASK, systemEmailTask, type SystemEmail } from "../src/tasks/system-email.js";
import { OWNER_URL, appUrl } from "./env.js";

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

describe("configuration", () => {
  it("refuses the log transport in production", () => {
    expect(() =>
      loadConfig({ NODE_ENV: "production", DATABASE_URL: "postgres://x@y/z", EMAIL_TRANSPORT: "log" }),
    ).toThrow(/not allowed/);
  });
});
