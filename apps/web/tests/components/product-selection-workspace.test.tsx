import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import {
  missingSelectionLinkLabels,
  ProductImage,
  ProductSelectionList,
  ProductSelectionWorkspace,
  hasTemporaryPricing,
  temporaryGrossMargin,
  temporaryPricingFromQuote,
  temporaryQuoteUsd,
} from "../../src/components/product-selection-workspace.js";

describe("product selection workspace", () => {
  test("applies the marketing discount independently from the original product discount", () => {
    const item = { parameters: { exchangeRateCnyPerUsd: 1, discountRate: 0.5, marketingDiscountRate: 0.8, shippingSubsidyCny: 21, targetShippingSubsidyThresholdCny: 150 }, calculations: { totalCostCny: 100 } } as Parameters<typeof temporaryPricingFromQuote>[1];
    const below = temporaryPricingFromQuote(175, item);
    expect(below.productRevenueCny).toBe(140);
    expect(below.shippingSubsidyCny).toBe(21);
    expect(below.grossProfitCny).toBe(61);
    expect(temporaryPricingFromQuote(187.5, item).shippingSubsidyCny).toBe(0);
    expect(temporaryPricingFromQuote(200, item).grossProfitCny).toBe(60);
    const fullPrice = temporaryPricingFromQuote(175, { ...item, parameters: { ...item.parameters, marketingDiscountRate: 1 } });
    expect(fullPrice.productRevenueCny).toBe(175);
    expect(fullPrice.shippingSubsidyCny).toBe(0);
    expect(fullPrice.grossProfitCny).toBe(75);
  });

  test("recalculates a temporary quote and gross margin without persisting the record", () => {
    const item = { parameters: {
      exchangeRateCnyPerUsd: 6.8,
      shippingSubsidyThresholdUsd: 29,
      targetShippingSubsidyThresholdCny: 150,
      shippingSubsidyCny: 21,
      discountRate: 0.8,
      marketingDiscountRate: 0.8,
    }, calculations: { totalCostCny: 120 } } as Parameters<typeof temporaryGrossMargin>[1];
    expect(temporaryGrossMargin(40, item)).toBeCloseTo((40 * 6.8 * 0.8 - 120) / (40 * 6.8 * 0.8));
    expect(temporaryQuoteUsd(0.4, item)).toBeCloseTo(200 / 0.8 / 6.8);
    const pricing = temporaryPricingFromQuote(40, item);
    expect(pricing.quoteUsd).toBe(40);
    expect(pricing.productOriginalPriceCny).toBe(272);
    expect(pricing.productRevenueCny).toBeCloseTo(217.6);
    expect(pricing.shippingSubsidyCny).toBe(0);
    expect(pricing.totalRevenueCny).toBeCloseTo(217.6);
  });

  test("only offers restoring values after temporary pricing changes", () => {
    const item = { calculations: { suggestedSalePriceUsd: 54.78, targetGrossMargin: 0.4 } } as Parameters<typeof hasTemporaryPricing>[2];
    expect(hasTemporaryPricing("54.78", "40.0", item)).toBe(false);
    expect(hasTemporaryPricing("40", "17.8", item)).toBe(true);
    expect(hasTemporaryPricing("32.90", "40.0", { calculations: { ...item.calculations, suggestedSalePriceUsd: 32.904412 } })).toBe(false);
  });

  test("renders a collected local image that uses a resource query string", () => {
    const html = renderToStaticMarkup(<ProductImage sourceProductId="source-1" image={{ sourceProductId: "source-1", resourceRef: "skc/unassigned/images/image.jpg", alt: "商品主图" }} />);
    expect(html).toContain("/api/collection/shared-products/source-1/assets?ref=skc%2Funassigned%2Fimages%2Fimage.jpg");
  });

  test("uses an empty image position to start collection again", () => {
    const html = renderToStaticMarkup(<ProductImage sourceProductId={null} selectionId="selection-1" />);
    expect(html).toContain('aria-label="重新采集商品信息"');
    expect(html).toContain("重新采集商品信息");
  });

  test("keeps an incomplete save in place and identifies the missing links", () => {
    expect(missingSelectionLinkLabels({ supplierProductUrl: "", competitorProductUrl: "  " }))
      .toEqual(["1688 供货链接"]);
    expect(missingSelectionLinkLabels({ supplierProductUrl: "https://detail.1688.com/offer/1.html", competitorProductUrl: "https://us.shein.com/example-p-1.html" }))
      .toEqual([]);
  });

  test("keeps the selected-product list out of the evaluation workspace", () => {
    const html = renderToStaticMarkup(<ProductSelectionWorkspace />);

    expect(html).toContain("选品评估");
    expect(html).toContain('href="/selections"');
    expect(html).toContain("进入已入选商品");
    expect(html).not.toContain("采集供货商品");
    expect(html).not.toContain("选品记录分页");
  });

  test("separates the evaluation workspace from the paginated selected-product list", () => {
    const html = renderToStaticMarkup(
      <>
        <ProductSelectionWorkspace />
        <ProductSelectionList
        data={{
          available: true,
          page: { limit: 10, offset: 0, total: 12 },
          items: [{
            selectionId: "selection-1",
            input: {
              category: "women_apparel",
              productCode: "1001",
              supplierProductUrl: "https://detail.1688.com/offer/1001.html",
              supplierPriceCny: 40,
              shippingCostCny: 0,
              weightKg: 0.3,
              competitorProductUrl: "",
              competitorPriceUsd: 28,
            },
            parameters: {
              exchangeRateCnyPerUsd: 6.8,
              shippingSubsidyThresholdUsd: 29,
              targetShippingSubsidyThresholdCny: 150,
              shippingSubsidyCny: 21,
              internationalFreightCnyPerKg: 110,
              packingFeeCny: 5,
              operationFeeCny: 0,
              lastMileFeeCny: 42,
              womenApparelPurchaseLimitCny: 60,
              womenShoesPurchaseLimitCny: 50,
              minimumWeightKg: 0.05,
              maximumWeightKg: 0.8,
              minimumCompetitorMargin: 0.2,
              targetGrossMargin: 0.4,
              discountRate: 0.6,
              marketingDiscountRate: 0.5,
            },
            calculations: {
              purchaseLimitCny: 60,
              competitorPriceCny: 190.4,
              competitorShippingSubsidyCny: 21,
              competitorRevenueCny: 211.4,
              internationalFreightCny: 33,
              totalCostCny: 120,
              targetRevenueCny: 200,
              targetShippingSubsidyCny: 21,
              targetProductRevenueCny: 179,
              suggestedSalePriceUsd: 43.872549,
              suggestedListPriceCny: 298.333333,
              suggestedListPriceUsd: 43.872549,
              targetGrossProfitCny: 80,
              targetGrossMargin: 0.4,
              competitorProfitCny: 91.4,
              competitorMargin: 0.432356,
            },
            recommendation: { recommended: true, failedChecks: [] },
            forwarder: { forwarderId: "forwarder-default", name: "默认货代", isPrimary: true },
            decision: "selected",
            backupSupplierProductUrls: ["https://detail.1688.com/offer/1002.html"],
            forwarderId: null,
            forwarderComparison: [
              {
                forwarderId: "forwarder-default",
                name: "默认货代",
                isPrimary: true,
                isEffective: true,
                totalCostCny: 120,
                suggestedSalePriceUsd: 43.872549,
                competitorMargin: 0.432356,
                recommended: true,
                failedChecks: [],
              },
              {
                forwarderId: "forwarder-b",
                name: "林小姐",
                isPrimary: false,
                isEffective: false,
                totalCostCny: 127.4,
                suggestedSalePriceUsd: 46.705882,
                competitorMargin: 0.384281,
                recommended: true,
                failedChecks: [],
              },
            ],
            collection: {
              batchId: null,
              batchStatus: null,
              itemStatus: null,
              sourceProductId: null,
              errorDetail: null,
            },
            createdAt: "2026-08-27T12:00:00.000Z",
            updatedAt: "2026-08-27T12:00:00.000Z",
          }],
        }}
        currentPage={1}
        pageCount={2}
        productCode="1001"
        publishingStores={[{
          storeId: "store-1",
          name: "SHEIN 美国店",
          platform: "shein-us-marketplace",
          connectionStatus: "connected",
        }]}
        />
      </>,
    );

    expect(html).toContain("选品评估");
    expect(html).toContain("系统只给建议，最终入选由你确认");
    expect(html).toContain('name="supplierProductUrl"');
    expect(html).toContain('name="productCode"');
    expect(html).toContain('name="competitorPriceUsd"');
    expect(html).toContain("生成评估");
    expect(html).toContain("已入选商品");
    expect(html).toContain('href="/selections"');
    expect(html).toContain("SHEIN 报价");
    expect(html).toContain("SHEIN 重新报价");
    expect(html).toContain("查看计算与规则明细");
    expect(html).toContain('data-placement="selection-row"');
    expect(html).toContain("成本与履约");
    expect(html).toContain('name="shippingCostCny"');
    expect(html).toContain("运费");
    expect(html).toContain("竞品表现");
    expect(html).toContain("SHEIN 定价");
    expect(html).toContain("计算规则");
    expect(html).toContain("60.0%");
    expect(html).toContain('aria-label="复制 1688 商品链接"');
    expect(html).toContain("备用链接");
    expect(html).toContain(">备用 1</a>");
    expect(html).toContain('aria-label="复制备用 1688 链接 1"');
    expect(html).toContain('aria-label="移除备用 1688 链接 1"');
    expect(html).toContain('aria-label="添加备用链接"');
    expect(html).toContain('aria-label="补充 SHEIN 竞品链接"');
    expect(html).toContain('<table aria-label="已入选商品列表"');
    expect(html).toContain("供货成本");
    expect(html).toContain("定价设置");
    expect(html).toContain("营销打折（默认 50%，即五折）");
    expect(html).toContain("营销毛利率");
    expect(html).toContain('aria-label="最终供货价美元"');
    expect(html).toContain("竞品参考");
    expect(html).toContain("修改后自动重新计算");
    expect(html).toContain("供货价");
    expect(html).toContain('aria-label="供货价（人民币）"');
    expect(html).toContain('aria-label="重量（kg）"');
    expect(html).toContain("待采集");
    expect(html).toContain("SHEIN 竞品价");
    expect(html).toContain("总成本");
    expect(html).toContain("报价");
    expect(html).toContain(">商品图片</th>");
    expect(html).toContain(">货号</th>");
    expect(html).toContain(">货代</th>");
    expect(html).toContain("默认货代");
    expect(html).toContain("跟随主货代");
    expect(html).toContain('aria-label="货代报价对比"');
    expect(html).toContain(">总成本</th>");
    expect(html).toContain(">报价</th>");
    expect(html).toContain(">毛利率</th>");
    expect(html).toContain(">SHEIN 竞品价</th>");
    expect(html).not.toContain("报价毛利率");
    expect(html).toContain("竞品毛利率");
    expect(html).toContain(">1001</p>");
    expect(html).toContain("按货号检索");
    expect(html).toContain('name="createdDate"');
    expect(html).toContain("创建日期");
    expect(html).toContain('href="/selections?page=2&amp;productCode=1001"');
    expect(html).toContain("$28.00");
    expect(html).toContain(">发布</button>");
    expect(html).toContain("选择当前页全部商品");
    expect(html).toContain("删除所选");
    expect(html).toContain('<option value="100">100 条</option>');
    expect(html).toContain('<option value="200">200 条</option>');
    expect(html).toContain('name="selectionId"');
    expect(html).toContain("已确认入选的商品记录");
    expect(html).not.toContain("自动上架");
    const editor = html.match(/<dialog[^>]*aria-label="调整商品 1001"[\s\S]*?<\/dialog>/)?.[0] ?? "";
    expect(editor).toContain("更新保存");
    expect(editor).toContain('aria-label="SHEIN 竞品链接"');
    expect(editor).toContain('aria-label="货代"');
    expect(editor).toContain("跟随主货代");
    expect(editor).not.toContain("查看 1688 供货链接");
    expect(editor).not.toContain("查看 SHEIN");
    expect(editor).not.toContain("查看计算与规则明细");
    expect(editor).not.toContain(">删除</button>");
    expect(editor).not.toContain(">发布</button>");
  });
});
