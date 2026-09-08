import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import {
  PlatformProductClaimForm,
  PlatformProductPool,
} from "../../src/components/platform-product-pool.js";
import { PlatformProductSpecSelector } from "../../src/components/platform-product-spec-selector.js";

describe("platform product pool", () => {
  const product = {
    platformProductId: "platform-product-1",
    sourceProductId: "source-product-1",
    platform: "shein-us-marketplace",
    version: 3,
    revisionCreatedAt: "2026-09-08T02:30:00.000Z",
    content: {
      sourceTitle: "珍珠蝴蝶结项链",
      title: { value: "Pearl Bow Necklace" },
      description: { value: "A delicate necklace." },
      media: [{ sourceAssetRef: "main/01.jpg" }],
      skus: [
        { sourceSkuId: "sku-white", name: "White", enabled: true },
        { sourceSkuId: "sku-gold", name: "Gold", enabled: false },
      ],
    },
    sourceProduct: {
      title: { text: "珍珠蝴蝶结项链" },
      source: {
        platform: "1688",
        productId: "1688-1",
        sourceCategory: { name: "项链", path: ["饰品", "项链"] },
      },
      purchasePrice: { money: { amount: "19.8", currency: "CNY" } },
      resources: [
        { kind: "image" as const, resourceRef: "main/01.jpg", role: "main" as const },
        { kind: "video" as const, resourceRef: "video/01.mp4", role: null },
      ],
      variants: {
        axes: [{
          code: "color",
          name: "颜色",
          values: [
            { valueId: "white", label: "米白" },
            { valueId: "gold", label: "金色" },
          ],
        }],
        skus: [
          { sourceSkuId: "sku-white", selections: [{ axisCode: "color", valueId: "white" }] },
          { sourceSkuId: "sku-gold", selections: [{ axisCode: "color", valueId: "gold" }] },
        ],
      },
    },
  };
  const stores = [{
    storeId: "store-1",
    name: "SHEIN 美国店",
    platform: "shein-us-marketplace",
  }];

  test("shows claimed products as full-width paginated rows", () => {
    const html = renderToStaticMarkup(<PlatformProductPool
      products={Array.from({ length: 21 }, (_, index) => ({
        ...product,
        platformProductId: `platform-product-${index + 1}`,
        sourceProductId: `source-product-${index + 1}`,
      }))}
      stores={stores}
      selectedPlatform="shein-us-marketplace"
    />);

    expect(html).toContain("已领取商品");
    expect(html).toContain('<table aria-label="已领取商品列表"');
    expect(html).toContain("Pearl Bow Necklace");
    expect(html).toContain("珍珠蝴蝶结项链");
    expect(html).toContain("已领取");
    expect(html).toContain(">编辑</a>");
    expect(html).toContain("/collection/products/source-product-1?platformProductId=platform-product-1&amp;platform=shein-us-marketplace");
    expect(html).toContain("/api/collection/shared-products/source-product-1/assets?ref=main%2F01.jpg");
    expect(html).toContain("第 1 / 2 页，共 21 件");
    expect(html).not.toContain("source-product-21");
    expect(html).toContain('<option value="20" selected="">20 条 / 页</option>');
  });

  test("uses grouped source specification options for claimed products", () => {
    const html = renderToStaticMarkup(<PlatformProductSpecSelector
      platformProduct={product}
      variants={product.sourceProduct.variants}
      returnPath="/collection/products/source-product-1?platformProductId=platform-product-1"
    />);

    expect(html).toContain("可采购规格");
    expect(html).toContain("保留需要采购的颜色和尺码");
    expect(html).toContain("米白");
    expect(html).toContain("金色");
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('name="skuSourceId" value="sku-white"');
    expect(html).toContain('name="enabledSkuId" value="sku-white"');
    expect(html).toContain("保存可采购规格");
  });

  test("offers only unclaimed products as visible claim choices", () => {
    const html = renderToStaticMarkup(<PlatformProductClaimForm
      products={[{
        sourceProductId: "source-product-2",
        sourcePlatform: "1688",
        sourceProductCode: "1688-2",
        title: "金色耳环",
        imageResourceRef: "main/02.jpg",
      }]}
      selectedPlatform="shein-us-marketplace"
    />);

    expect(html).toContain("领取新商品");
    expect(html).toContain("金色耳环");
    expect(html).toContain('name="sourceProductId" value="source-product-2"');
    expect(html).toContain("选择 0 件");
  });
});
