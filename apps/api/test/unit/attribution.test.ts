import { describe, expect, it } from "vitest";
import { attribute } from "../../src/modules/analytics/domain/attribution.js";

const at = (d: string) => new Date(`2027-03-${d}T10:00:00Z`);
const touch = (id: string, d: string) => ({
  sourceType: "campaign" as const,
  sourceId: id,
  clickedAt: at(d),
});

describe("attribution", () => {
  it("credits the first and last click in the 30 days before", () => {
    const r = attribute(
      [touch("c", "20"), touch("a", "02"), touch("b", "10"), touch("late", "28")],
      at("25"),
    );
    expect(r.first?.sourceId).toBe("a");
    expect(r.last?.sourceId).toBe("c");
  });

  it("ignores clicks outside the window and leaves no touch unattributed", () => {
    expect(attribute([touch("old", "01")], new Date("2027-04-15T10:00:00Z"))).toEqual({
      first: null,
      last: null,
    });
    expect(attribute([], at("10"))).toEqual({ first: null, last: null });
  });
});
