import { describe, expect, it } from "vitest";
import { checkText, isE164, smsLength } from "../../src/modules/messaging/domain/texts.js";

describe("SMS length", () => {
  it("counts GSM-7 texts in 160 or 153 septets, extension characters as two", () => {
    expect(smsLength("")).toMatchObject({ parts: 0 });
    expect(smsLength("a".repeat(160))).toMatchObject({
      encoding: "gsm7",
      units: 160,
      parts: 1,
      remaining: 0,
    });
    expect(smsLength("a".repeat(161))).toMatchObject({ parts: 2, remaining: 306 - 161 });
    expect(smsLength("€10 [sale]")).toMatchObject({ encoding: "gsm7", units: 13 });
  });

  it("falls back to UCS-2 for other characters, an emoji counting two", () => {
    expect(smsLength("नमस्ते")).toMatchObject({ encoding: "ucs2", units: 6, parts: 1, remaining: 64 });
    expect(smsLength("Hi 🎉")).toMatchObject({ encoding: "ucs2", units: 5 });
    expect(smsLength("é".repeat(10) + "ł".repeat(61))).toMatchObject({ encoding: "ucs2", parts: 2 });
  });
});

describe("text rules", () => {
  it("needs an opt-out in SMS and keeps within the limits", () => {
    expect(checkText("sms", "Sale today. Reply STOP to opt out")).toEqual([]);
    expect(checkText("sms", "Sale today").map((i) => i.code)).toEqual(["opt_out_missing"]);
    expect(checkText("sms", "a".repeat(1600) + " stop").map((i) => i.code)).toEqual(["too_long"]);
    expect(checkText("whatsapp", "Hello")).toEqual([]);
    expect(checkText("whatsapp", "x".repeat(1025)).map((i) => i.code)).toEqual(["too_long"]);
    expect(checkText("sms", " ").map((i) => i.code)).toEqual(["required"]);
  });

  it("accepts only E.164 numbers", () => {
    expect(isE164("+919876543210")).toBe(true);
    expect(isE164("09876543210")).toBe(false);
    expect(isE164("+0123456789")).toBe(false);
  });
});
