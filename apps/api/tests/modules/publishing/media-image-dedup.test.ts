import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CollectedProduct } from "../../../src/modules/publishing/collection-service-import.js";
import { generateSkcMedia } from "../../../src/modules/publishing/generated-skc-media.js";
import type { MediaColorClassificationResult } from "../../../src/modules/publishing/media-color-classifier.js";
import {
  computeImageDHash,
  hammingDistanceHex64,
  resolveClassifiedMedia,
} from "../../../src/modules/publishing/media-image-dedup.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "media-dedup-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeResource(
  overrides: Partial<CollectedProduct["resources"][number]> & { resourceId: string },
): CollectedProduct["resources"][number] {
  return {
    kind: "image",
    role: "detail",
    skcId: null,
    sourceUrl: `https://example.com/${overrides.resourceId}.jpg`,
    resourceRef: `assets/${overrides.resourceId}.jpg`,
    localPath: `/tmp/${overrides.resourceId}.jpg`,
    mimeType: "image/jpeg",
    sha256: `sha-${overrides.resourceId}`,
    byteSize: 1024,
    width: 800,
    height: 800,
    ...overrides,
  };
}

function makeProduct(resources: CollectedProduct["resources"]): CollectedProduct {
  return {
    sourceProductId: "prod-dedup-1",
    archived: false,
    source: { platform: "1688", productId: "998877", canonicalUrl: "https://detail.1688.com/998877.html" },
    title: { language: "zh-CN", text: "测试女鞋" },
    variants: {
      axes: [{
        code: "color",
        name: "颜色",
        values: [
          { valueId: "black", label: "黑色" },
          { valueId: "beige", label: "米色" },
        ],
      }],
      skus: [],
    },
    resources,
  };
}

function makeClassification(
  overrides: Partial<MediaColorClassificationResult> = {},
): MediaColorClassificationResult {
  return {
    assignments: new Map(),
    classification: {
      version: 5,
      status: "ready",
      colorAxisCode: "color",
      completedAt: "2026-12-26T00:00:00.000Z",
      method: "vision",
    },
    ...overrides,
  };
}

async function writePatternImage(
  path: string,
  width: number,
  height: number,
  mode: "gradient-a" | "gradient-b",
  quality: number,
) {
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 3;
      const nx = x / width;
      const ny = y / height;
      if (mode === "gradient-a") {
        raw[offset] = Math.round(nx * 255);
        raw[offset + 1] = Math.round((1 - ny) * 200);
        raw[offset + 2] = Math.round((Math.sin(nx * Math.PI * 2) * 0.5 + 0.5) * 255);
      } else {
        raw[offset] = Math.round((1 - nx) * 255);
        raw[offset + 1] = Math.round(ny * 255);
        raw[offset + 2] = Math.round((Math.cos(ny * Math.PI * 3) * 0.5 + 0.5) * 255);
      }
    }
  }
  await sharp(raw, { raw: { width, height, channels: 3 } })
    .jpeg({ quality })
    .toFile(path);
}

