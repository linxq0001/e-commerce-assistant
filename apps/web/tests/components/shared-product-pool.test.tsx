import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { SharedProductPool } from "../../src/components/shared-product-pool.js";

describe("shared product pool", () => {
  test("shows collected products as selectable rows with direct and bulk platform-pool claims", () => {
    const html = renderToStaticMarkup(
      <SharedProductPool
        available
        products={[{
          sourceProductId: "product-1",
          archived: false,
          source: { platform: "1688", productId: "1688-1" },
          title: { language: "zh-CN", text: "合金项链" },
          standardCategoryId: "adult-fashion-jewelry.necklace",
          purchasePrice: { money: { amount: "12.00", currency: "CNY" } },
          skuCount: 3,
          imageCount: 4,
          videoCount: 1,
          media: null,
          resources: [],
          qualityIssues: [{ code: "original_media_low_resolution", message: "Low resolution" }],
        }]}
        filters={{ platform: "1688" }}
      />,
    );

    expect(html).toContain("独立共享商品池");
    expect(html).toContain("合金项链");
    expect(html).toContain("<table");
    expect(html).toContain('name="sourceProductId"');
    expect(html).toContain("全选本页");
    expect(html).toContain(">认领</button>");
    expect(html).not.toContain("认领到 SHEIN");
    expect(html).not.toContain(">归档</button>");
    expect(html).toContain('action="/api/publishing/shared-product-claims"');
    expect(html).toContain('href="/collection?platform=1688"');
    expect(html).not.toContain("rounded-[1.4rem]");
  });
});
