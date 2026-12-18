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
    const isClassificationProduct = sourceProductId === "classification-product";
    const isSourceMappingProduct = sourceProductId === "1688-shoe-product";
    const isSlipperCopyProduct = sourceProductId === "1688-slipper-copy-product";
    const isMediaSelectionProduct = sourceProductId === "media-selection-product";
    const isSkuPackageProduct = sourceProductId === "sku-package-product";
    const isFirstListingProduct = sourceProductId === "first-listing-product";
    const firstListingSizes = [32, 35, 36, 48];
    const productId = isSourceMappingProduct || isSlipperCopyProduct
      ? "1067223815879"
      : sourceProductId.replace(/^collected-product-/, "source-");
    const product = {
      sourceProductId,
      archived: false,
      source: {
        platform: isSourceMappingProduct || isSlipperCopyProduct ? "1688" : sourceProductId.includes("shein") ? "shein" : "aliexpress",
        productId,
        canonicalUrl: `https://example.test/products/${encodeURIComponent(productId)}`,
      },
      title: {
        language: isSlipperCopyProduct ? "zh" : "en",
        text: isSlipperCopyProduct
          ? "居家鞋毛毛拖鞋大码柔软舒适外穿凉拖夏季沙滩凉鞋防滑2026新款"
          : isSourceMappingProduct
            ? "Women loafers casual shoes"
            : "Classic necklace",
      },
      ...(isSourceMappingProduct
        ? { sourceCategory: { name: "乐福鞋", path: ["女鞋", "乐福鞋"] } }
        : {}),
      attributes: sourceProductId === "package-product"
        ? [{ name: "包装体积", value: "30+20+10" }]
        : isSlipperCopyProduct
          ? [
              { attributeId: "attr-1", name: "鞋面材质", value: "毛绒" },
              { attributeId: "attr-2", name: "拖鞋种类", value: "套趾拖鞋" },
              { attributeId: "attr-3", name: "最晚发货时间", value: "4-7天" },
              { attributeId: "attr-4", name: "产地", value: "浙江台州" },
              { attributeId: "attr-5", name: "货号", value: "2618" },
              { attributeId: "attr-6", name: "风格", value: "其他" },
            ]
        : isSourceMappingProduct
          ? [
              { attributeId: "offer-11", name: "鞋面材质", value: "PU" },
              { attributeId: "offer-code", name: "货号", value: "M59-82" },
            ]
          : [],
      standardCategoryId: isSlipperCopyProduct
        ? "women-shoes.slippers"
        : isSourceMappingProduct
          ? "women-shoes.loafers"
          : "adult-fashion-jewelry.necklace",
      variants: isFirstListingProduct ? {
        axes: [
          { code: "color", name: "颜色", values: [{ valueId: "red", label: "红色" }] },
          { code: "size", name: "尺码", values: firstListingSizes.map((size) => ({ valueId: `size-${size}`, label: String(size) })) },
        ],
        skus: firstListingSizes.map((size) => ({
          sourceSkuId: `first-listing-${size}`, enabled: true,
          selections: [{ axisCode: "color", valueId: "red" }, { axisCode: "size", valueId: `size-${size}` }],
        })),
      } : isClassificationProduct ? {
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
      } : isSkuPackageProduct ? {
        // 各 SKU 的件重尺不同：36 码 750 g、43 码 890 g。
        axes: [{
          code: "size",
          name: "Size",
          values: [{ valueId: "size-36", label: "36" }, { valueId: "size-43", label: "43" }],
        }],
        skus: [
          {
            sourceSkuId: `${sourceProductId}-36`,
            enabled: true,
            selections: [{ axisCode: "size", valueId: "size-36" }],
            package: { weightGrams: 750, dimensionsCm: { length: 38, width: 28, height: 15 } },
          },
          {
            sourceSkuId: `${sourceProductId}-43`,
            enabled: true,
            selections: [{ axisCode: "size", valueId: "size-43" }],
            package: { weightGrams: 890, dimensionsCm: { length: 40, width: 30, height: 16 } },
          },
        ],
      } : {
        axes: [],
        skus: [{ sourceSkuId: `${sourceProductId}-sku`, enabled: true, selections: [] }],
      },
      purchasePrice: null,
      resources: isMediaSelectionProduct || isFirstListingProduct
        ? (isFirstListingProduct ? ["first"] : ["first", "second", "third"]).map((name, index) => ({
        resourceId: `image-${index + 1}`,
        kind: "image",
        role: index === 0 ? "sku" : "detail",
        skcId: isFirstListingProduct ? "red" : "black",
        sourceUrl: `https://images.example/${name}.jpg`,
        resourceRef: `skc/black/images/${name}.jpg`,
        localPath: `/tmp/collection-resources/${sourceProductId}/${name}.jpg`,
        mimeType: "image/jpeg",
        sha256: String(index + 4).repeat(64),
        byteSize: 4,
        width: 1400,
        height: 1300,
      })) : isClassificationProduct ? [{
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
