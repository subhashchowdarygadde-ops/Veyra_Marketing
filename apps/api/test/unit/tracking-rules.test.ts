import { describe, expect, it } from "vitest";
import type { ErrorDetail } from "../../src/shared/errors.js";
import {
  checkEventName,
  checkOccurredAt,
  checkProperties,
  timelineEntry,
} from "../../src/modules/tracking/domain/events.js";

const run = (fn: (e: ErrorDetail[]) => void) => {
  const e: ErrorDetail[] = [];
  fn(e);
  return e.map((x) => x.code);
};

describe("tracked event rules", () => {
  it("accepts customer event names and keeps system prefixes", () => {
    expect(run((e) => checkEventName("order_completed", "x", e))).toEqual([]);
    expect(run((e) => checkEventName("checkout.step_2", "x", e))).toEqual([]);
    expect(run((e) => checkEventName("segment.entered", "x", e))).toEqual(["reserved"]);
    expect(run((e) => checkEventName("Order Completed", "x", e))).toEqual(["invalid"]);
    expect(run((e) => checkEventName("a".repeat(65), "x", e))).toEqual(["invalid"]);
  });

  it("limits properties by count, name and size", () => {
    expect(run((e) => checkProperties({ total: 1, "utm.source": "x" }, "p", e))).toEqual([]);
    expect(run((e) => checkProperties({ "bad key": 1 }, "p", e))).toEqual(["invalid"]);
    expect(run((e) => checkProperties({ big: "x".repeat(9000) }, "p", e))).toEqual(["too_large"]);
  });

  it("accepts events from the last 30 days and a few minutes of clock skew", () => {
    const now = new Date("2026-06-15T12:00:00Z");
    expect(run((e) => checkOccurredAt(new Date("2026-05-20T00:00:00Z"), now, "t", e))).toEqual([]);
    expect(run((e) => checkOccurredAt(new Date("2026-05-01T00:00:00Z"), now, "t", e))).toEqual(["too_old"]);
    expect(run((e) => checkOccurredAt(new Date("2026-06-15T12:04:00Z"), now, "t", e))).toEqual([]);
    expect(run((e) => checkOccurredAt(new Date("2026-06-15T13:00:00Z"), now, "t", e))).toEqual(["in_future"]);
  });

  it("puts only domain events about one contact on the timeline", () => {
    expect(
      timelineEntry({ event_type: "list.member_added", payload: { contact_id: "c1", list_id: "l1" } }),
    ).toEqual({
      contactId: "c1",
      properties: { list_id: "l1" },
    });
    expect(timelineEntry({ event_type: "brand.created", payload: { brand_id: "b" } })).toBeNull();
    expect(
      timelineEntry({ event_type: "contact.suppressed", payload: { contact_id: null, channel: "email" } }),
    ).toBeNull();
  });
});
