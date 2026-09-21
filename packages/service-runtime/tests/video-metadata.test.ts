import { describe, expect, test } from "vitest";
import { inspectVideo } from "../src/video-metadata.js";

describe("video metadata inspection", () => {
  test("recognizes MP4 and WebM from file bytes", () => {
    expect(inspectVideo(mp4())).toEqual({ mimeType: "video/mp4" });
    expect(inspectVideo(webm())).toEqual({ mimeType: "video/webm" });
  });

  test("rejects unsupported bytes and mismatched declared MIME types", () => {
    expect(() => inspectVideo(new Uint8Array([1, 2, 3]))).toThrow(
      "unsupported content type",
    );
    expect(() => inspectVideo(mp4(), "video/webm")).toThrow(
      "does not match its declared MIME type",
    );
  });
});

function mp4(): Uint8Array {
  return new Uint8Array([
    0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0,
    0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x32,
  ]);
}

function webm(): Uint8Array {
  return new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]);
}