describe("media-image-dedup", () => {
  it("completely removes text-excluded images from color and unassigned buckets", async () => {
    const product = makeProduct([
      makeResource({ resourceId: "black-clean", role: "main" }),
      makeResource({ resourceId: "black-text", role: "detail" }),
      makeResource({ resourceId: "unassigned-text", role: "detail" }),
      makeResource({ resourceId: "unassigned-clean", role: "detail" }),
    ]);
    const result = makeClassification({
      assignments: new Map([["black-clean", "black"]]),
      excludedTextResourceIds: new Set(["black-text", "unassigned-text"]),
      excludedTextFallbackColors: new Map([["black-text", "black"]]),
    });

    const media = await resolveClassifiedMedia(product, result, { maxColorMedia: 11 });
    expect(media.map((item) => item.sourceResourceId)).toEqual([
      "black-clean",
      "black-clean:pad-2",
      "black-clean:pad-3",
      "unassigned-clean",
    ]);
  });

  it("restores 1 fallback image (preferring sku over detail) when all images for a color are text-excluded", async () => {
    const product = makeProduct([
      makeResource({ resourceId: "beige-detail-text", role: "detail", width: 1200, height: 1200 }),
      makeResource({ resourceId: "beige-sku-text", role: "sku", skcId: "beige", width: 800, height: 800 }),
      makeResource({ resourceId: "black-clean", role: "main" }),
    ]);
    const result = makeClassification({
      assignments: new Map([["black-clean", "black"]]),
      excludedTextResourceIds: new Set(["beige-detail-text", "beige-sku-text"]),
      excludedTextFallbackColors: new Map([
        ["beige-detail-text", "beige"],
        ["beige-sku-text", "beige"],
      ]),
    });

    const media = await resolveClassifiedMedia(product, result, { maxColorMedia: 11 });
    expect(media.map((item) => item.sourceResourceId)).toEqual([
      "beige-sku-text",
      "beige-sku-text:pad-2",
      "beige-sku-text:pad-3",
      "black-clean",
      "black-clean:pad-2",
      "black-clean:pad-3",
    ]);
    expect(media[0]?.colorValueId).toBe("beige");
    expect(media[1]?.assetRef).toBe(media[0]?.assetRef);
    expect(media[1]?.sourceAssetRef).toBe(media[0]?.sourceAssetRef);
    expect(media[1]?.width).toBe(media[0]?.width);
    expect(media[1]?.height).toBe(media[0]?.height);
    expect(media[1]?.colorValueId).toBe("beige");
  });

  it("pads only assigned colors with exactly 1 gallery image to 3, leaving 2-image and unassigned buckets unchanged", async () => {
    const product = makeProduct([
      makeResource({ resourceId: "black-only", role: "main" }),
      makeResource({ resourceId: "beige-1", role: "main" }),
      makeResource({ resourceId: "beige-2", role: "detail" }),
      makeResource({ resourceId: "unassigned-only", role: "detail" }),
    ]);
    const result = makeClassification({
      assignments: new Map([
        ["black-only", "black"],
        ["beige-1", "beige"],
        ["beige-2", "beige"],
      ]),
    });

    const media = await resolveClassifiedMedia(product, result, { maxColorMedia: 11 });
    expect(media.map((item) => item.sourceResourceId)).toEqual([
      "black-only",
      "black-only:pad-2",
      "black-only:pad-3",
      "beige-1",
      "beige-2",
      "unassigned-only",
    ]);
  });

  it("does not run dHash when bucket gallery count is within limit (<= 11)", async () => {
    const resources = Array.from({ length: 11 }, (_, idx) =>
      makeResource({ resourceId: `img-${idx}`, role: idx === 0 ? "main" : "detail" }));
    const product = makeProduct(resources);
    const result = makeClassification({
      assignments: new Map(resources.map((r) => [r.resourceId, "black"])),
    });
    const computeDHash = vi.fn(async () => "0000000000000000");

    const media = await resolveClassifiedMedia(product, result, {
      maxColorMedia: 11,
      computeDHash,
    });

    expect(computeDHash).not.toHaveBeenCalled();
    expect(media).toHaveLength(11);
  });

  it("deduplicates visually duplicate images via dHash when bucket exceeds 11, preferring higher resolution then role, and caps at 11", async () => {
    const resources = [
      // Duplicate cluster A: index 0 (low-res detail), index 1 (high-res detail), index 2 (same res main)
      makeResource({ resourceId: "a-low-detail", role: "detail", width: 500, height: 500 }),
      makeResource({ resourceId: "a-high-detail", role: "detail", width: 1200, height: 1200 }),
      makeResource({ resourceId: "a-high-main", role: "main", width: 1200, height: 1200 }),
      // 11 more unique images -> total 14 > 11; after merging 3 into 1 => 12 > 11 => cap to 11
      ...Array.from({ length: 11 }, (_, idx) =>
        makeResource({ resourceId: `u-${idx}`, role: "gallery", width: 800, height: 800 })),
    ];
    const product = makeProduct(resources);
    const result = makeClassification({
      assignments: new Map(resources.map((r) => [r.resourceId, "black"])),
    });

    const uniqueHashes = [
      "0000000000000001",
      "00000000000000ff",
      "000000000000ff00",
      "0000000000ff0000",
      "00000000ff000000",
      "000000ff00000000",
      "0000ff0000000000",
      "00ff000000000000",
      "ff00000000000000",
      "0f0f0f0f0f0f0f0f",
      "f0f0f0f0f0f0f0f0",
    ];
    const computeDHash = vi.fn(async (path: string) => {
      if (path.includes("a-low-detail")) return "aaaaaaaaaaaaaaaa";
      if (path.includes("a-high-detail")) return "aaaaaaaaaaaaaaab"; // Hamming distance 1
      if (path.includes("a-high-main")) return "aaaaaaaaaaaaaaa8"; // Hamming distance 1 from a-low-detail
      const match = /u-(\d+)/.exec(path);
      return uniqueHashes[Number(match?.[1] ?? 0)] ?? null;
    });

    const media = await resolveClassifiedMedia(product, result, {
      maxColorMedia: 11,
      computeDHash,
    });

    expect(computeDHash).toHaveBeenCalledTimes(14);
    expect(media).toHaveLength(11);
    // Winner of cluster A (a-high-main: highest area + main role) placed at earliest cluster index 0
    expect(media[0]?.sourceResourceId).toBe("a-high-main");
    expect(media.some((m) => m.sourceResourceId === "a-low-detail")).toBe(false);
    expect(media.some((m) => m.sourceResourceId === "a-high-detail")).toBe(false);
    expect(media.slice(1).map((m) => m.sourceResourceId)).toEqual(
      Array.from({ length: 10 }, (_, idx) => `u-${idx}`),
    );
  });

  it("computes consistent dHash via sharp for resized/recompressed duplicates", async () => {
    const dir = createTempDir();
    const imgA1 = join(dir, "a1.jpg");
    const imgA2 = join(dir, "a2.jpg");
    const imgB = join(dir, "b.jpg");

    await writePatternImage(imgA1, 400, 400, "gradient-a", 95);
    await writePatternImage(imgA2, 160, 160, "gradient-a", 55);
    await writePatternImage(imgB, 400, 400, "gradient-b", 90);

    const hashA1 = await computeImageDHash(imgA1);
    const hashA2 = await computeImageDHash(imgA2);
    const hashB = await computeImageDHash(imgB);

    expect(hashA1).not.toBeNull();
    expect(hashA2).not.toBeNull();
    expect(hashB).not.toBeNull();
    expect(hammingDistanceHex64(hashA1!, hashA2!)).toBeLessThanOrEqual(6);
    expect(hammingDistanceHex64(hashA1!, hashB!)).toBeGreaterThan(6);
  });

  it("excludes text-flagged images from generateSkcMedia unless a color has no non-text images", async () => {
    const dir = createTempDir();
    const blackText = join(dir, "black-text.jpg");
    const blackClean = join(dir, "black-clean.jpg");
    const beigeSkuText = join(dir, "beige-sku-text.jpg");

    await writePatternImage(blackText, 200, 200, "gradient-a", 90);
    await writePatternImage(blackClean, 200, 200, "gradient-b", 90);
    await writePatternImage(beigeSkuText, 200, 200, "gradient-a", 90);

    const product = makeProduct([
      makeResource({ resourceId: "black-text", role: "main", localPath: blackText, width: 200, height: 200 }),
      makeResource({ resourceId: "black-clean", role: "detail", localPath: blackClean, width: 200, height: 200 }),
      makeResource({ resourceId: "beige-sku-text", role: "sku", skcId: "beige", localPath: beigeSkuText, width: 200, height: 200 }),
    ]);

    const result = makeClassification({
      assignments: new Map([["black-clean", "black"]]),
      scenes: new Map([["black-text", "worn"], ["black-clean", "flat"]]),
      excludedTextResourceIds: new Set(["black-text", "beige-sku-text"]),
      excludedTextFallbackColors: new Map([
        ["black-text", "black"],
        ["beige-sku-text", "beige"],
      ]),
    });

    const generated = await generateSkcMedia(product, result, dir, new Date("2026-12-26T00:00:00.000Z"));
    const blackEntry = generated?.colors.find((c) => c.colorValueId === "black");
    const beigeEntry = generated?.colors.find((c) => c.colorValueId === "beige");

    expect(blackEntry?.square?.sourceResourceId).toBe("black-clean");
    expect(beigeEntry?.square?.sourceResourceId).toBe("beige-sku-text");
  });
});
