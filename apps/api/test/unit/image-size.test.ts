import { describe, expect, it } from "vitest";
import { imageSize } from "../../src/modules/content/domain/image-size.js";

const png = (w: number, h: number) => {
  const b = Buffer.alloc(33);
  b.writeUInt32BE(0x89504e47, 0);
  b.writeUInt32BE(0x0d0a1a0a, 4);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};
const gif = Buffer.concat([Buffer.from("GIF89a"), Buffer.from([0x40, 0x01, 0xf0, 0x00])]);
// SOI, an APP0 segment, then SOF0 with height 480 and width 640.
const jpeg = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03,
]);
const webpX = (() => {
  const b = Buffer.alloc(30);
  b.write("RIFF", 0, "ascii");
  b.write("WEBP", 8, "ascii");
  b.write("VP8X", 12, "ascii");
  b.writeUIntLE(1199, 24, 3);
  b.writeUIntLE(627, 27, 3);
  return b;
})();

describe("imageSize", () => {
  it("reads PNG, GIF, JPEG and WebP headers", () => {
    expect(imageSize(png(1200, 628))).toEqual({ width: 1200, height: 628 });
    expect(imageSize(gif)).toEqual({ width: 320, height: 240 });
    expect(imageSize(jpeg)).toEqual({ width: 640, height: 480 });
    expect(imageSize(webpX)).toEqual({ width: 1200, height: 628 });
  });
  it("returns null for other or cut-short data", () => {
    expect(imageSize(Buffer.from("%PDF-1.7"))).toBeNull();
    expect(imageSize(png(1200, 628).subarray(0, 10))).toBeNull();
    expect(imageSize(png(0, 10))).toBeNull();
  });
});
