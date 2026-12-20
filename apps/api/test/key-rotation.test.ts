import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resealSecrets } from "../ops/reseal.js";
import { codeForStep } from "../src/modules/identity/index.js";
import { SecretBox, deriveKey } from "../src/shared/crypto.js";
import { withTenant } from "../src/shared/db.js";
import {
  Client,
  PASSWORD,
  createTestEnv,
  data,
  expectStatus,
  ownerWithOrg,
  type TestEnv,
} from "./helpers.js";

/**
 * Key rotation (Phase 8, R-05): after MFA_ENCRYPTION_KEY and SESSION_SECRET change, secrets sealed
 * before still open, links in emails already sent still work, and ops:reseal-secrets moves every
 * sealed secret to the new keys so the previous ones can be removed. Keys differ from the other test
 * files' keys, so rows of tests running at the same time are reported as unreadable and left alone.
 */
const OLD = {
  SESSION_SECRET: "old-session-secret-for-the-rotation-test-0123456789",
  MFA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
};
const NEW = {
  SESSION_SECRET: "new-session-secret-for-the-rotation-test-9876543210",
  MFA_ENCRYPTION_KEY: Buffer.alloc(32, 2).toString("base64"),
};

let before: TestEnv;
let after: TestEnv;
beforeAll(async () => {
  before = await createTestEnv({ ...OLD, DNS_TEST_DOMAINS: "true", WEBHOOKS_ALLOW_PRIVATE: "true" });
  after = await createTestEnv({
    ...NEW,
    SESSION_SECRET_PREVIOUS: OLD.SESSION_SECRET,
    MFA_ENCRYPTION_KEY_PREVIOUS: OLD.MFA_ENCRYPTION_KEY,
    DNS_TEST_DOMAINS: "true",
  });
});
afterAll(async () => {
  await before?.close();
  await after?.close();
});

describe("secret boxes", () => {
  it("open with previous keys, seal with the current one, and reseal only what needs it", () => {
    const oldBox = new SecretBox(OLD.MFA_ENCRYPTION_KEY);
    const sealed = oldBox.seal("JBSWY3DPEHPK3PXP");
    const rotated = new SecretBox(NEW.MFA_ENCRYPTION_KEY, [OLD.MFA_ENCRYPTION_KEY]);
    expect(rotated.open(sealed)).toBe("JBSWY3DPEHPK3PXP");
    const moved = rotated.reseal(sealed)!;
    expect(moved).not.toBe(sealed);
    expect(new SecretBox(NEW.MFA_ENCRYPTION_KEY).open(moved)).toBe("JBSWY3DPEHPK3PXP");
    expect(rotated.reseal(moved)).toBeNull();
    expect(() => new SecretBox(NEW.MFA_ENCRYPTION_KEY).open(sealed)).toThrow("No key opens");
  });
});

describe("rotating MFA_ENCRYPTION_KEY and SESSION_SECRET", () => {
  it("keeps sign-in, DKIM keys, webhook secrets and old unsubscribe links working, then reseals", async () => {
    // Before the rotation: an owner with an authenticator, a sending domain and a webhook endpoint.
    const o = await ownerWithOrg(before, "Rotation Co");
    const setup = data(await o.client.post("/me/mfa/setup"));
    const step = () => before.services.identity.currentStep();
    expectStatus(await o.client.post("/me/mfa/enable", { code: codeForStep(setup.secret, step()) }), 200);
    expectStatus(await o.client.post("/sending-domains", { domain: "rotation-co.test" }), 201);
    const ep = data(
      await o.client.post("/webhook-endpoints", {
        url: "http://127.0.0.1:9/hook",
        event_types: ["contact.created"],
      }),
    );
    const contact = data(
      await o.client.post("/contacts", { email: "ravi@example.test", first_name: "Ravi" }),
    );
    const links = before.services.preferences.emailLinks(o.orgId, contact.id, o.defaultBrandId, "test:1", {
      web: "https://app.example.test",
      api: "https://api.example.test",
    });
    const oldToken = new URL(links.unsubscribe_url).searchParams.get("token")!;

    // After the rotation, before resealing: the authenticator still signs in.
    const c = new Client(after.app);
    expect(data(await c.post("/auth/login", { email: o.email, password: PASSWORD })).mfa_required).toBe(true);
    after.clock.advance(60_000);
    const code = codeForStep(setup.secret, after.services.identity.currentStep());
    expectStatus(await c.post("/auth/mfa/verify", { code }), 200);
    // An unsubscribe link from an email sent before the rotation still opens.
    const view = (token: string) =>
      after.app.inject({ method: "POST", url: "/api/v1/public/unsubscribe/view", payload: { token } });
    expectStatus(await view(oldToken), 200);
    // A link signed with a key nobody has is refused.
    const forged = `${oldToken.split(".")[0]}.${"A".repeat(43)}`;
    expectStatus(await view(forged), 404);

    const boxes = {
      mfa: new SecretBox(NEW.MFA_ENCRYPTION_KEY, [OLD.MFA_ENCRYPTION_KEY]),
      dkim: new SecretBox(deriveKey(NEW.MFA_ENCRYPTION_KEY, "dkim-keys"), [
        deriveKey(OLD.MFA_ENCRYPTION_KEY, "dkim-keys"),
      ]),
      webhooks: new SecretBox(deriveKey(NEW.SESSION_SECRET, "webhook-secrets"), [
        deriveKey(OLD.SESSION_SECRET, "webhook-secrets"),
      ]),
    };
    const first = await resealSecrets(after.db, boxes);
    expect(first.mfa.resealed).toBeGreaterThanOrEqual(1);
    expect(first.dkim.resealed).toBeGreaterThanOrEqual(1);
    expect(first.webhooks.resealed).toBeGreaterThanOrEqual(1);
    // Rows of other test files use other keys: listed by id only and left as they were.
    expect(first.unreadable.every((u) => Object.keys(u).sort().join() === "id,table")).toBe(true);

    // Our rows now open with the new keys alone.
    const { rows } = await after.owner.query(
      "SELECT f.secret_ciphertext FROM mfa_factors f JOIN users u ON u.id = f.user_id WHERE u.email = $1",
      [o.email],
    );
    expect(new SecretBox(NEW.MFA_ENCRYPTION_KEY).open(rows[0].secret_ciphertext)).toBe(setup.secret);
    const sealed = await withTenant(after.db, o.orgId, async (tx) => ({
      dkim: await tx.selectFrom("sending_domains").select("dkim_private_key").executeTakeFirstOrThrow(),
      hook: await tx
        .selectFrom("webhook_endpoints")
        .select("secret_sealed")
        .where("id", "=", ep.id)
        .executeTakeFirstOrThrow(),
    }));
    expect(
      new SecretBox(deriveKey(NEW.MFA_ENCRYPTION_KEY, "dkim-keys")).open(sealed.dkim.dkim_private_key),
    ).toContain("PRIVATE KEY");
    expect(
      new SecretBox(deriveKey(NEW.SESSION_SECRET, "webhook-secrets")).open(sealed.hook.secret_sealed),
    ).toBe(ep.secret);

    // Running it again changes nothing of ours.
    const second = await resealSecrets(after.db, boxes);
    expect(second.mfa.current).toBeGreaterThanOrEqual(1);
    expect(second.dkim.current).toBeGreaterThanOrEqual(1);
    expect(second.webhooks.current).toBeGreaterThanOrEqual(1);
  });
});
