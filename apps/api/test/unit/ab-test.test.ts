import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { pickWinner, variantFor } from "../../src/modules/campaigns/domain/ab-test.js";

describe("A/B test split", () => {
  it("is stable and close to the chosen share", () => {
    const campaign = randomUUID();
    const contacts = Array.from({ length: 20_000 }, () => randomUUID());
    const groups = contacts.map((c) => variantFor(campaign, c, 20));
    expect(contacts.map((c) => variantFor(campaign, c, 20))).toEqual(groups);
    const share = (v: string) => groups.filter((g) => g === v).length / contacts.length;
    expect(share("a")).toBeGreaterThan(0.09);
    expect(share("a")).toBeLessThan(0.11);
    expect(share("b")).toBeGreaterThan(0.09);
    expect(share("b")).toBeLessThan(0.11);
  });
});

describe("A/B test winner", () => {
  const v = (delivered: number, opened: number, clicked: number) => ({
    sent: delivered,
    delivered,
    opened,
    clicked,
  });
  it("picks the higher rate on the chosen metric", () => {
    expect(pickWinner(v(100, 30, 2), v(100, 20, 5), "opens").winner).toBe("a");
    const clicks = pickWinner(v(100, 30, 2), v(100, 20, 5), "clicks");
    expect(clicks.winner).toBe("b");
    expect(clicks.result.b.rate).toBe(0.05);
    expect(clicks.result.reason).toMatch(/Subject B/);
  });
  it("keeps A on a tie or without data", () => {
    expect(pickWinner(v(100, 10, 1), v(100, 10, 1), "opens").winner).toBe("a");
    expect(pickWinner(v(0, 0, 0), v(50, 10, 1), "opens").result.reason).toMatch(/Not enough/);
  });
});
