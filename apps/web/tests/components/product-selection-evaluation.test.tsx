import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { ForwarderComparisonTable, ProductSelectionEvaluationDetails } from "../../src/components/product-selection-evaluation.js";
import type { ForwarderComparisonEntry, ProductSelectionEvaluation } from "../../src/lib/product-selection-types.js";

const evaluation: ProductSelectionEvaluation = {
  input: {
    category: "women_apparel",
    productCode: "1001",
    supplierProductUrl: "https://detail.1688.com/offer/1001.html",
    supplierPriceCny: 40,
    shippingCostCny: 8,
    weightKg: 0.3,
    competitorProductUrl: "https://us.shein.com/example-p-2002.html",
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
    totalCostCny: 128,
    targetRevenueCny: 213.333333,
    targetShippingSubsidyCny: 0,
    targetProductRevenueCny: 213.333333,
    suggestedSalePriceUsd: 39.215686,
    unsubsidizedSuggestedSalePriceUsd: 39.215686,
    suggestedListPriceCny: 266.666667,
    suggestedListPriceUsd: 39.215686,
    targetGrossProfitCny: 85.333333,
    targetGrossMargin: 0.4,
    competitorProfitCny: 83.4,
    competitorMargin: 0.394513,
    ppCodeTotalCostCny: 116.6,
    ppCodeShippingSubsidyCny: 21,
    ppCodeBreakEvenPriceUsd: 28.12,
    ppCodeHalfPriceUsd: 19.61,
    ppCodeHalfPriceRevenueCny: 87.674,
    ppCodeHalfPriceProfitCny: -28.926,
    ppCodePriceUsd: 28.12,
  },
  recommendation: { recommended: false, failedChecks: ["competitor_margin"] },
  forwarder: { forwarderId: "forwarder-default", name: "默认货代", isPrimary: true },
};

describe("product selection evaluation details", () => {
  test("renders the complete evaluation the saved-products workspace shows", () => {
    const html = renderToStaticMarkup(
      <ProductSelectionEvaluationDetails evaluation={evaluation}>
        <button type="button">确认入选并采集</button>
      </ProductSelectionEvaluationDetails>,
    );

    expect(html).toContain("系统建议");
    expect(html).toContain("不建议入选");
    expect(html).toContain("SHEIN 重新报价");
    expect(html).toContain("$39.22");
    expect(html).toContain("无运补建议价");
    expect(html).toContain("按平台运补为 0 反推");
    expect(html).toContain("PP 码保本价");
    expect(html).toContain("$28.12");
    expect(html).toContain("主产品价 $39.22");
    expect(html).toContain("50% 价格 $19.61，预计亏损 ¥28.93");
    expect(html).toContain("普通物流新成本 ¥116.60");
    expect(html).toContain("普通物流 72 元/kg");
    expect(html).toContain("产品原价（人民币）");
    expect(html).toContain("总成本");
    expect(html).toContain("¥128.00");
    expect(html).toContain("判断明细");
    expect(html).toContain("未通过：竞品毛利率低于 20%");
    expect(html).toContain("查看全部计算数据");
    expect(html).toContain("运费");
    expect(html).toContain("¥8.00");
    expect(html).toContain("国际物流费");
    expect(html).toContain("操作费");
    expect(html).toContain("¥40.00 + ¥8.00 + ¥33.00 + ¥5.00 + ¥0.00 + ¥42.00 = ¥128.00");
    expect(html).toContain("确认入选并采集");
  });

  test("renders the forwarder comparison with primary and effective markers", () => {
    const entries: ForwarderComparisonEntry[] = [
      { forwarderId: "forwarder-default", name: "默认货代", isPrimary: true, isEffective: false, totalCostCny: 128, suggestedSalePriceUsd: 39.215686, competitorMargin: 0.394513, recommended: true, failedChecks: [] },
      { forwarderId: "forwarder-b", name: "林小姐", isPrimary: false, isEffective: true, totalCostCny: 141.4, suggestedSalePriceUsd: 43.321078, competitorMargin: 0.331128, recommended: false, failedChecks: ["competitor_margin"] },
    ];
    const html = renderToStaticMarkup(<ForwarderComparisonTable entries={entries} />);

    expect(html).toContain('aria-label="货代报价对比"');
    expect(html).toContain("主货代");
    expect(html).toContain("生效");
    expect(html).toContain("¥128.00");
    expect(html).toContain("$39.22");
    expect(html).toContain("竞品毛利率低于 20%");
  });
});
