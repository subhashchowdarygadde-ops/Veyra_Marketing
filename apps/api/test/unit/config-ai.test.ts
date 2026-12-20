import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config/env.js";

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
