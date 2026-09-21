import { describe, expect, test } from "vitest";
import { inspectImage } from "../src/image-metadata.js";

describe("image metadata inspection", () => {
  test("reads PNG, JPEG, and WebP dimensions from file bytes", () => {
    expect(inspectImage(png(1200, 1300))).toEqual({
      mimeType: "image/png", width: 1200, height: 1300,
    });
    expect(inspectImage(jpeg(1280, 1024))).toEqual({
      mimeType: "image/jpeg", width: 1280, height: 1024,
    });
    expect(inspectImage(webp(900, 700))).toEqual({
      mimeType: "image/webp", width: 900, height: 700,
    });
  });

  test("rejects truncated images and mismatched declared MIME types", () => {
    expect(() => inspectImage(new Uint8Array([0x89, 0x50]))).toThrow(
      "unsupported content type",
    );
    expect(() => inspectImage(jpeg(10, 10).slice(0, -2))).toThrow(
      "file is incomplete",
    );
    expect(() => inspectImage(png(10, 10).slice(0, -12))).toThrow(
      "file is incomplete",
    );
    expect(() => inspectImage(webp(10, 10).slice(0, -1))).toThrow(
      "file is incomplete",
    );
    expect(() => inspectImage(png(10, 10), "image/jpeg")).toThrow(
      "does not match its declared MIME type",
    );
  });
});

function png(width: number, height: number) {
  const body = new Uint8Array(36);
  body.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(body.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  body.set([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0, 0, 0, 0], 24);
  return body;
}

function jpeg(width: number, height: number) {
  return new Uint8Array([
    0xff, 0xd8, 0xff, 0xc0, 0, 8, 8,
    height >> 8, height & 0xff, width >> 8, width & 0xff, 0,
    0xff, 0xd9,
  ]);
}

function webp(width: number, height: number) {
  const body = new Uint8Array(30);
  body.set([0x52, 0x49, 0x46, 0x46], 0);
  body.set([0x57, 0x45, 0x42, 0x50], 8);
  body.set([0x56, 0x50, 0x38, 0x58], 12);
  new DataView(body.buffer).setUint32(4, body.length - 8, true);
  writeUint24(body, 24, width - 1);
  writeUint24(body, 27, height - 1);
  return body;
}

function writeUint24(body: Uint8Array, offset: number, value: number) {
  body[offset] = value & 0xff;
  body[offset + 1] = value >> 8 & 0xff;
  body[offset + 2] = value >> 16 & 0xff;
}
