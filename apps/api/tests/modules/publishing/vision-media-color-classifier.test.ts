import { describe, expect, it, vi } from "vitest";
import type { CollectedProduct } from "../../../src/modules/publishing/collection-service-import.js";
import type { VisionClassifierConfig } from "../../../src/modules/publishing/vision-classifier-config.js";
import {
  classifyProductMediaWithVision,
  VISION_MEDIA_COLOR_CLASSIFIER_VERSION,
} from "../../../src/modules/publishing/vision-media-color-classifier.js";

const testConfig: VisionClassifierConfig = {
  provider: "mock",
  apiKey: "test-key",
  baseUrl: "https://mock.vision.local/v1",
  model: "mock-vl",
  timeoutMs: 5_000,
  maxAttempts: 2,
};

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
    sourceProductId: "prod-1",
    archived: false,
    source: { platform: "1688", productId: "123456", canonicalUrl: "https://detail.1688.com/123456.html" },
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
      skus: [
        {
          sourceSkuId: "sku-1",
          enabled: true,
          selections: [{ axisCode: "color", valueId: "black" }],
          imageResourceIds: ["r-sku-black"],
        },
        {
          sourceSkuId: "sku-2",
          enabled: true,
          selections: [{ axisCode: "color", valueId: "beige" }],
          imageResourceIds: ["r-sku-beige"],
        },
      ],
    },
    resources,
  };
}

