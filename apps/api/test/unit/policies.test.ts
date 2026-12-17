import { describe, expect, it } from "vitest";
import { checkPassword } from "../../src/modules/identity/domain/password-policy.js";
import { isCountry, isCurrency, isLocale, slugify } from "../../src/modules/organization/domain/naming.js";
import { SYSTEM_ROLES } from "../../src/modules/organization/domain/default-roles.js";
import { PERMISSIONS } from "../../src/modules/organization/domain/permission-catalogue.js";
import { PLANS, periodStart, planLimits } from "../../src/modules/platform/domain/plans.js";
import { contentDisposition } from "../../src/modules/platform/infrastructure/storage.js";

describe("password policy", () => {
  it("rejects short passwords and passwords built from the email", () => {
    expect(checkPassword("short", "a@b.test")).not.toBeNull();
    expect(checkPassword("ana.lopez@example.test!", "ana.lopez@example.test")).not.toBeNull();
    expect(checkPassword("correct horse battery staple", "ana@example.test")).toBeNull();
  });
});

describe("global-first naming rules", () => {
  it("validates ISO and BCP 47 codes without favouring any country", () => {
    expect(isCountry("IN")).toBe(true);
    expect(isCountry("DE")).toBe(true);
    expect(isCountry("XX")).toBe(false);
    expect(isCurrency("EUR")).toBe(true);
    expect(isCurrency("INR")).toBe(true);
    expect(isCurrency("ABC")).toBe(false);
    expect(isLocale("pt-BR")).toBe(true);
    expect(isLocale("not a locale")).toBe(false);
  });
  it("slugifies non-ASCII names", () => {
    expect(slugify("Müller & Söhne GmbH")).toBe("muller-sohne-gmbh");
    expect(slugify("東京")).toMatch(/^[a-z0-9-]+$/);
  });
});

describe("roles and permissions", () => {
  const codes = new Set(PERMISSIONS.map((p) => p.code));
  it("system roles only use catalogued permissions", () => {
    for (const r of SYSTEM_ROLES)
      for (const p of r.permissions) expect(codes.has(p), `${r.key}: ${p}`).toBe(true);
  });
  it("only owners and admins are forced to all brands, and only they manage brands and members", () => {
    for (const r of SYSTEM_ROLES) {
      expect(r.allBrandsOnly).toBe(r.key === "owner" || r.key === "admin");
      if (!r.allBrandsOnly) {
        expect(r.permissions).not.toContain("brands.manage");
        expect(r.permissions).not.toContain("org.members.manage");
      }
    }
  });
});

describe("plans", () => {
  it("trial has Pro limits and business is unlimited", () => {
    expect(planLimits("trial")).toEqual(planLimits("pro"));
    expect(Object.values(PLANS.business!.limits).every((v) => v === null)).toBe(true);
    expect(planLimits("free").brands).toBe(1);
    expect(() => planLimits("nope")).toThrow();
  });
  it("meters by UTC calendar month", () => {
    expect(periodStart(new Date("2026-12-31T23:59:59Z"))).toBe("2026-12-01");
    expect(periodStart(new Date("2027-01-01T00:00:00Z"))).toBe("2027-01-01");
  });
});

describe("downloads", () => {
  it("encodes file names safely in Content-Disposition", () => {
    const h = contentDisposition('report "final".pdf');
    expect(h).toContain('filename="report _final_.pdf"');
    expect(contentDisposition("übersicht.csv")).toContain("filename*=UTF-8''%C3%BCbersicht.csv");
  });
});
