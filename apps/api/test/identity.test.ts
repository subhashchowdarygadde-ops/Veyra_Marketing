import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { codeForStep } from "../src/modules/identity/index.js";
import { HOUR, MINUTE } from "../src/shared/clock.js";
import { LEGAL_VERSIONS } from "../src/shared/legal.js";
import {
  Client,
  PASSWORD,
  createTestEnv,
  data,
  expectStatus,
  lastEmail,
  signUp,
  tokenFrom,
  uniqueEmail,
  type TestEnv,
} from "./helpers.js";

let env: TestEnv;
beforeAll(async () => (env = await createTestEnv()));
afterAll(() => env.close());

const login = (c: Client, email: string, password = PASSWORD) => c.post("/auth/login", { email, password });

describe("sign-up and email verification", () => {
  it("creates an account, signs in, and needs a verified email to create an organization", async () => {
    const { client, email } = await signUp(env, { verify: false });
    const me = data(await client.get("/me"));
    expect(me).toMatchObject({ email, email_verified: false, mfa_enabled: false });
    const org = await client.post("/organizations", {
      display_name: "Org",
      country: "IN",
      default_locale: "en-IN",
      time_zone: "Asia/Kolkata",
      currency: "INR",
      accept_dpa: true,
    });
    expectStatus(org, 403);
    const token = tokenFrom(await lastEmail(env, email, "email_verification"));
    expectStatus(await client.post("/auth/email/verify", { token }), 200);
    expect(data(await client.get("/me")).email_verified).toBe(true);
    // Tokens are single use.
    expectStatus(await client.post("/auth/email/verify", { token }), 422);
  });

  it("rejects duplicate emails case-insensitively and weak passwords", async () => {
    const { email } = await signUp(env);
    const c = new Client(env.app);
    expectStatus(
      await c.post("/auth/signup", {
        name: "X",
        email: email.toUpperCase(),
        password: PASSWORD,
        accept_terms: true,
      }),
      409,
    );
    expectStatus(
      await c.post("/auth/signup", {
        name: "X",
        email: uniqueEmail(),
        password: "short",
        accept_terms: true,
      }),
      422,
    );
  });

  it("records acceptance of the Terms and Privacy Policy at sign-up, and requires it", async () => {
    const c = new Client(env.app);
    const refused = await c.post("/auth/signup", { name: "X", email: uniqueEmail(), password: PASSWORD });
    expectStatus(refused, 422);
    const { email, userId } = await signUp(env);
    const { rows } = await env.owner.query(
      "SELECT document, version FROM user_legal_acceptances WHERE user_id = $1 ORDER BY document",
      [userId],
    );
    expect(rows).toEqual([
      { document: "privacy", version: LEGAL_VERSIONS.privacy },
      { document: "terms", version: LEGAL_VERSIONS.terms },
    ]);
    expect(LEGAL_VERSIONS.terms).toMatch(/-draft$/);
    expect(email).toBeTruthy();
  });

  it("asks again when a document's version changes, and records the new acceptance", async () => {
    const { client, userId } = await signUp(env);
    expect(data(await client.get("/me")).legal_pending).toEqual([]);
    // As if the Terms had a new version since sign-up.
    await env.owner.query(
      "UPDATE user_legal_acceptances SET version = 'older' WHERE user_id = $1 AND document = 'terms'",
      [userId],
    );
    expect(data(await client.get("/me")).legal_pending).toEqual(["terms"]);
    expectStatus(await client.post("/me/legal-acceptances", { documents: ["contract"] }), 422);
    const accepted = await client.post("/me/legal-acceptances", { documents: ["terms"] });
    expectStatus(accepted, 200);
    expect(data(accepted).legal_pending).toEqual([]);
    expectStatus(await client.post("/me/legal-acceptances", { documents: ["terms"] }), 200);
    const { rows } = await env.owner.query(
      "SELECT version FROM user_legal_acceptances WHERE user_id = $1 AND document = 'terms' ORDER BY version",
      [userId],
    );
    expect(rows.map((r) => r.version)).toEqual([LEGAL_VERSIONS.terms, "older"]);
  });

  it("stores no plain passwords or tokens", async () => {
    const { email } = await signUp(env);
    const { rows } = await env.owner.query("SELECT password_hash FROM users WHERE email = $1", [email]);
    expect(rows[0].password_hash).toMatch(/^\$argon2id\$/);
    const tokens = await env.owner.query(
      "SELECT token_hash FROM user_tokens t JOIN users u ON u.id = t.user_id WHERE u.email = $1",
      [email],
    );
    for (const t of tokens.rows)
      expect(Buffer.isBuffer(t.token_hash) && t.token_hash.length === 32).toBe(true);
  });
});

