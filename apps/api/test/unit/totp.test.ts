import { describe, expect, it } from "vitest";
import {
  base32Decode,
  base32Encode,
  codeForStep,
  generateSecret,
  otpauthUrl,
  stepAt,
  verifyCode,
} from "../../src/modules/identity/domain/totp.js";

describe("TOTP (RFC 6238)", () => {
  // RFC 6238 Appendix B, SHA-1 secret "12345678901234567890", 8 digits -> last 6 digits here.
  const secret = base32Encode(Buffer.from("12345678901234567890"));
  it.each([
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
  ])("matches the RFC test vector at T=%i", (t, code) => {
    expect(codeForStep(secret, stepAt(new Date(t * 1000)))).toBe(code);
  });

  it("round-trips base32", () => {
    const buf = Buffer.from("any bytes \u0000\u00ff");
    expect(base32Decode(base32Encode(buf)).equals(buf)).toBe(true);
  });

  it("accepts one step of clock drift and refuses replays", () => {
    const s = generateSecret();
    const now = new Date("2026-12-17T09:00:00Z");
    const step = stepAt(now);
    expect(verifyCode(s, codeForStep(s, step - 1), now, null)).toBe(step - 1);
    expect(verifyCode(s, codeForStep(s, step + 1), now, null)).toBe(step + 1);
    expect(verifyCode(s, codeForStep(s, step - 3), now, null)).toBeNull();
    // A code at or before the last used step is a replay.
    expect(verifyCode(s, codeForStep(s, step), now, step)).toBeNull();
  });

  it("builds an otpauth URL with issuer and account", () => {
    const url = otpauthUrl("ABC", "ana@example.test");
    expect(url).toMatch(/^otpauth:\/\/totp\//);
    expect(url).toContain("secret=ABC");
    expect(url).toContain("issuer=VEYRA");
  });
});
