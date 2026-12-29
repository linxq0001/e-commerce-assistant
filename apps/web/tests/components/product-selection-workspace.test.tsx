import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/selection",
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
}));
import {
  calculateTemporaryPpCodePricing,
  minimumFloorPricing,
  missingSelectionLinkLabels,
  ProductImage,
  ProductSelectionList,
  ProductSelectionWorkspace,
  hasTemporaryPricing,
  productSettingsForForwarder,
  temporaryGrossMargin,
  temporaryPricingFromQuote,
  temporaryQuoteUsd,
} from "../../src/components/product-selection-workspace.js";
import { ProductSelectionPricingDrawer } from "../../src/components/product-selection-pricing-drawer.js";

describe("product selection workspace", () => {
  test("loads the saved product settings for the selected forwarder", () => {
    const item = {
      forwarder: { forwarderId: "forwarder-a" },
      forwarderSettings: [
        { forwarderId: "forwarder-a", supplierPriceCny: 36, shippingCostCny: 0, weightKg: 0.444, quoteUsd: 26.65, marketingDiscountRate: 0.7 },
        { forwarderId: "forwarder-b", supplierPriceCny: 40, shippingCostCny: 3, weightKg: 0.5, quoteUsd: 30, marketingDiscountRate: 0.6 },
      ],
    } as unknown as Parameters<typeof productSettingsForForwarder>[0];
    const directory = { primaryForwarderId: "forwarder-a", items: [] };

    expect(productSettingsForForwarder(item, directory, "")).toMatchObject({
      forwarderId: "forwarder-a",
      supplierPriceCny: 36,
      quoteUsd: 26.65,
    });
    expect(productSettingsForForwarder(item, directory, "forwarder-b")).toMatchObject({
      forwarderId: "forwarder-b",
      supplierPriceCny: 40,
      quoteUsd: 30,
    });
  });

  test("applies the marketing discount independently without shipping subsidy", () => {
    const item = { parameters: { exchangeRateCnyPerUsd: 1, discountRate: 0.5, marketingDiscountRate: 0.8, shippingSubsidyCny: 21, targetShippingSubsidyThresholdCny: 150 }, calculations: { totalCostCny: 100 } } as Parameters<typeof temporaryPricingFromQuote>[1];
    const below = temporaryPricingFromQuote(175, item);
    expect(below.productRevenueCny).toBe(140);
    expect(below.shippingSubsidyCny).toBe(0);
    expect(below.grossProfitCny).toBe(40);
    expect(below.profitRate).toBeCloseTo(0.4);
    expect(temporaryPricingFromQuote(187.5, item).shippingSubsidyCny).toBe(0);
    expect(temporaryPricingFromQuote(200, item).grossProfitCny).toBe(60);
    const fullPrice = temporaryPricingFromQuote(175, { ...item, parameters: { ...item.parameters, marketingDiscountRate: 1 } });
    expect(fullPrice.productRevenueCny).toBe(175);
    expect(fullPrice.shippingSubsidyCny).toBe(0);
    expect(fullPrice.grossProfitCny).toBe(75);
  });

  test("computes 10% cost-plus floor pricing and detects quotes below the floor", () => {
    const item = {
      parameters: {
        exchangeRateCnyPerUsd: 6.6,
        marketingDiscountRate: 0.65,
        shippingSubsidyCny: 21,
        targetShippingSubsidyThresholdCny: 150,
      },
      calculations: { totalCostCny: 120 },
    } as Parameters<typeof minimumFloorPricing>[1];

    expect(minimumFloorPricing(27.97, item)).toEqual({
      minSupplyPriceCny: 132,
      minQuoteUsd: 30.77,
      isBelowCost: true,
      isBelowFloor: true,
    });
    expect(minimumFloorPricing(30.76, item)).toEqual({
      minSupplyPriceCny: 132,
      minQuoteUsd: 30.77,
      isBelowCost: false,
      isBelowFloor: true,
    });
    expect(minimumFloorPricing(30.77, item)).toEqual({
      minSupplyPriceCny: 132,
      minQuoteUsd: 30.77,
      isBelowCost: false,
      isBelowFloor: false,
    });
  });

  test("calculates PP code break-even prices with and without shipping subsidy", () => {
    const item = {
      parameters: {
        exchangeRateCnyPerUsd: 6.6,
        marketingDiscountRate: 0.5,
        shippingSubsidyCny: 21,
        targetShippingSubsidyThresholdCny: 150,
      },
      calculations: { ppCodeTotalCostCny: 108.6 },
    } as Parameters<typeof calculateTemporaryPpCodePricing>[1];

    expect(calculateTemporaryPpCodePricing(64.71, item)).toMatchObject({
      breakEvenPriceUsd: 26.55,
      breakEvenProductRevenueCny: 87.615,
      unsubsidizedBreakEvenPriceUsd: 32.91,
    });
    expect(calculateTemporaryPpCodePricing(64.71, item).unsubsidizedBreakEvenProductRevenueCny)
      .toBeCloseTo(108.603);
  });

  test("recalculates a temporary quote and gross margin without persisting the record", () => {
    const item = { parameters: {
      exchangeRateCnyPerUsd: 6.6,
      shippingSubsidyThresholdUsd: 29,
      targetShippingSubsidyThresholdCny: 150,
      shippingSubsidyCny: 21,
      discountRate: 0.8,
      marketingDiscountRate: 0.8,
    }, calculations: { totalCostCny: 120 } } as Parameters<typeof temporaryGrossMargin>[1];
    expect(temporaryGrossMargin(40, item)).toBeCloseTo((40 * 6.6 * 0.8 - 120) / 120);
    expect(temporaryQuoteUsd(0.4, item)).toBe(31.82);
    const pricing = temporaryPricingFromQuote(40, item);
    expect(pricing.quoteUsd).toBe(40);
    expect(pricing.productOriginalPriceCny).toBe(264);
    expect(pricing.productRevenueCny).toBeCloseTo(211.2);
    expect(pricing.shippingSubsidyCny).toBe(0);
    expect(pricing.totalRevenueCny).toBeCloseTo(211.2);
  });

  test("derives the SHEIN quote from the cost-plus profit rate and discount without subsidy", () => {
    const item = {
      parameters: {
        exchangeRateCnyPerUsd: 6.6,
        marketingDiscountRate: 0.7,
        shippingSubsidyCny: 21,
        targetShippingSubsidyThresholdCny: 150,
      },
      calculations: { totalCostCny: 151.4 },
    } as Parameters<typeof temporaryQuoteUsd>[1];

    expect(temporaryQuoteUsd(0.1, item).toFixed(2)).toBe("36.05");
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
    expect(html).toContain("待采集");
  });

  test("renders a clickable placeholder when a collected product has no image", () => {
    const html = renderToStaticMarkup(<ProductImage sourceProductId="source-1" selectionId="selection-1" />);
    expect(html).toContain('aria-label="重新采集商品信息"');
    expect(html).toContain("暂无图片");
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
              exchangeRateCnyPerUsd: 6.6,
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
              discountRate: 0.8,
              effectiveDiscountRate: 1,
              marketingDiscountRate: 0.5,
              ppCodeInternationalFreightCnyPerKg: 72,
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
              suggestedSalePriceUsd: 32.904412,
              unsubsidizedSuggestedSalePriceUsd: 36.764706,
              suggestedListPriceCny: 223.75,
              suggestedListPriceUsd: 32.904412,
              targetGrossProfitCny: 80,
              targetGrossMargin: 0.4,
              competitorProfitCny: 91.4,
              competitorMargin: 0.432356,
              ppCodeTotalCostCny: 108.6,
              ppCodeShippingSubsidyCny: 21,
              ppCodeBreakEvenPriceUsd: 25.77,
              ppCodeHalfPriceUsd: 32.36,
              ppCodeHalfPriceRevenueCny: 131.024,
              ppCodeHalfPriceProfitCny: 22.424,
              ppCodePriceUsd: 32.36,
            },
            recommendation: { recommended: true, failedChecks: [] },
            forwarder: { forwarderId: "forwarder-default", name: "默认货代", isPrimary: true },
            decision: "selected",
            backupSupplierProductUrls: ["https://detail.1688.com/offer/1002.html"],
            forwarderId: null,
            pricingPlans: [
              { planId: "standard", forwarderId: "forwarder-default", name: "日常", quoteUsd: 64.71, discountRate: 0.5, isCurrent: true },
              { planId: "campaign", forwarderId: "forwarder-default", name: "活动", quoteUsd: 50, discountRate: 0.65, isCurrent: false },
              { planId: "other", forwarderId: "forwarder-b", name: "另一货代方案", quoteUsd: 55, discountRate: 0.6, isCurrent: true },
            ],
            marketingPricing: {
              quoteUsd: 64.71,
              discountRate: 0.5,
              productOriginalPriceCny: 440.03,
              productRevenueCny: 220.01,
              shippingSubsidyCny: 0,
              totalRevenueCny: 220.01,
              grossProfitCny: 100.01,
              grossMargin: 0.454568,
            },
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
        forwarders={{
          primaryForwarderId: "forwarder-default",
          items: [{
            forwarderId: "forwarder-b", name: "林小姐", enabled: true, isPrimary: false,
            internationalFreightCnyPerKg: 118, packingFeeCny: 5, operationFeeCny: 2, lastMileFeeCny: 45,
          }, {
            forwarderId: "forwarder-unused", name: "尚未保存的货代", enabled: true, isPrimary: false,
            internationalFreightCnyPerKg: 118, packingFeeCny: 5, operationFeeCny: 2, lastMileFeeCny: 45,
          }],
        }}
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
    expect(html).toContain("系统建议定价");
    expect(html).toContain("查看计算与规则明细");
    expect(html).toContain('data-placement="selection-row"');
    expect(html).toContain("成本与履约");
    expect(html).toContain('name="shippingCostCny"');
    expect(html).toContain("运费");
    expect(html).toContain("竞品表现");
    expect(html).toContain("系统建议定价");
    expect(html).toContain("计算规则");
    expect(html).toContain("80.0%");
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
    expect(html).toContain("利润率（成本加成）");
    expect(html).not.toContain("营销毛利率");
    expect(html).toContain('aria-label="最终供货价美元"');
    expect(html).toContain("竞品参考");
    expect(html).toContain("修改后自动重新计算");
    expect(html).toContain("供货价");
    expect(html).toContain('aria-label="供货价（人民币）"');
    expect(html).toContain('aria-label="重量（kg）"');
    expect(html).toContain("待采集");
    expect(html).toContain("SHEIN 竞品价");
    expect(html).toContain("总成本");
    expect(html).toContain("系统建议价");
    expect(html).toContain("无运补建议价");
    expect(html).toContain("无运补 $36.76");
    expect(html).toContain("折扣跟随主产品");
    expect(html).toContain("目标毛利率");
    expect(html).toContain(">商品图片</th>");
    expect(html).toContain(">货号</th>");
    expect(html).toContain(">货代</th>");
    expect(html).toContain("默认货代");
    expect(html).toContain("跟随主货代");
    expect(html).toContain('aria-label="货代报价对比"');
    expect(html).toContain(">总成本</th>");
    expect(html).toContain(">系统建议价</th>");
    expect(html).not.toContain(">主产品价 / PP 码价</th>");
    expect(html).toContain(">目标毛利率</th>");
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
    expect(html).toContain('<option value="100">100 条 / 页</option>');
    expect(html).toContain('<option value="200">200 条 / 页</option>');
    expect(html).toContain('name="selectionId"');
    expect(html).toContain("已确认入选的商品记录");
    expect(html).not.toContain("自动上架");
    const editor = html.match(/<dialog[^>]*aria-label="调整商品 1001"[\s\S]*?<\/dialog>/)?.[0] ?? "";
    expect(editor).toContain("保存商品调整");
    const pricingDrawer = html.match(/<dialog[^>]*aria-label="定价方案 1001"[\s\S]*?<\/dialog>/)?.[0] ?? "";
    expect(html).toContain('aria-haspopup="dialog"');
    expect(editor).not.toContain("营销打折");
    expect(editor).not.toContain("保存方案");
    expect(pricingDrawer).not.toContain("保存商品调整");
    expect(pricingDrawer).not.toContain('aria-label="供货价（人民币）"');
    expect(pricingDrawer).not.toContain('aria-label="SHEIN 竞品链接"');
    expect(pricingDrawer).toContain('aria-label="方案所属货代"');
    expect(pricingDrawer).toContain("默认货代（商品使用中）");
    expect(pricingDrawer).toContain(">林小姐</option>");
    expect(pricingDrawer).not.toContain("尚未保存的货代");
    expect(pricingDrawer).toContain("保存方案");
    expect(pricingDrawer).toContain("新增方案");
    expect(pricingDrawer).toContain("日常（当前）");
    expect(pricingDrawer).toContain(">活动</option>");
    expect(pricingDrawer).not.toContain("另一货代方案");
    expect(html).toContain("当前报价 $64.71 · 50.0%");
    expect(editor).toContain('aria-label="SHEIN 竞品链接"');
    expect(editor).toContain('aria-label="货代"');
    expect(editor).toContain("跟随主货代");
    expect(pricingDrawer).toContain("营销打折");
    expect(pricingDrawer).toContain("PP 码价格");
    expect(pricingDrawer).toContain("$32.91");
    expect(pricingDrawer).toContain("占主产品价 50.9%");
    expect(pricingDrawer).toContain("普通物流新成本 ¥108.60");
    expect(pricingDrawer).toContain("折后 ¥108.60");
    expect(pricingDrawer).toContain("与成本持平，折扣跟随主产品，无需另外设置");
    expect(pricingDrawer).not.toContain("PP 码价格对比");
    expect(pricingDrawer).not.toContain("原来的 PP 码价格");
    expect(pricingDrawer).not.toContain("有运补 PP 码价格");
    expect(pricingDrawer).not.toContain("无运补 PP 码价格");
    expect(pricingDrawer).not.toContain("无运补报价");
    expect(pricingDrawer).not.toContain("保持当前预计收入不下降");
    expect(pricingDrawer).not.toContain('<dt class="text-[#835c71]">运补</dt>');
    expect(pricingDrawer).not.toContain("低于 10% 利润目标");
    expect(pricingDrawer).not.toContain("低于总成本，当前方案亏本");
    const productRow = html.match(/<tr class="align-middle[\s\S]*?<\/tr>/)?.[0] ?? "";
    const productSummary = productRow.split("<dialog")[0] ?? "";
    expect(productSummary).toContain("$32.90");
    expect(productSummary).not.toContain("PP 码");
    expect(productSummary).not.toContain("普通物流新成本");
    expect(productSummary).toContain("40.0%");
    expect(productSummary).not.toContain("45.5%");
    const systemPricingDetails = html.match(/系统建议定价[\s\S]*?计算规则/)?.[0] ?? "";
    expect(systemPricingDetails).toContain("按入选时锁定的系统参数计算，不受人工营销定价影响");
    expect(systemPricingDetails).toContain("$32.90");
    expect(systemPricingDetails).toContain("40.0%");
    expect(systemPricingDetails).not.toContain("$64.71");
    expect(systemPricingDetails).not.toContain("45.5%");
    const calculationRules = html.match(/计算规则<\/h3>[\s\S]*?货代报价对比/)?.[0] ?? "";
    expect(calculationRules).toContain("原始产品折扣");
    expect(calculationRules).toContain("80.0%");
    expect(calculationRules).toContain("有效折扣");
    expect(calculationRules).toContain("100.0%");
    expect(calculationRules).not.toContain("营销折扣");
    expect(editor).not.toContain("查看 1688 供货链接");
    expect(editor).not.toContain("查看 SHEIN");
    expect(editor).not.toContain("查看计算与规则明细");
    expect(editor).not.toContain(">删除</button>");
    expect(editor).not.toContain(">发布</button>");
  });

  test("shows a soft 10% floor warning and apply button in pricing drawer without blocking save", () => {
    const item = {
      selectionId: "sel-low",
      category: "women_apparel",
      input: {
        category: "women_apparel",
        productCode: "LOW-1",
        supplierProductUrl: "https://detail.1688.com/offer/1001.html",
        supplierPriceCny: 40,
        shippingCostCny: 0,
        weightKg: 0.3,
        competitorProductUrl: "",
        competitorPriceUsd: 28,
      },
      parameters: {
        exchangeRateCnyPerUsd: 6.6,
        shippingSubsidyThresholdUsd: 29,
        targetShippingSubsidyThresholdCny: 150,
        shippingSubsidyCny: 21,
        womenApparelPurchaseLimitCny: 60,
        womenShoesPurchaseLimitCny: 50,
        minimumWeightKg: 0.05,
        maximumWeightKg: 0.8,
        minimumCompetitorMargin: 0.2,
        targetGrossMargin: 0.4,
        discountRate: 0.8,
        effectiveDiscountRate: 1,
        marketingDiscountRate: 0.5,
        ppCodeInternationalFreightCnyPerKg: 72,
        internationalFreightCnyPerKg: 110,
        packingFeeCny: 5,
        operationFeeCny: 0,
        lastMileFeeCny: 42,
      },
      calculations: {
        purchaseLimitCny: 60,
        competitorPriceCny: 184.8,
        competitorShippingSubsidyCny: 21,
        competitorRevenueCny: 205.8,
        internationalFreightCny: 33,
        totalCostCny: 120,
        targetRevenueCny: 200,
        targetShippingSubsidyCny: 21,
        targetProductRevenueCny: 179,
        suggestedSalePriceUsd: 33.9,
        unsubsidizedSuggestedSalePriceUsd: 37.88,
        suggestedListPriceCny: 223.75,
        suggestedListPriceUsd: 33.9,
        targetGrossProfitCny: 80,
        targetGrossMargin: 0.4,
        competitorProfitCny: 85.8,
        competitorMargin: 0.4169,
        ppCodeTotalCostCny: 108.6,
        ppCodeShippingSubsidyCny: 21,
        ppCodeBreakEvenPriceUsd: 26.55,
        ppCodeHalfPriceUsd: 17.5,
        ppCodeHalfPriceRevenueCny: 57.75,
        ppCodeHalfPriceProfitCny: -50.85,
        ppCodePriceUsd: 26.55,
      },
      recommendation: { recommended: true, failedChecks: [] },
      forwarder: { forwarderId: "forwarder-default", name: "默认货代", isPrimary: true },
      decision: "selected",
      forwarderId: null,
      pricingPlans: [
        { planId: "low-plan", forwarderId: "forwarder-default", name: "默认方案", quoteUsd: 35, discountRate: 0.5, isCurrent: true },
      ],
      marketingPricing: {
        quoteUsd: 35,
        discountRate: 0.5,
        productOriginalPriceCny: 231,
        productRevenueCny: 115.5,
        shippingSubsidyCny: 0,
        totalRevenueCny: 115.5,
        grossProfitCny: -4.5,
        grossMargin: -0.0375,
      },
      collection: {
        batchId: null,
        batchStatus: null,
        itemStatus: null,
        sourceProductId: null,
        errorDetail: null,
      },
      createdAt: "2026-08-27T12:00:00.000Z",
      updatedAt: "2026-08-27T12:00:00.000Z",
    } as unknown as Parameters<typeof ProductSelectionPricingDrawer>[0]["item"];

    const html = renderToStaticMarkup(
      <ProductSelectionPricingDrawer item={item} forwarders={null} onUpdate={() => {}} />,
    );
    expect(html).toContain("低于总成本，当前方案亏本");
    expect(html).toContain("总成本为 ¥120.00");
    expect(html).toContain("¥132.00");
    expect(html).toContain("$40.00");
    expect(html).toContain("应用 10% 保底报价");
    expect(html).toContain("利润率（成本加成）");
    expect(html).not.toContain("无运补报价");
    expect(html).not.toContain('<dt class="text-[#835c71]">运补</dt>');

    const betweenCostAndTenPercent = {
      ...item,
      pricingPlans: [
        { planId: "low-plan", forwarderId: "forwarder-default", name: "默认方案", quoteUsd: 38, discountRate: 0.5, isCurrent: true },
      ],
    } as unknown as Parameters<typeof ProductSelectionPricingDrawer>[0]["item"];
    const betweenHtml = renderToStaticMarkup(
      <ProductSelectionPricingDrawer item={betweenCostAndTenPercent} forwarders={null} onUpdate={() => {}} />,
    );
    expect(betweenHtml).toContain("低于 10% 利润目标");
    expect(betweenHtml).not.toContain("亏本");
    expect(betweenHtml).toContain("¥132.00");
    expect(betweenHtml).toContain("$40.00");
    expect(betweenHtml).toContain("应用 10% 保底报价");
  });

  test("collapses backup supplier links beyond two by default", () => {
    const html = renderToStaticMarkup(
      <ProductSelectionList
        data={{
          available: true,
          page: { limit: 20, offset: 0, total: 1 },
          items: [{
            selectionId: "sel-many-backups",
            input: {
              category: "women_shoes",
              productCode: "1002",
              supplierProductUrl: "https://detail.1688.com/offer/100000000000.html",
              supplierPriceCny: 32,
              shippingCostCny: 0,
              weightKg: 0.45,
              competitorProductUrl: "",
              competitorPriceUsd: 25.29,
            },
            backupSupplierProductUrls: [
              "https://detail.1688.com/offer/100000000001.html",
              "https://detail.1688.com/offer/100000000002.html",
              "https://detail.1688.com/offer/100000000003.html",
              "https://detail.1688.com/offer/100000000004.html",
            ],
            parameters: {
              exchangeRateCnyPerUsd: 6.6,
              shippingSubsidyThresholdUsd: 29,
              targetShippingSubsidyThresholdCny: 150,
              shippingSubsidyCny: 21,
              internationalFreightCnyPerKg: 118,
              packingFeeCny: 5,
              operationFeeCny: 2,
              lastMileFeeCny: 45,
              womenApparelPurchaseLimitCny: 60,
              womenShoesPurchaseLimitCny: 50,
              minimumWeightKg: 0.05,
              maximumWeightKg: 0.8,
              minimumCompetitorMargin: 0.2,
              targetGrossMargin: 0.4,
              discountRate: 0.8,
              effectiveDiscountRate: 1,
              marketingDiscountRate: 0.5,
              ppCodeInternationalFreightCnyPerKg: 72,
            },
            calculations: {
              purchaseLimitCny: 50,
              competitorPriceCny: 166.91,
              competitorShippingSubsidyCny: 0,
              competitorRevenueCny: 166.91,
              internationalFreightCny: 53.1,
              totalCostCny: 122,
              targetRevenueCny: 203.33,
              targetShippingSubsidyCny: 0,
              targetProductRevenueCny: 203.33,
              suggestedSalePriceUsd: 38.51,
              unsubsidizedSuggestedSalePriceUsd: 38.51,
              suggestedListPriceCny: 254.17,
              suggestedListPriceUsd: 38.51,
              targetGrossProfitCny: 81.33,
              targetGrossMargin: 0.4,
              competitorProfitCny: 44.91,
              competitorMargin: 0.351,
              ppCodeTotalCostCny: 122,
              ppCodeShippingSubsidyCny: 0,
              ppCodeBreakEvenPriceUsd: 18.48,
              ppCodeHalfPriceUsd: 19.26,
              ppCodeHalfPriceRevenueCny: 127.12,
              ppCodeHalfPriceProfitCny: 5.12,
              ppCodePriceUsd: 19.26,
            },
            recommendation: { recommended: true, failedChecks: [] },
            forwarder: { forwarderId: "forwarder-default", name: "默认货代", isPrimary: true },
            decision: "selected",
            forwarderId: null,
            pricingPlans: [],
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
        pageCount={1}
        productCode=""
        forwarders={null}
        publishingStores={[]}
      />,
    );

    expect(html).toContain(">备用 1</a>");
    expect(html).toContain(">备用 2</a>");
    expect(html).not.toContain(">备用 3</a>");
    expect(html).not.toContain(">备用 4</a>");
    expect(html).toContain("展开其余 2 个");
  });
});
