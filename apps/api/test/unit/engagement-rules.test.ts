import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  contactSendAt,
  earliestStart,
  wallTime,
  zonedInstant,
} from "../../src/modules/campaigns/domain/local-time.js";
import {
  NO_LINK,
  addPixel,
  looksAutomated,
  rewriteLinks,
  signTracking,
  trackableLinks,
  verifyTracking,
} from "../../src/modules/messaging/domain/engagement.js";

const key = createHmac("sha256", "k".repeat(32)).update("t").digest();
const claims = {
  orgId: "0190b9a0-0000-7000-8000-000000000001",
  messageId: "0190b9a0-0000-7000-8000-000000000002",
  linkId: "0190b9a0-0000-7000-8000-000000000003",
};

describe("tracking tokens", () => {
  it("round-trip and are short", () => {
    const t = signTracking(key, claims);
    expect(t.length).toBeLessThanOrEqual(80);
    expect(verifyTracking(key, t)).toEqual(claims);
  });

  it("reject tampering, other keys and junk", () => {
    const t = signTracking(key, claims);
    const flipped = (t[5] === "A" ? "B" : "A") + "";
    expect(verifyTracking(key, t.slice(0, 5) + flipped + t.slice(6))).toBeNull();
    const other = createHmac("sha256", "x".repeat(32)).update("t").digest();
    expect(verifyTracking(other, t)).toBeNull();
    expect(verifyTracking(key, "not-a-token")).toBeNull();
    expect(verifyTracking(key, "")).toBeNull();
  });

  it("carry the no-link id for the pixel", () => {
    expect(verifyTracking(key, signTracking(key, { ...claims, linkId: NO_LINK }))?.linkId).toBe(NO_LINK);
  });
});

describe("link rewriting", () => {
  const html =
    '<a href="https://shop.example/a?x=1&amp;y=2">A</a> <a href="https://app.veyra.test/unsubscribe?t=1">U</a>' +
    ' <a href="mailto:x@example.com">M</a> <a href="https://shop.example/a?x=1&amp;y=2">again</a></body>';

  it("finds web links once each, skipping our own hosts and other schemes", () => {
    expect(trackableLinks(html, new Set(["app.veyra.test"]))).toEqual(["https://shop.example/a?x=1&y=2"]);
  });

  it("rewrites only the links it is given an address for", () => {
    const out = rewriteLinks(html, (u) =>
      u.startsWith("https://shop.example") ? "https://t.test/r/abc" : null,
    );
    expect(out.match(/https:\/\/t\.test\/r\/abc/g)).toHaveLength(2);
    expect(out).toContain("https://app.veyra.test/unsubscribe?t=1");
    expect(out).toContain("mailto:x@example.com");
  });

  it("adds the pixel before the end of the body", () => {
    const out = addPixel("<html><body><p>Hi</p></body></html>", "https://t.test/o/x");
    expect(out).toMatch(/<img src="https:\/\/t\.test\/o\/x"[^>]*\/><\/body>/);
    expect(addPixel("<p>Hi</p>", "https://t.test/o/x")).toMatch(/<\/p><img/);
  });
});

describe("scanner clicks", () => {
  const now = new Date("2027-01-01T10:00:00Z");
  const person = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15";
  it("treats people's browsers as people", () => {
    expect(
      looksAutomated({ method: "GET", userAgent: person, sentAt: new Date("2027-01-01T09:00:00Z") }, now),
    ).toBe(false);
  });
  it("flags HEAD requests, scanners, missing agents and instant clicks", () => {
    expect(looksAutomated({ method: "HEAD", userAgent: person, sentAt: null }, now)).toBe(true);
    expect(looksAutomated({ method: "GET", userAgent: undefined, sentAt: null }, now)).toBe(true);
    expect(looksAutomated({ method: "GET", userAgent: "python-requests/2.31", sentAt: null }, now)).toBe(
      true,
    );
    expect(looksAutomated({ method: "GET", userAgent: "Barracuda Sentinel", sentAt: null }, now)).toBe(true);
    expect(
      looksAutomated({ method: "GET", userAgent: person, sentAt: new Date("2027-01-01T09:59:55Z") }, now),
    ).toBe(true);
  });
});

describe("contact-local time", () => {
  const nine = { year: 2027, month: 3, day: 14, hour: 9, minute: 0 };

  it("places a clock time in a zone", () => {
    expect(zonedInstant(nine, "Asia/Kolkata").toISOString()).toBe("2027-03-14T03:30:00.000Z");
    // New York is on daylight-saving time from 14 March 2027.
    expect(zonedInstant(nine, "America/New_York").toISOString()).toBe("2027-03-14T13:00:00.000Z");
    expect(zonedInstant(nine, "UTC").toISOString()).toBe("2027-03-14T09:00:00.000Z");
  });

  it("moves a time skipped by daylight saving forward, and picks the first of a repeated one", () => {
    expect(
      zonedInstant({ year: 2027, month: 3, day: 14, hour: 2, minute: 30 }, "America/New_York").toISOString(),
    ).toBe("2027-03-14T07:30:00.000Z");
    expect(
      zonedInstant({ year: 2027, month: 11, day: 7, hour: 1, minute: 30 }, "America/New_York").toISOString(),
    ).toBe("2027-11-07T05:30:00.000Z");
  });

  it("starts in the furthest-ahead zone and falls back to the organization's zone", () => {
    expect(earliestStart(nine).toISOString()).toBe("2027-03-13T19:00:00.000Z");
    expect(contactSendAt(nine, "Not/AZone", "Asia/Kolkata").toISOString()).toBe("2027-03-14T03:30:00.000Z");
    expect(contactSendAt(nine, null, "UTC").toISOString()).toBe("2027-03-14T09:00:00.000Z");
  });

  it("reads the clock time of an instant", () => {
    expect(wallTime(new Date("2027-01-01T03:30:00Z"), "Asia/Kolkata")).toEqual({
      year: 2027,
      month: 1,
      day: 1,
      hour: 9,
      minute: 0,
    });
  });
});
