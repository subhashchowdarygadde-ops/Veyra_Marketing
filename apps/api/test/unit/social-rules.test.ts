import { describe, expect, it } from "vitest";
import { checkPost, lengthFor } from "../../src/modules/social/domain/rules.js";

const img = { id: "a", mime_type: "image/png" };

describe("social post rules", () => {
  it("counts like each network: X shortens links to 23 characters", () => {
    const long = `See ${"https://example.com/".padEnd(80, "x")}`;
    expect(lengthFor("x", long, null)).toBe(4 + 23);
    expect(lengthFor("linkedin", long, null)).toBe(long.length);
    expect(lengthFor("x", "Hi", "https://example.com/very/long/path")).toBe(3 + 23);
    expect(lengthFor("linkedin", "🙂🙂", null)).toBe(2);
  });

  it("applies the strictest rule of the chosen networks", () => {
    const body = "a".repeat(300);
    expect(checkPost({ networks: ["linkedin"], body, media: [], link_url: null })).toEqual([]);
    const both = checkPost({ networks: ["linkedin", "x", "instagram"], body, media: [], link_url: null });
    expect(both.map((i) => i.field)).toEqual(["body.x", "media.instagram"]);
    expect(both[0]!.message).toBe("X allows 280 characters; this is 300");
    const tooMany = checkPost({
      networks: ["x"],
      body: "Hi",
      media: [img, img, img, img, img],
      link_url: null,
    });
    expect(tooMany.map((i) => i.field)).toEqual(["media.x"]);
  });

  it("needs content, https links and images only", () => {
    expect(
      checkPost({ networks: [], body: " ", media: [], link_url: "http://x" }).map((i) => i.field),
    ).toEqual(["networks", "body", "link_url"]);
    expect(
      checkPost({
        networks: ["facebook"],
        body: "x",
        media: [{ id: "b", mime_type: "application/pdf" }],
        link_url: null,
      }).map((i) => i.field),
    ).toEqual(["media"]);
  });
});
