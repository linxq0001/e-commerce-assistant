import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { ProductSelectionEvaluationDetails } from "../../src/components/product-selection-evaluation.js";
import type { ProductSelectionEvaluation } from "../../src/lib/product-selection-types.js";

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
    exchangeRateCnyPerUsd: 6.8,
    shippingSubsidyThresholdUsd: 29,
    targetShippingSubsidyThresholdCny: 150,
    shippingSubsidyCny: 21,
    internationalFreightCnyPerKg: 110,
    packingFeeCny: 5,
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
    totalCostCny: 128,
    targetRevenueCny: 213.333333,
    targetShippingSubsidyCny: 0,
    targetProductRevenueCny: 213.333333,
    suggestedSalePriceUsd: 52.287582,
    suggestedListPriceCny: 355.555556,
    suggestedListPriceUsd: 52.287582,
    targetGrossProfitCny: 85.333333,
    targetGrossMargin: 0.4,
    competitorProfitCny: 83.4,
    competitorMargin: 0.394513,
  },
  recommendation: { recommended: false, failedChecks: ["competitor_margin"] },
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
    expect(html).toContain("$52.29");
    expect(html).toContain("产品原价（人民币）");
    expect(html).toContain("总成本");
    expect(html).toContain("¥128.00");
    expect(html).toContain("判断明细");
    expect(html).toContain("未通过：竞品毛利率低于 20%");
    expect(html).toContain("查看全部计算数据");
    expect(html).toContain("运费");
    expect(html).toContain("¥8.00");
    expect(html).toContain("国际物流费");
    expect(html).toContain("确认入选并采集");
  });
});
