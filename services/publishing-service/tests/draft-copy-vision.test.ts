import { describe, expect, test, vi } from "vitest";
import { createDraftCopyVision } from "../src/draft-copy-vision.js";
import type { CollectedProduct } from "../src/collection-service-import.js";

const sampleProduct: CollectedProduct = {
  sourceProductId: "prod-vision-1",
  archived: false,
  source: { platform: "1688", productId: "8888", canonicalUrl: "https://detail.1688.com/offer/8888.html" },
  title: { language: "zh", text: "新款法式复古方头粗跟单鞋女" },
  variants: {
    axes: [{ code: "color", name: "颜色", values: [{ valueId: "black", label: "黑色" }] }],
    skus: [{ sourceSkuId: "sku-1", enabled: true }],
  },
  resources: [
    {
      resourceId: "r-detail",
      kind: "image",
      role: "detail",
      skcId: null,
      sourceUrl: "https://img.example/detail.jpg",
      resourceRef: "detail.jpg",
      localPath: "/tmp/detail.jpg",
      mimeType: "image/jpeg",
      sha256: "a",
      byteSize: 100,
      width: 800,
      height: 800,
    },
    {
      resourceId: "r-main",
      kind: "image",
      role: "main",
      skcId: null,
      sourceUrl: "https://img.example/main.jpg",
      resourceRef: "main.jpg",
      localPath: "/tmp/main.jpg",
      mimeType: "image/jpeg",
      sha256: "b",
      byteSize: 100,
      width: 800,
      height: 800,
    },
    {
      resourceId: "r-sku",
      kind: "image",
      role: "sku",
      skcId: "black",
      sourceUrl: "https://img.example/sku.jpg",
      resourceRef: "sku.jpg",
      localPath: "/tmp/sku.jpg",
      mimeType: "image/jpeg",
      sha256: "c",
      byteSize: 100,
      width: 800,
      height: 800,
    },
  ],
};

const visionConfig = {
  provider: "modelscope",
  apiKey: "vision-key",
  baseUrl: "https://vision.example/v1",
  model: "Qwen/Qwen3-VL-8B-Instruct",
  fallbackModels: ["fallback-vl"],
  timeoutMs: 5_000,
  maxAttempts: 3,
};

describe("draft copy vision style extraction", () => {
  test("extracts deduplicated visual style tags from representative main/sku images", async () => {
    const encodedPaths: string[] = [];
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            tags: ["Square Toe", "block heel", "square toe", "buckle strap", "  "],
          }),
        },
      }],
    }), { status: 200, headers: { "content-type": "application/json" } }));

    const boundary = createDraftCopyVision(visionConfig, {
      fetchImpl,
      encodeImage: async (path) => {
        encodedPaths.push(path);
        return `data:image/jpeg;base64,${Buffer.from(path).toString("base64")}`;
      },
    })!;

    const result = await boundary.extractStyleTags(sampleProduct, new Date("2026-12-08T10:00:00Z"));
    expect(encodedPaths).toEqual(["/tmp/main.jpg", "/tmp/sku.jpg"]);
    expect(result).toEqual({
      tags: ["Square Toe", "block heel", "buckle strap"],
      briefVersion: "visual-brief-v3",
      extractedAt: "2026-12-08T10:00:00.000Z",
      model: "Qwen/Qwen3-VL-8B-Instruct",
    });
  });

  test("extracts structured buyer brief fields and encodes up to 512px", async () => {
    const dimensions: number[] = [];
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            productPositioning: "fluffy open-toe plush house slides",
            tags: ["Open Toe", "Fluffy Fur"],
            silhouetteAndDetails: ["plush wide strap", "textured flat sole"],
            wearingOccasions: ["indoor lounging", "quick outdoor steps"],
            occasionSuggestion: " Wear these slides while lounging indoors. ",
            misleadingSourceTerms: ["2026新款", "夏季沙滩凉鞋"],
          }),
        },
      }],
    }), { status: 200, headers: { "content-type": "application/json" } }));

    const boundary = createDraftCopyVision(visionConfig, {
      fetchImpl,
      encodeImage: async (_path, maxDimension) => {
        dimensions.push(maxDimension);
        return "data:image/jpeg;base64,ZmFrZQ==";
      },
    })!;

    const result = await boundary.extractStyleTags(sampleProduct, new Date("2026-12-08T10:00:00Z"));
    expect(dimensions).toEqual([512, 512]);
    expect(result).toEqual({
      briefVersion: "visual-brief-v3",
      productPositioning: "fluffy open-toe plush house slides",
      tags: ["Open Toe", "Fluffy Fur"],
      silhouetteAndDetails: ["plush wide strap", "textured flat sole"],
      wearingOccasions: ["indoor lounging", "quick outdoor steps"],
      occasionSuggestion: "Wear these slides while lounging indoors.",
      misleadingSourceTerms: ["2026新款", "夏季沙滩凉鞋"],
      extractedAt: "2026-12-08T10:00:00.000Z",
      model: "Qwen/Qwen3-VL-8B-Instruct",
    });
  });

  test("strips thinking blocks before parsing visual style tags", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      choices: [{
        message: {
          content: "<think>checking image textures</think>\n{\"tags\": [\"Fluffy Fur\", \"Open Toe\"]}",
        },
      }],
    }), { status: 200, headers: { "content-type": "application/json" } }));

    const boundary = createDraftCopyVision(visionConfig, {
      fetchImpl,
      encodeImage: async () => "data:image/jpeg;base64,ZmFrZQ==",
    })!;

    const result = await boundary.extractStyleTags(sampleProduct, new Date("2026-12-08T10:00:00Z"));
    expect(result?.tags).toEqual(["Fluffy Fur", "Open Toe"]);
  });

  test("falls back cleanly to undefined when vision models fail or return invalid payloads", async () => {
    const fetchImpl = vi.fn(async () => new Response("server error", { status: 500 }));
    const boundary = createDraftCopyVision(visionConfig, {
      fetchImpl,
      encodeImage: async () => "data:image/jpeg;base64,ZmFrZQ==",
    })!;

    const result = await boundary.extractStyleTags(sampleProduct, new Date("2026-12-08T10:00:00Z"));
    expect(result).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
