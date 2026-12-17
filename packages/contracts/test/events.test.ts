import { describe, expect, it } from "vitest";
import { assertEventContract, EVENT_CATALOGUE, EventContractError } from "../src/index.js";

const id = "0193f3d0-7c1e-7a40-9f6e-2b1d4b0c9a11";

describe("event catalogue", () => {
  it("accepts a valid payload", () => {
    expect(() =>
      assertEventContract("organization.created", 1, "organization", {
        organization_id: id,
        default_brand_id: id,
        country: "DE",
        data_region: "eu-central-1",
      }),
    ).not.toThrow();
  });

  it("rejects unknown types, wrong versions, wrong subjects and extra fields", () => {
    expect(() => assertEventContract("nope.happened", 1, "x", {})).toThrow(EventContractError);
    expect(() =>
      assertEventContract("brand.created", 2, "brand", { brand_id: id, is_default: true }),
    ).toThrow(/no version 2/);
    expect(() =>
      assertEventContract("brand.created", 1, "member", { brand_id: id, is_default: true }),
    ).toThrow(/subject/);
    expect(() =>
      assertEventContract("brand.created", 1, "brand", { brand_id: id, is_default: true, email: "a@b.c" }),
    ).toThrow(/contract/);
  });

  it("names every event entity.verb_past", () => {
    for (const type of Object.keys(EVENT_CATALOGUE)) expect(type).toMatch(/^[a-z_]+\.[a-z_]+$/);
  });
});
