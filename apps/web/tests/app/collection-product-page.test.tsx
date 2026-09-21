import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

const loadCollectionProduct = vi.hoisted(() => vi.fn());
const loadPlatformProduct = vi.hoisted(() => vi.fn());
const loadPublishingStoreOptions = vi.hoisted(() => vi.fn());

vi.mock("@/lib/collection-service-client", () => ({ loadCollectionProduct }));
vi.mock("@/lib/publishing-service-client", () => ({ loadPlatformProduct, loadPublishingStoreOptions }));

import CollectionProductPage from "../../src/app/collection/products/[sourceProductId]/page.js";

describe("collection product page", () => {
  beforeEach(() => {
    loadCollectionProduct.mockReset();
    loadPlatformProduct.mockReset();
    loadPublishingStoreOptions.mockReset();
    loadPublishingStoreOptions.mockResolvedValue([]);
  });

  test("groups SKU images by SKC and keeps all images in the matching group", async () => {
    loadCollectionProduct.mockResolvedValue({
      product: {
        sourceProductId: "source-1",
        title: { text: "测试商品" },
        source: { platform: "1688", productId: "1688-1" },
        purchasePrice: null,
        collectedAt: "2026-09-08T00:00:00.000Z",
        attributes: [],
        variants: {
          axes: [{ code: "color", name: "颜色", values: [{ valueId: "red", label: "红色" }] }],
          skus: [],
        },
        resources: [
          { resourceId: "main-1", resourceRef: "main.jpg", kind: "image", role: "main", skcId: null },
          { resourceId: "red-1", resourceRef: "red-1.jpg", kind: "image", role: "sku", skcId: "red" },
          { resourceId: "red-2", resourceRef: "red-2.jpg", kind: "image", role: "sku", skcId: "red" },
        ],
      },
    });

    const html = renderToStaticMarkup(await CollectionProductPage({
      params: Promise.resolve({ sourceProductId: "source-1" }),
      searchParams: Promise.resolve({}),
    }));

    expect(html).toContain("按 SKC 分类的图片");
    expect(html).toContain("红色");
    expect(html).toContain("SKC：red");
    expect(html).toContain("red-1.jpg");
    expect(html).toContain("red-2.jpg");
  });

  test("shows source weight and volume in the product summary", async () => {
    loadCollectionProduct.mockResolvedValue({
      product: {
        sourceProductId: "source-1",
        title: { text: "测试商品" },
        source: { platform: "1688", productId: "1688-1" },
        purchasePrice: null,
        collectedAt: "2026-09-08T00:00:00.000Z",
        attributes: [
          { name: "毛重", value: "0.356 kg" },
          { name: "包装体积", value: "0.012 m³" },
        ],
        variants: { axes: [], skus: [] },
        resources: [],
      },
    });

    const html = renderToStaticMarkup(await CollectionProductPage({
      params: Promise.resolve({ sourceProductId: "source-1" }),
      searchParams: Promise.resolve({}),
    }));

    expect(html).toContain("商品重量");
    expect(html).toContain("0.356 kg");
    expect(html).toContain("商品体积");
    expect(html).toContain("0.012 m³");
  });

  test("shows collected package weight and dimensions in the product summary", async () => {
    loadCollectionProduct.mockResolvedValue({
      product: {
        sourceProductId: "source-1",
        title: { text: "测试商品" },
        source: { platform: "1688", productId: "1688-1" },
        purchasePrice: null,
        collectedAt: "2026-09-08T00:00:00.000Z",
        attributes: [{ name: "毛重", value: "380" }],
        package: { weightGrams: 380, dimensionsCm: { length: 30, width: 21, height: 12 } },
        variants: {
          axes: [{ code: "size", name: "尺码", values: [{ valueId: "36", label: "36" }] }],
          skus: [{
            sourceSkuId: "1688-1-36",
            enabled: true,
            selections: [{ axisCode: "size", valueId: "36" }],
            package: {
              weightGrams: 380,
              dimensionsCm: { length: 30, width: 21, height: 12 },
              volumeCubicCm: 7_560,
            },
          }],
        },
        resources: [],
      },
    });

    const html = renderToStaticMarkup(await CollectionProductPage({
      params: Promise.resolve({ sourceProductId: "source-1" }),
      searchParams: Promise.resolve({}),
    }));

    expect(html).toContain("商品重量");
    expect(html).toContain("380 g");
    expect(html).toContain("长 × 宽 × 高");
    expect(html).toContain("30 × 21 × 12 cm");
    expect(html).toContain("逐 SKU 的件重尺");
    expect(html).toContain("30 × 21 × 12");
    expect(html).toContain("7560");
  });

  test("groups claimed product main and detail images by source color", async () => {
    loadCollectionProduct.mockResolvedValue({
      product: {
        sourceProductId: "source-1",
        title: { text: "测试商品" },
        source: { platform: "1688", productId: "1688-1" },
        purchasePrice: null,
        collectedAt: "2026-09-08T00:00:00.000Z",
        attributes: [],
        variants: {
          axes: [{ code: "color", name: "颜色", values: [
            { valueId: "red", label: "红色（蝴蝶结）" },
            { valueId: "blue", label: "蓝色" },
          ] }],
          skus: [
            { sourceSkuId: "red-sku", enabled: true, selections: [{ axisCode: "color", valueId: "red" }] },
            { sourceSkuId: "blue-sku", enabled: true, selections: [{ axisCode: "color", valueId: "blue" }] },
          ],
        },
        resources: [
          { resourceId: "red-ref", resourceRef: "red-ref.jpg", kind: "image", role: "sku", skcId: "red" },
          { resourceId: "blue-ref", resourceRef: "blue-ref.jpg", kind: "image", role: "sku", skcId: "blue" },
          { resourceId: "red-main", resourceRef: "red-main.jpg", kind: "image", role: "main", skcId: null },
          { resourceId: "red-detail", resourceRef: "red-detail.jpg", kind: "image", role: "detail", skcId: null },
        ],
      },
    });
    loadPlatformProduct.mockResolvedValue({
      platformProductId: "platform-1",
      sourceProductId: "source-1",
      platform: "shein-us-marketplace",
      revisionId: "revision-1",
      version: 1,
      content: {
        skus: [
          { sourceSkuId: "red-sku", enabled: true },
          { sourceSkuId: "blue-sku", enabled: false },
        ],
        mediaClassification: { version: 1, status: "ready", colorAxisCode: "color" },
        media: [
          { sourceResourceId: "red-main", colorValueId: "red" },
          { sourceResourceId: "red-detail", colorValueId: "red" },
        ],
      },
    });

    const html = renderToStaticMarkup(await CollectionProductPage({
      params: Promise.resolve({ sourceProductId: "source-1" }),
      searchParams: Promise.resolve({ platformProductId: "platform-1" }),
    }));

    expect(html).toContain("红色（蝴蝶结）");
    expect(html).toContain("主图 1 · 详情图 1");
    expect(html).toContain("蓝色");
    expect(html).toContain("未选采购");
    expect(html).toContain("这个颜色暂无主图");
    expect(html).not.toContain("按 SKC 分类的图片");
  });
});