describe("sessions", () => {
  it("logs in with the same generic error for unknown accounts and wrong passwords", async () => {
    const { email } = await signUp(env);
    const c = new Client(env.app);
    const wrong = await login(c, email, "wrong password 123456");
    const unknown = await login(c, uniqueEmail(), "wrong password 123456");
    expectStatus(wrong, 401);
    expectStatus(unknown, 401);
    expect(wrong.json().error.message).toBe(unknown.json().error.message);
    expectStatus(await login(c, email), 200);
    expectStatus(await c.get("/me"), 200);
  });

  it("locks the account after repeated failures", async () => {
    const { email } = await signUp(env);
    const c = new Client(env.app);
    for (let i = 0; i < 10; i++) await login(c, email, "wrong password 123456");
    expectStatus(await login(c, email), 429);
    env.clock.advance(16 * MINUTE);
    expectStatus(await login(c, email), 200);
  });

  it("requires the CSRF header on cookie-authenticated mutations", async () => {
    const { client } = await signUp(env);
    expectStatus(await client.req("PATCH", "/me", { name: "No CSRF" }, { "x-csrf-token": "" }), 403);
    expectStatus(await client.req("PATCH", "/me", { name: "Bad" }, { "x-csrf-token": "forged" }), 403);
    expectStatus(await client.patch("/me", { name: "Good" }), 200);
  });

  it("rejects tampered session cookies", async () => {
    const { client } = await signUp(env);
    const signed = client.cookies.get("vm_session")!;
    client.cookies.set(
      "vm_session",
      signed.replace(/.$/, (ch) => (ch === "A" ? "B" : "A")),
    );
    expectStatus(await client.get("/me"), 401);
  });

  it("expires idle sessions and logs out", async () => {
    const { client } = await signUp(env);
    env.clock.advance(31 * MINUTE);
    expectStatus(await client.get("/me"), 401);
    const { client: c2 } = await signUp(env);
    expectStatus(await c2.post("/auth/logout"), 204);
    expectStatus(await c2.get("/me"), 401);
  });

  it("lists and revokes other sessions", async () => {
    const { client, email } = await signUp(env);
    const other = new Client(env.app);
    await login(other, email);
    const sessions = data<any[]>(await client.get("/me/sessions"));
    expect(sessions).toHaveLength(2);
    const otherSession = sessions.find((s) => !s.current);
    expectStatus(await client.delete(`/me/sessions/${otherSession.id}`), 204);
    expectStatus(await other.get("/me"), 401);
    expectStatus(await client.get("/me"), 200);
  });
});

describe("password reset", () => {
  it("resets with a one-time token, revokes sessions, and answers the same for unknown emails", async () => {
    const { client, email } = await signUp(env);
    const anon = new Client(env.app);
    expectStatus(await anon.post("/auth/password/forgot", { email: uniqueEmail() }), 200);
    expectStatus(await anon.post("/auth/password/forgot", { email }), 200);
    const token = tokenFrom(await lastEmail(env, email, "password_reset"));
    const newPassword = "a brand new passphrase 99";
    expectStatus(await anon.post("/auth/password/reset", { token, password: newPassword }), 200);
    expectStatus(await anon.post("/auth/password/reset", { token, password: newPassword }), 422);
    expectStatus(await client.get("/me"), 401);
    expectStatus(await login(new Client(env.app), email, newPassword), 200);
  });

  it("a completed reset cancels every other reset link of the account", async () => {
    const { email } = await signUp(env);
    const anon = new Client(env.app);
    await anon.post("/auth/password/forgot", { email });
    const first = tokenFrom(await lastEmail(env, email, "password_reset"));
    await anon.post("/auth/password/forgot", { email });
    const second = tokenFrom(await lastEmail(env, email, "password_reset"));
    expect(second).not.toBe(first);
    expectStatus(
      await anon.post("/auth/password/reset", { token: second, password: "a brand new passphrase 98" }),
      200,
    );
    expectStatus(
      await anon.post("/auth/password/reset", { token: first, password: "yet another passphrase 97" }),
      422,
    );
  });

  it("refuses expired reset tokens", async () => {
    const { email } = await signUp(env);
    const anon = new Client(env.app);
    await anon.post("/auth/password/forgot", { email });
    const token = tokenFrom(await lastEmail(env, email, "password_reset"));
    env.clock.advance(31 * MINUTE);
    expectStatus(await anon.post("/auth/password/reset", { token, password: "another passphrase 77" }), 422);
  });
});

