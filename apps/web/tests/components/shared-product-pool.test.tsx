import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
import { SharedProductPool } from "../../src/components/shared-product-pool.js";

describe("shared product pool", () => {
  test("shows collected products as selectable rows with direct and bulk platform-pool claims", () => {
    const html = renderToStaticMarkup(
      <SharedProductPool
        available
        products={[{
          sourceProductId: "product-1",
          archived: false,
          source: { platform: "1688", productId: "1688-1", canonicalUrl: "https://detail.1688.com/offer/1688-1.html" },
          title: { language: "zh-CN", text: "合金项链" },
          standardCategoryId: "adult-fashion-jewelry.necklace",
          purchasePrice: { money: { amount: "12.00", currency: "CNY" } },
          skuCount: 3,
          imageCount: 4,
          videoCount: 1,
          media: null,
          resources: [],
          qualityIssues: [{ code: "original_media_low_resolution", message: "Low resolution" }],
          collectedAt: "2026-08-29T00:00:00.000Z",
        }]}
        filters={{ platform: "1688" }}
      />,
    );

    expect(html).toContain("独立共享商品池");
    expect(html).toContain("合金项链");
    expect(html).toContain("<table");
    expect(html).toContain('name="sourceProductId"');
    expect(html).toContain("全选本页");
    expect(html).toContain('<a href="https://detail.1688.com/offer/1688-1.html" target="_blank" rel="noreferrer" title="在来源平台查看商品"');
    expect(html).toContain(">认领</button>");
    expect(html).not.toContain("认领到 SHEIN");
    expect(html).not.toContain(">归档</button>");
    expect(html).toContain('action="/api/collection/shared-products/delete"');
    expect(html).toContain(">删除</button>");
    expect(html).toContain(">批量删除</button>");
    expect(html).not.toContain('name="qualityIssue"');
    expect(html).not.toContain('name="archived"');
    expect(html).toContain('<select name="standardCategoryId" aria-label="类目筛选"');
    expect(html).toContain('<option value="women-apparel">女装</option><option value="women-shoes">女鞋</option>');
    expect(html).not.toContain('value="adult-fashion-jewelry.necklace"');
    expect(html).toContain('name="selectionStatus"');
    expect(html).toContain("未入选商品");
    expect(html).toContain('action="/api/publishing/shared-product-claims"');
    expect(html).toContain('name="returnSearch" value="platform=1688"');
    expect(html).not.toContain("返回采集工作台");
    expect(html).not.toContain("rounded-[1.4rem]");
    expect(html).toContain(">选品评估</button>");
    expect(html).not.toContain(">已入选商品</a>");
  });

  test("offers the evaluation dialog for supplier products that are not selected yet, and links selected ones", () => {
    const product = {
      sourceProductId: "product-9",
      archived: false,
      source: { platform: "1688", productId: "1688-9" },
      title: { language: "zh-CN", text: "针织开衫" },
      purchasePrice: { money: { amount: "38.00", currency: "CNY" } },
      skuCount: 2,
      imageCount: 3,
      videoCount: 0,
      media: null,
      resources: [],
      qualityIssues: [],
      collectedAt: "2026-09-13T00:00:00.000Z",
    };

    const unselected = renderToStaticMarkup(<SharedProductPool available products={[product]} />);
    expect(unselected).toContain(">选品评估</button>");
    expect(unselected).not.toContain(">已入选商品</a>");

    const selected = renderToStaticMarkup(<SharedProductPool available products={[product]} selectedSupplierProductIds={["1688-9"]} />);
    expect(selected).not.toContain(">选品评估</button>");
    expect(selected).toContain('href="/selections"');
    expect(selected).toContain(">已入选商品</a>");
  });

  test("shows the concrete source category when a product has no standard category", () => {
    const html = renderToStaticMarkup(
      <SharedProductPool
        available
        products={[{
          sourceProductId: "product-2",
          archived: false,
          source: {
            platform: "1688",
            productId: "1688-2",
            sourceCategory: { name: "童凉鞋", path: ["童鞋", "童凉鞋"] },
          },
          title: { language: "zh-CN", text: "儿童凉鞋" },
          purchasePrice: { money: { amount: "25.00", currency: "CNY" } },
          skuCount: 1,
          imageCount: 5,
          videoCount: 0,
          media: null,
          resources: [],
          qualityIssues: [],
          collectedAt: "2026-09-13T00:00:00.000Z",
        }]}
        filters={{}}
      />,
    );

    expect(html).toContain("童鞋 / 童凉鞋");
    expect(html).toContain("来源类目");
    expect(html).not.toContain('title="在来源平台查看商品"');
    expect(html).not.toContain("未标准化类目");
  });

  test("shows the official source category instead of the standard category id", () => {
    const html = renderToStaticMarkup(
      <SharedProductPool
        available
        products={[{
          sourceProductId: "product-4",
          archived: false,
          source: {
            platform: "1688",
            productId: "1688-4",
            sourceCategory: { name: "女式皮靴", path: ["女式皮靴"] },
          },
          title: { language: "zh-CN", text: "马丁靴" },
          standardCategoryId: "women-shoes.boots",
          purchasePrice: { money: { amount: "62.00", currency: "CNY" } },
          skuCount: 2,
          imageCount: 6,
          videoCount: 0,
          media: null,
          resources: [],
          qualityIssues: [],
          collectedAt: "2026-09-13T00:00:00.000Z",
        }]}
        filters={{}}
      />,
    );

    expect(html).toContain("<p>女式皮靴</p>");
    expect(html).not.toContain("women-shoes.boots");
  });

  test("shows the saved product-category attribute for an older product without source-category metadata", () => {
    const html = renderToStaticMarkup(
      <SharedProductPool
        available
        products={[{
          sourceProductId: "product-3",
          archived: false,
          source: { platform: "1688", productId: "1688-3" },
          title: { language: "zh-CN", text: "厚底凉鞋" },
          attributes: [{ name: "产品类别", value: "罗马凉鞋" }],
          purchasePrice: { money: { amount: "25.00", currency: "CNY" } },
          skuCount: 8,
          imageCount: 5,
          videoCount: 0,
          media: null,
          resources: [],
          qualityIssues: [],
          collectedAt: "2026-09-13T00:00:00.000Z",
        }]}
        filters={{}}
      />,
    );

    expect(html).toContain("罗马凉鞋");
    expect(html).not.toContain("来源类目");
    expect(html).not.toContain("类目待补充");
  });
});
