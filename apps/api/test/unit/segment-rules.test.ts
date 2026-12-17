import { describe, expect, it } from "vitest";
import {
  STANDARD_FIELDS,
  validateRules,
  type FieldInfo,
} from "../../src/modules/segmentation/domain/rules.js";
import { dateIn } from "../../src/modules/segmentation/application/compiler.js";

const info = (f: string): FieldInfo | null =>
  STANDARD_FIELDS[f] ?? (f === "attributes.plan" ? { kind: "enum", options: ["free", "pro"] } : null);
const g = (conditions: unknown[], match = "all") => ({ type: "group", match, conditions });
const tagId = "0190a5b4-0000-7000-8000-000000000001";

describe("segment rule validation", () => {
  it("accepts a valid tree and collects referenced ids", () => {
    const r = validateRules(
      g([
        { type: "tag", operator: "has_all", tag_ids: [tagId] },
        g([{ type: "field", field: "attributes.plan", operator: "in", value: ["pro"] }], "any"),
        { type: "consent", channel: "email", operator: "is", state: "opted_in", topic_id: tagId },
      ]),
      info,
    );
    expect(r.errors).toEqual([]);
    expect([...r.refs.tagIds]).toEqual([tagId]);
    expect([...r.refs.topicIds]).toEqual([tagId]);
    expect(r.timeBased).toBe(false);
  });

  it("marks relative date rules as time based", () => {
    const r = validateRules(
      g([{ type: "field", field: "created_at", operator: "more_than_days_ago", value: 30 }]),
      info,
    );
    expect(r).toMatchObject({ errors: [], timeBased: true });
  });

  it("rejects unknown fields, mismatched operators, bad values and options", () => {
    const r = validateRules(
      g([
        { type: "field", field: "password_hash", operator: "equals", value: "x" },
        { type: "field", field: "first_name", operator: "gt", value: "x" },
        { type: "field", field: "attributes.plan", operator: "in", value: ["enterprise"] },
        { type: "field", field: "created_at", operator: "between", value: ["2026-02-01", "2026-01-01"] },
        { type: "tag", operator: "has_any", tag_ids: ["not-a-uuid"] },
        { type: "consent", channel: "email", operator: "is", state: "marketable", topic_id: tagId },
      ]),
      info,
    );
    expect(r.errors.map((e) => e.field)).toEqual([
      "rules.conditions.0.field",
      "rules.conditions.1.operator",
      "rules.conditions.2.value",
      "rules.conditions.3.value",
      "rules.conditions.4.tag_ids",
      "rules.conditions.5.state",
    ]);
  });

  it("limits depth, group size and condition count", () => {
    const leaf = { type: "tag", operator: "has_any", tag_ids: [tagId] };
    expect(validateRules(g([g([g([g([leaf])])])]), info).errors[0]?.code).toBe("too_deep");
    expect(validateRules(g(Array(21).fill(leaf)), info).errors).toHaveLength(1);
    const many = g(Array.from({ length: 3 }, () => g(Array(20).fill(leaf))));
    expect(validateRules(many, info).errors.map((e) => e.code)).toEqual(["too_many"]);
    expect(validateRules({ type: "field" }, info).errors[0]?.field).toBe("rules");
    expect(validateRules(g([]), info).errors[0]?.code).toBe("required");
  });
});

describe("dateIn", () => {
  it("takes the calendar date in the organization's time zone", () => {
    const at = new Date("2026-03-01T23:30:00Z");
    expect(dateIn("UTC", at)).toBe("2026-03-01");
    expect(dateIn("Asia/Kolkata", at)).toBe("2026-03-02");
    expect(dateIn("America/New_York", at)).toBe("2026-03-01");
  });
});
