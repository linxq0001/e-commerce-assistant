import { createServer, type Server } from "node:http";
import { close, listen } from "../../../tests/support/http-service.js";

export async function startCollectionFixture(
  register: (resource: { close: () => Promise<void> }) => void,
): Promise<{ baseUrl: string }> {
  const server = createServer((request, response) => {
    const match = /^\/v1\/shared-products\/([^/]+)$/.exec(request.url ?? "");
    if (request.method !== "GET" || !match) {
      response.writeHead(404).end();
      return;
    }
    const sourceProductId = decodeURIComponent(match[1]!);
    const productId = sourceProductId.replace(/^collected-product-/, "source-");
    const isClassificationProduct = sourceProductId === "classification-product";
    const product = {
      sourceProductId,
      archived: false,
      source: {
        platform: sourceProductId.includes("shein") ? "shein" : "aliexpress",
        productId,
        canonicalUrl: `https://example.test/products/${encodeURIComponent(productId)}`,
      },
      title: { language: "en", text: "Classic necklace" },
      standardCategoryId: "adult-fashion-jewelry.necklace",
      variants: isClassificationProduct ? {
        axes: [{
          code: "color",
          name: "Color",
          values: [{ valueId: "red", label: "Red" }, { valueId: "black", label: "Black" }],
        }],
        skus: ["red", "black"].map((valueId) => ({
          sourceSkuId: `${sourceProductId}-${valueId}`,
          enabled: true,
          selections: [{ axisCode: "color", valueId }],
        })),
      } : {
        axes: [],
        skus: [{ sourceSkuId: `${sourceProductId}-sku`, enabled: true, selections: [] }],
      },
      purchasePrice: null,
      resources: isClassificationProduct ? [{
        resourceId: "red-sku",
        kind: "image",
        role: "sku",
        skcId: null,
        sourceUrl: "https://images.example/red-sku.jpg",
        resourceRef: "skc/red/images/red-sku.jpg",
        localPath: `/tmp/collection-resources/${sourceProductId}/red-sku.jpg`,
        mimeType: "image/jpeg",
        sha256: "2".repeat(64),
        byteSize: 4,
        width: 1400,
        height: 1300,
      }, {
        resourceId: "detail-unassigned",
        kind: "image",
        role: "detail",
        skcId: null,
        sourceUrl: "https://images.example/detail.jpg",
        resourceRef: "skc/unassigned/images/detail.jpg",
        localPath: `/tmp/collection-resources/${sourceProductId}/detail.jpg`,
        mimeType: "image/jpeg",
        sha256: "3".repeat(64),
        byteSize: 4,
        width: 1400,
        height: 1300,
      }] : [{
        resourceId: "image-1",
        kind: "image",
        role: "main",
        skcId: "default",
        sourceUrl: "https://images.example/classic-necklace.jpg",
        resourceRef: "skc/default/images/classic-necklace.jpg",
        localPath: `/tmp/collection-resources/${sourceProductId}/classic-necklace.jpg`,
        mimeType: "image/jpeg",
        sha256: "0".repeat(64),
        byteSize: 4,
        width: 1400,
        height: 1300,
      }, {
        resourceId: "video-1",
        kind: "video",
        role: null,
        skcId: "default",
        sourceUrl: "https://videos.example/classic-necklace.mp4",
        resourceRef: "skc/default/videos/classic-necklace.mp4",
        localPath: `/tmp/collection-resources/${sourceProductId}/classic-necklace.mp4`,
        mimeType: "video/mp4",
        sha256: "1".repeat(64),
        byteSize: 12,
        width: null,
        height: null,
      }],
    };
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(product));
  });
  const baseUrl = await listen(server);
  register({ close: async () => close(server) });
  return { baseUrl };
}

export type CollectionFixtureServer = Server;