describe("two-step verification (TOTP)", () => {
  it("enrols, then requires a code at sign-in, accepts a recovery code once, and refuses replays", async () => {
    const { client, email } = await signUp(env);
    const setup = data(await client.post("/me/mfa/setup"));
    const step = () => env.services.identity.currentStep();
    expectStatus(
      await client.post("/me/mfa/enable", {
        code: "000000" === codeForStep(setup.secret, step()) ? "111111" : "000000",
      }),
      422,
    );
    const enabled = await client.post("/me/mfa/enable", { code: codeForStep(setup.secret, step()) });
    expectStatus(enabled, 200);
    const recovery: string[] = data(enabled).recovery_codes;
    expect(recovery).toHaveLength(10);
    const { rows } = await env.owner.query(
      "SELECT secret_ciphertext FROM mfa_factors f JOIN users u ON u.id = f.user_id WHERE u.email = $1",
      [email],
    );
    expect(rows[0].secret_ciphertext).not.toContain(setup.secret);

    const c = new Client(env.app);
    const res = await login(c, email);
    expect(data(res).mfa_required).toBe(true);
    expectStatus(await c.get("/me"), 401);
    expect((await c.get("/me")).json().error.code).toBe("mfa_required");
    env.clock.advance(60_000);
    const code = codeForStep(setup.secret, step());
    expectStatus(await c.post("/auth/mfa/verify", { code }), 200);
    expectStatus(await c.get("/me"), 200);

    // The same code cannot be used again in another session.
    const c2 = new Client(env.app);
    await login(c2, email);
    expectStatus(await c2.post("/auth/mfa/verify", { code }), 422);
    expectStatus(await c2.post("/auth/mfa/verify", { code: recovery[0] }), 200);
    const c3 = new Client(env.app);
    await login(c3, email);
    expectStatus(await c3.post("/auth/mfa/verify", { code: recovery[0] }), 422);

    expectStatus(await client.post("/me/mfa/disable", { password: "wrong password 123456" }), 422);
    expectStatus(await client.post("/me/mfa/disable", { password: PASSWORD }), 200);
    const c4 = new Client(env.app);
    expect(data(await login(c4, email)).mfa_required).toBe(false);
  });
});

describe("two-step verification hardening", () => {
  async function enrolled() {
    const { client, email } = await signUp(env);
    const setup = data(await client.post("/me/mfa/setup"));
    const step = () => env.services.identity.currentStep();
    expectStatus(await client.post("/me/mfa/enable", { code: codeForStep(setup.secret, step()) }), 200);
    env.clock.advance(60_000);
    return { email, secret: setup.secret as string, step };
  }
  const wrong = (good: string) => (good === "000000" ? "111111" : "000000");

  it("gives the session a new token once the second factor is done", async () => {
    const { email, secret, step } = await enrolled();
    const c = new Client(env.app);
    await login(c, email);
    const before = new Map(c.cookies);
    expectStatus(await c.post("/auth/mfa/verify", { code: codeForStep(secret, step()) }), 200);
    expect(c.cookies.get("vm_session")).not.toBe(before.get("vm_session"));
    expectStatus(await c.get("/me"), 200);
    // The cookie from before the second factor no longer signs anyone in.
    const stale = new Client(env.app);
    stale.cookies = before;
    expectStatus(await stale.get("/me"), 401);
  });

  it("signs the session out after five wrong codes", async () => {
    const { email, secret, step } = await enrolled();
    const c = new Client(env.app);
    await login(c, email);
    const good = codeForStep(secret, step());
    for (let i = 0; i < 4; i++) expectStatus(await c.post("/auth/mfa/verify", { code: wrong(good) }), 422);
    expectStatus(await c.post("/auth/mfa/verify", { code: wrong(good) }), 401);
    // Even the right code is refused now: the password has to be entered again.
    expectStatus(await c.post("/auth/mfa/verify", { code: good }), 401);
    const again = new Client(env.app);
    await login(again, email);
    expectStatus(await again.post("/auth/mfa/verify", { code: good }), 200);
  });
});

describe("absolute session lifetime", () => {
  it("ends a session after SESSION_TTL_HOURS even when active", async () => {
    const { client } = await signUp(env);
    for (let i = 0; i < 25; i++) {
      env.clock.advance(29 * MINUTE);
      await client.get("/me");
    }
    env.clock.advance(HOUR);
    expectStatus(await client.get("/me"), 401);
  });
});