function mockCompletionResponse(items: Array<Record<string, unknown>>) {
  return new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify({ items }) } }],
  }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("classifyProductMediaWithVision", () => {
  it("keeps classifier version at 5 so existing drafts are not auto-reclassified", () => {
    expect(VISION_MEDIA_COLOR_CLASSIFIER_VERSION).toBe(5);
  });

  it("exempts text printed on brooches/badges and guides single-SKC code labels", async () => {
    const singleSkcProduct: CollectedProduct = {
      sourceProductId: "prod-brooch",
      archived: false,
      source: { platform: "1688", productId: "1098090715871", canonicalUrl: "https://detail.1688.com/1098090715871.html" },
      title: { language: "zh-CN", text: "Music Heals My Soul Vinyl Record Turntable Enamel Pin Retro" },
      variants: {
        axes: [{ code: "source-3216", name: "颜色", values: [{ valueId: "3216-1", label: "xz1597" }] }],
        skus: [{
          sourceSkuId: "sku-1",
          enabled: true,
          selections: [{ axisCode: "source-3216", valueId: "3216-1" }],
          imageResourceIds: ["img-5"],
        }],
      },
      resources: [
        makeResource({ resourceId: "img-5", role: "gallery", skcId: "3216-1" }),
        makeResource({ resourceId: "img-1", role: "main" }),
      ],
    };
    let capturedPrompt = "";
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ content?: Array<{ type: string; text?: string }> }>;
      };
      capturedPrompt = body.messages?.[0]?.content?.find((part) => part.type === "text")?.text ?? "";
      return mockCompletionResponse([
        { candidate: "c1", hasText: false, eligible: true, color: "3216-1", scene: "flat" },
        { candidate: "c2", hasText: false, eligible: true, color: "3216-1", scene: "flat" },
      ]);
    });
    const result = await classifyProductMediaWithVision(singleSkcProduct, testConfig, {
      fetchImpl: fetchMock as unknown as typeof fetch,
      encodeImage: async () => "data:image/jpeg;base64,AAAA",
    });
    expect(capturedPrompt).toContain("胸针/徽章本身的英文标语");
    expect(capturedPrompt).toContain("单 SKC 商品提示");
    expect(capturedPrompt).toContain("xz1597");
    expect(result.assignments.get("img-1")).toBe("3216-1");
    expect(result.assignments.get("img-5")).toBe("3216-1");
  });

  it("checks sku and exact-hash images for overlaid text and distinguishes physical shoe markings in prompt", async () => {
    const product = makeProduct([
      makeResource({ resourceId: "r-sku-black", role: "sku", skcId: "black", sha256: "hash-black" }),
      makeResource({ resourceId: "r-sku-beige", role: "sku", skcId: "beige", sha256: "hash-beige" }),
      makeResource({ resourceId: "r-main-dup-black", role: "main", sha256: "hash-black" }),
      makeResource({ resourceId: "r-detail-promo", role: "detail", sha256: "hash-promo" }),
      makeResource({ resourceId: "r-detail-clean", role: "detail", sha256: "hash-clean" }),
    ]);

    let capturedPrompt = "";
    const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => {
      const parsed = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: Array<{ type: string; text?: string }> }>;
      };
      capturedPrompt = parsed.messages[0]?.content.find((part) => part.type === "text")?.text ?? "";
      return mockCompletionResponse([
        // c1: r-sku-black -> clean SKU keeps authoritative color
        { candidate: "c1", hasText: false, eligible: false, color: "unassigned", scene: "flat" },
        // c2: r-sku-beige -> has overlaid text, excluded with authoritative fallback color
        { candidate: "c2", hasText: true, eligible: false, color: "unassigned", scene: "flat" },
        // c3: r-main-dup-black (same sha256 as r-sku-black) -> has overlaid text, excluded with known hash color
        { candidate: "c3", hasText: true, eligible: false, color: "unassigned", scene: "flat" },
        // c4: r-detail-promo -> has overlaid text, excluded with model fallback color
        { candidate: "c4", hasText: true, eligible: false, color: "beige", scene: "worn" },
        // c5: r-detail-clean -> clean, assigned by model with worn scene
        { candidate: "c5", hasText: false, eligible: true, color: "beige", scene: "worn" },
      ]);
    });

    const result = await classifyProductMediaWithVision(product, testConfig, {
      fetchImpl,
      encodeImage: async (path) => `data:image/jpeg;base64,${Buffer.from(path).toString("base64")}`,
      now: () => new Date("2026-12-26T00:00:00.000Z"),
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(capturedPrompt).toContain("后期叠加文字");
    expect(capturedPrompt).toContain("鞋垫印字");
    expect(capturedPrompt).toContain("hasText");

    expect(result.assignments.get("r-sku-black")).toBe("black");
    expect(result.assignments.get("r-detail-clean")).toBe("beige");
    expect(result.assignments.has("r-sku-beige")).toBe(false);
    expect(result.assignments.has("r-main-dup-black")).toBe(false);
    expect(result.assignments.has("r-detail-promo")).toBe(false);

    expect(result.scenes?.get("r-detail-clean")).toBe("worn");
    expect(result.scenes?.has("r-detail-promo")).toBe(false);

    expect(result.excludedTextResourceIds).toEqual(new Set([
      "r-sku-beige",
      "r-main-dup-black",
      "r-detail-promo",
    ]));
    expect(result.excludedTextFallbackColors?.get("r-sku-beige")).toBe("beige");
    expect(result.excludedTextFallbackColors?.get("r-main-dup-black")).toBe("black");
    expect(result.excludedTextFallbackColors?.get("r-detail-promo")).toBe("beige");
  });

  it("preserves authoritative SKU color when encodeImage fails without marking hasText", async () => {
    const product = makeProduct([
      makeResource({ resourceId: "r-sku-black", role: "sku", skcId: "black", sha256: "hash-black" }),
      makeResource({ resourceId: "r-sku-beige", role: "sku", skcId: "beige", sha256: "hash-beige" }),
      makeResource({ resourceId: "r-detail-clean", role: "detail", sha256: "hash-clean" }),
    ]);

    const fetchImpl = vi.fn<typeof fetch>(async () => mockCompletionResponse([
      { candidate: "c1", hasText: false, eligible: true, color: "black", scene: "flat" },
      { candidate: "c3", hasText: false, eligible: true, color: "beige", scene: "flat" },
    ]));

    const result = await classifyProductMediaWithVision(product, testConfig, {
      fetchImpl,
      encodeImage: async (path) => {
        if (path.includes("r-sku-beige")) throw new Error("unreadable");
        return `data:image/jpeg;base64,${Buffer.from(path).toString("base64")}`;
      },
    });

    expect(result.assignments.get("r-sku-black")).toBe("black");
    expect(result.assignments.get("r-sku-beige")).toBe("beige");
    expect(result.assignments.get("r-detail-clean")).toBe("beige");
    expect(result.excludedTextResourceIds?.size).toBe(0);
  });
});
