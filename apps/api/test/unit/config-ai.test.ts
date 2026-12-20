import { describe, expect, it } from "vitest";
import { loadConfig, previousSecrets } from "../../src/config/env.js";

const BASE = {
  NODE_ENV: "test",
  DATABASE_URL: "postgres://x:y@localhost:5432/db",
  AWS_REGION: "ap-south-1",
  CELL_ID: "test",
  SESSION_SECRET: "test-session-secret-that-is-long-enough-1234567890",
  MFA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
};

describe("writing assist configuration", () => {
  it("is off by default and needs a key to switch on", () => {
    expect(loadConfig(BASE)).toMatchObject({ AI_PROVIDER: "off", AI_MODEL: "claude-opus-5-5" });
    expect(() => loadConfig({ ...BASE, AI_PROVIDER: "anthropic" })).toThrow(/ANTHROPIC_API_KEY/);
    expect(loadConfig({ ...BASE, AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "k" }).AI_PROVIDER).toBe(
      "anthropic",
    );
  });
});

describe("key rotation configuration (R-05)", () => {
  it("accepts previous keys as comma-separated lists and checks each one", () => {
    const k1 = Buffer.alloc(32, 1).toString("base64");
    const k2 = Buffer.alloc(32, 2).toString("base64");
    const c = loadConfig({ ...BASE, MFA_ENCRYPTION_KEY_PREVIOUS: `${k1}, ${k2}` });
    expect(previousSecrets(c.MFA_ENCRYPTION_KEY_PREVIOUS)).toEqual([k1, k2]);
    expect(previousSecrets(loadConfig(BASE).SESSION_SECRET_PREVIOUS)).toEqual([]);
    expect(() => loadConfig({ ...BASE, MFA_ENCRYPTION_KEY_PREVIOUS: "c2hvcnQ=" })).toThrow(/32 bytes/);
    expect(() => loadConfig({ ...BASE, SESSION_SECRET_PREVIOUS: "too-short" })).toThrow(/at least 32/);
  });
});
