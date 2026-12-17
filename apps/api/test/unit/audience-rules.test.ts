import { describe, expect, it } from "vitest";
import { validateAttributes, type FieldDef } from "../../src/modules/audience/domain/custom-fields.js";
import { channelState } from "../../src/modules/consent/domain/marketability.js";
import {
  identifierHash,
  identifierHint,
  normaliseEmail,
  normalisePhone,
} from "../../src/shared/identifiers.js";

describe("identifier normalisation", () => {
  it("lower-cases email without rewriting provider-specific parts", () => {
    expect(normaliseEmail("  Jane.Doe+news@Example.COM ")).toBe("jane.doe+news@example.com");
    expect(normaliseEmail("björn@exämple.de")).toBeNull(); // IDN domains must be given in punycode
    expect(normaliseEmail("no-at-sign")).toBeNull();
    expect(normaliseEmail("a@b")).toBeNull();
  });

  it("accepts only international phone numbers (E.164)", () => {
    expect(normalisePhone("+91 98765-43210")).toBe("+919876543210");
    expect(normalisePhone("0049 (151) 1234 5678")).toBe("+4915112345678");
    expect(normalisePhone("98765 43210")).toBeNull();
    expect(normalisePhone("+0 123456789")).toBeNull();
  });

  it("hashes per organization and channel, and masks hints", () => {
    const a = identifierHash("org-a", "email", "x@example.com");
    expect(a).not.toEqual(identifierHash("org-b", "email", "x@example.com"));
    expect(identifierHash("org-a", "sms", "+15550100")).not.toEqual(
      identifierHash("org-a", "whatsapp", "+15550100"),
    );
    expect(identifierHint("email", "jane@example.com")).toBe("j***@example.com");
    expect(identifierHint("sms", "+919876543210")).toBe("+91******3210");
  });
});

describe("custom attribute validation", () => {
  const defs: FieldDef[] = [
    { key: "n", label: "N", data_type: "number", options: [], archived_at: null },
    { key: "d", label: "D", data_type: "date", options: [], archived_at: null },
    { key: "b", label: "B", data_type: "boolean", options: [], archived_at: null },
    { key: "t", label: "T", data_type: "datetime", options: [], archived_at: null },
    { key: "u", label: "U", data_type: "url", options: [], archived_at: null },
    {
      key: "m",
      label: "M",
      data_type: "multi_select",
      options: [
        { value: "a", label: "A" },
        { value: "b", label: "B" },
      ],
      archived_at: null,
    },
    { key: "old", label: "Old", data_type: "text", options: [], archived_at: new Date() },
  ];

  it("converts valid values and reports each invalid one by field", () => {
    expect(validateAttributes(defs, { n: "1.5", d: "2028-02-29", b: "true", m: ["a", "a", "b"] })).toEqual({
      values: { n: 1.5, d: "2028-02-29", b: true, m: ["a", "b"] },
      errors: [],
    });
    const { errors } = validateAttributes(defs, {
      n: "1e999",
      d: "2027-02-29",
      b: "yes",
      m: ["c"],
      old: "x",
      z: 1,
    });
    expect(errors.map((e) => e.field)).toEqual([
      "attributes.n",
      "attributes.d",
      "attributes.b",
      "attributes.m",
      "attributes.old",
      "attributes.z",
    ]);
  });

  it("stores instants in UTC and accepts only web addresses", () => {
    expect(
      validateAttributes(defs, { t: "2027-03-01T09:30:00+05:30", u: "https://example.com/a b" }).values,
    ).toEqual({
      t: "2027-03-01T04:00:00.000Z",
      u: "https://example.com/a%20b",
    });
    const { errors } = validateAttributes(defs, { t: "2027-03-01T09:30:00", u: "javascript:alert(1)" });
    expect(errors.map((e) => e.field)).toEqual(["attributes.t", "attributes.u"]);
  });

  it("treats null and empty string as removal", () => {
    expect(validateAttributes(defs, { n: null, d: "" }).values).toEqual({ n: null, d: null });
  });
});

describe("marketability", () => {
  it("needs a recorded opt-in, an address and no suppression", () => {
    const base = { basis: "consent" as const, reachable: true, suppressed: false };
    expect(channelState({ ...base, status: "opted_in" }).marketable).toBe(true);
    expect(channelState({ ...base, status: null }).marketable).toBe(false);
    expect(channelState({ ...base, status: "opted_out" })).toMatchObject({ marketable: false, basis: null });
    expect(channelState({ ...base, status: "opted_in", suppressed: true }).marketable).toBe(false);
    expect(channelState({ ...base, status: "opted_in", reachable: false }).marketable).toBe(false);
  });
});
