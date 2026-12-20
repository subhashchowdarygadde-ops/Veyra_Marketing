import { describe, expect, it } from "vitest";
import { healthScore, healthSigns, type HealthInputs } from "../../src/modules/analytics/domain/health.js";

const base: HealthInputs = {
  sent: 1000,
  delivered: 980,
  bouncedHard: 5,
  complained: 0,
  unsubscribed: 2,
  engaged: 300,
  contactsWithEmail: 1000,
  marketable: 800,
  domainsVerified: 1,
  domainsFailing: 0,
};

describe("marketing health", () => {
  it("rates a healthy program good and scores it 100", () => {
    const signs = healthSigns(base);
    expect(signs.every((s) => s.status === "good")).toBe(true);
    expect(healthScore(signs)).toBe(100);
  });

  it("flags high bounces and complaints, and averages the score", () => {
    const signs = healthSigns({ ...base, bouncedHard: 60, complained: 2 });
    const by = Object.fromEntries(signs.map((s) => [s.key, s.status]));
    expect(by).toMatchObject({ bounces: "poor", complaints: "watch" });
    expect(healthScore(signs)).toBe(Math.round((100 * 4 + 20 + 60) / 6));
  });

  it("leaves out signs without enough data", () => {
    const signs = healthSigns({ ...base, sent: 20, contactsWithEmail: 10, domainsVerified: 0 });
    expect(signs.filter((s) => s.status === "not_enough_data").map((s) => s.key)).toEqual([
      "bounces",
      "complaints",
      "unsubscribes",
      "engagement",
      "permission",
      "authentication",
    ]);
    expect(healthScore(signs)).toBeNull();
  });
});
