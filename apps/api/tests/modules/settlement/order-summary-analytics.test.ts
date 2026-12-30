import { describe, expect, test } from "vitest";
import { buildOrderSummaryAnalytics } from "../../../src/modules/settlement/order-summary-analytics.js";
import type { ReturnCaseWithItems } from "../../../src/modules/settlement/order-summary-report.js";
import type { SelectionPricing } from "../../../src/modules/settlement/ports.js";
import type {
  ForwarderReceiptRow,
  OfficialOrderLineRow,
} from "../../../src/modules/settlement/store.js";

function makeLine(overrides: Partial<OfficialOrderLineRow>): OfficialOrderLineRow {
  return {
    lineId: "s1|ORD-1|G1",
    sourceRow: 0,
    orderNumber: "ORD-1",
    orderStatus: "已签收",
    orderCreatedAt: "2026-12-05T18:00:00.000Z", // 2026-12-05 10:00 PST
    requiredAt: "",
    productName: "Women Sandals",
    productCode: "SHOE-001",
    spec: "黑色-CN38",
    size: "CN38",
    sheinSku: "SKU-001",
    skc: "SKC-001",
    productId: "G1",
    trackingNumber: "TRK-1",
    packageCode: "PKG-1",
    currency: "USD",
    expectedIncomeUsd: 20, // 20 * 6.6 = 132 CNY
    consumptionTaxCny: 0,
    fulfillmentServiceFeeCny: 18,
    stockMark: "",
    fulfillmentMode: "商家自发货",
    signedAt: "2026-12-12T18:00:00.000Z", // 7 days delivery
    productImageUrl: "https://img.example.com/1.jpg",
    state: "CA",
    city: "LA",
    storeId: "s1",
    storeName: "001店",
    importId: "run-1",
    importedAt: "2026-12-13T00:00:00.000Z",
    ...overrides,
  };
}

function makeReturn(overrides: Partial<ReturnCaseWithItems>): ReturnCaseWithItems {
  return {
    returnId: "s1|RET-1",
    storeId: "s1",
    storeName: "001店",
    returnNumber: "RET-1",
    orderNumber: "ORD-1",
    status: "已完成",
    reason: "尺码偏小",
    createdAt: "2026-12-15T18:00:00.000Z",
    updatedAt: "2026-12-15T18:00:00.000Z",
    completedAt: "2026-12-16T18:00:00.000Z",
    currency: "USD",
    refundAmount: 20,
    carrier: "UPS",
    trackingNumber: "RTRK-1",
    syncedAt: "2026-12-17T00:00:00.000Z",
    items: [
      {
        itemId: "RET-1|G1",
        orderLineId: "",
        productId: "G1",
        productCode: "SHOE-001",
        productName: "Women Sandals",
        sku: "SKU-001",
        spec: "黑色-CN38",
        quantity: 1,
      },
    ],
    ...overrides,
  };
}

function makeReceipt(overrides: Partial<ForwarderReceiptRow>): ForwarderReceiptRow {
  return {
    receiptId: "rcpt-1",
    importId: "imp-1",
    fileName: "12月5号.xlsx",
    receivedOn: "2026-12-06",
    receivedLabel: "12月6号",
    sourceRow: 1,
    internalOrderId: "10001",
    onlineOrderNumber: "ORD-1",
    forwarderProductCode: "FP-1",
    trackingNumber: "TRK-1",
    shopName: "001店",
    declaredPriceUsd: 20,
    forwarderCode: "honglian",
    forwarderName: "弘联",
    intlFreightCny: 30,
    lastMileCny: 0,
    operationFeeCny: 2,
    packingCny: 3,
    lastMileFreightCny: 25,
    weightKg: 0.6,
    importedAt: "2026-12-07T00:00:00.000Z",
    ...overrides,
  };
}

function makeSelection(overrides: Partial<SelectionPricing>): SelectionPricing {
  return {
    selectionId: "sel-1",
    productCode: "SHOE-001",
    sourceProductId: "src-1",
    category: "sandals",
    decision: "selected",
    supplierPriceCny: 40,
    shippingCostCny: 5,
    weightKg: 0.5,
    ...overrides,
  };
}

describe("order summary analytics engine", () => {
  test("prioritizes official fulfillmentServiceFeeCny, deduplicates package costs, and handles sunk/cancelled/missing costs", () => {
    const now = new Date("2026-12-29T12:00:00.000Z");
    const analytics = buildOrderSummaryAnalytics({
      officialLines: [
        // 有效单（同包裹两行）：履约费 18 优先于货代台账尾程 25；头程 30+2+3=35 只计一次
        makeLine({
          lineId: "s1|ORD-1|G1",
          orderNumber: "ORD-1",
          productId: "G1",
          expectedIncomeUsd: 20, // 132 CNY
          fulfillmentServiceFeeCny: 18,
          trackingNumber: "TRK-1",
        }),
        makeLine({
          lineId: "s1|ORD-1|G2",
          orderNumber: "ORD-1",
          productId: "G2",
          expectedIncomeUsd: 10, // 66 CNY
          fulfillmentServiceFeeCny: 18,
          trackingNumber: "TRK-1",
        }),
        // 已发货退货单：未匹配货代台账，使用履约费 12；沉没成本 = 45(货品) + 12(履约) = 57
        makeLine({
          lineId: "s1|ORD-RET|G1",
          orderNumber: "ORD-RET",
          productId: "G1",
          expectedIncomeUsd: 20,
          fulfillmentServiceFeeCny: 12,
          trackingNumber: "TRK-RET",
          signedAt: "2026-12-10T18:00:00.000Z",
        }),
        // 未发货取消单：无签收、无单号、无台账 -> 收入与成本均为 0
        makeLine({
          lineId: "s1|ORD-CXL|G1",
          orderNumber: "ORD-CXL",
          orderStatus: "已取消",
          expectedIncomeUsd: 30,
          fulfillmentServiceFeeCny: 15,
          trackingNumber: "",
          signedAt: "",
        }),
        // 缺选品成本的有效单：profitCny 必须为 null，计入 missingCostLineCount
        makeLine({
          lineId: "s1|ORD-MISS|G9",
          orderNumber: "ORD-MISS",
          productId: "G9",
          productCode: "NO-COST",
          expectedIncomeUsd: 25,
          fulfillmentServiceFeeCny: 0, // fallback 21 CNY
          trackingNumber: "TRK-MISS",
        }),
      ],
      returnCases: [
        makeReturn({
          returnId: "s1|RET-1",
          orderNumber: "ORD-RET",
          createdAt: "2026-12-15T18:00:00.000Z",
        }),
      ],
      selections: [makeSelection({ productCode: "SHOE-001", supplierPriceCny: 40, shippingCostCny: 5 })],
      receipts: [makeReceipt({ onlineOrderNumber: "ORD-1", trackingNumber: "TRK-1" })],
      now,
    });

    const { profit } = analytics.overview;
    // 未发货取消单 ORD-CXL (30) 不计入 totalExpectedIncomeUsd：20 + 10 + 20 + 25 = 75
    expect(analytics.overview.totalExpectedIncomeUsd).toBe(75);
    // 2 个有效匹配台账行 + 1 个退货未对账 + 1 个缺成本未对账（未发货取消不计入）
    expect(profit.ledgerMatchedLineCount).toBe(2);
    expect(profit.unreconciledFreightLineCount).toBe(2);
    expect(profit.missingCostLineCount).toBe(1);

    // 履约/尾程：ORD-1 包裹 18 + ORD-RET 12 + ORD-MISS 默认 21 = 51
    expect(profit.lastMileFreightCny).toBe(51);
    // 头程仅 ORD-1 包裹计一次：30 + 2 + 3 = 35
    expect(profit.forwarderCostCny).toBe(35);
    // 货品成本：SHOE-001 三行（ORD-1*2 + ORD-RET*1）= 135；ORD-CXL=0；NO-COST=null(0)
    expect(profit.productCostCny).toBe(135);
    // 已发货退货沉没成本：45 + 12 = 57
    expect(profit.sunkAfterSaleCostCny).toBe(57);

    // 净利仅汇总已知成本行：ORD-1 (132+66 - 90 - 35 - 18 = 55) + ORD-RET (-57) + ORD-CXL (0) = -2
    expect(profit.estimatedNetProfitCny).toBe(-2);

    const noCost = analytics.products.find((p) => p.productCode === "NO-COST")!;
    expect(noCost.estimatedNetProfitCny).toBeNull();
    expect(noCost.missingCostLineCount).toBe(1);
    expect(analytics.alerts.missingCostProducts.map((p) => p.productCode)).toEqual(["NO-COST"]);
  });

  test("generates pseudo-bestseller, expansion, overdue alerts and supports threshold overrides", () => {
    const now = new Date("2026-12-29T12:00:00.000Z");
    const lines: OfficialOrderLineRow[] = [
      // STAR-1: 3 有效单，只在 001店，无售后
      ...[1, 2, 3].map((i) =>
        makeLine({
          lineId: `s1|STAR-${i}|G1`,
          storeId: "s1",
          storeName: "001店",
          orderNumber: `STAR-${i}`,
          productCode: "STAR-1",
          spec: `白色-CN3${6 + i}`,
          size: `CN3${6 + i}`,
          expectedIncomeUsd: 30,
          orderCreatedAt: `2026-12-2${i}T18:00:00.000Z`,
          signedAt: `2026-12-2${i + 2}T18:00:00.000Z`,
          state: "TX",
        }),
      ),
      // BAD-1: 3 单中 1 售后（33.3%），偏小
      ...[1, 2, 3].map((i) =>
        makeLine({
          lineId: `s1|BAD-${i}|G2`,
          storeId: "s1",
          storeName: "001店",
          orderNumber: `BAD-${i}`,
          productId: "G2",
          productCode: "BAD-1",
          spec: "黑色-CN38",
          size: "CN38",
          expectedIncomeUsd: 20,
          orderCreatedAt: "2026-12-01T18:00:00.000Z", // 28 days ago (overdue for unsigned!)
          signedAt: i === 3 ? "" : "2026-12-08T18:00:00.000Z",
          state: "CA",
        }),
      ),
    ];

    const returns: ReturnCaseWithItems[] = [
      makeReturn({
        returnId: "s1|RET-BAD-1",
        storeId: "s1",
        orderNumber: "BAD-1",
        reason: "尺码偏小磨脚",
        createdAt: "2026-12-10T18:00:00.000Z",
        items: [
          {
            itemId: "RET-BAD-1|G2",
            orderLineId: "",
            productId: "G2",
            productCode: "BAD-1",
            productName: "Bad Shoe",
            sku: "SKU-BAD",
            spec: "黑色-CN38",
            quantity: 1,
          },
        ],
      }),
    ];

    const knownStores = [
      { storeId: "s1", storeName: "001店" },
      { storeId: "s2", storeName: "002店" },
    ];

    // 默认阈值（5行）下不触发 3 行的伪爆款与扩品
    const defaultResult = buildOrderSummaryAnalytics({
      officialLines: lines,
      returnCases: returns,
      selections: [],
      receipts: [],
      knownStores,
      now,
    });
    expect(defaultResult.alerts.pseudoBestSellers).toHaveLength(0);
    expect(defaultResult.alerts.expansionCandidates).toHaveLength(0);
    expect(defaultResult.alerts.overdueTotalCount).toBe(1);
    expect(defaultResult.fulfillment.overdueOrders[0]!.orderNumber).toBe("BAD-3");
    expect(defaultResult.availableMonths).toContain("2026-12");
    expect(defaultResult.availableStores).toEqual(knownStores);

    // 调低阈值至 3 行后同时触发伪爆款与跨店扩品建议
    const customResult = buildOrderSummaryAnalytics({
      officialLines: lines,
      returnCases: returns,
      selections: [],
      receipts: [],
      knownStores,
      thresholds: {
        pseudoBestSellerMinLines: 3,
        pseudoBestSellerAfterSaleRatePct: 20,
        expansionMinValidLines: 3,
        expansionMaxAfterSaleRatePct: 10,
        overdueUnsignedDays: 10,
      },
      now,
    });
    expect(customResult.alerts.pseudoBestSellers.map((p) => p.productCode)).toEqual(["BAD-1"]);
    expect(customResult.alerts.expansionCandidates).toHaveLength(1);
    expect(customResult.alerts.expansionCandidates[0]).toMatchObject({
      productCode: "STAR-1",
      activeStoreNames: ["001店"],
      missingStoreNames: ["002店"],
    });

    // 归因分类与跨月滞后
    expect(customResult.afterSales.byReason[0]).toMatchObject({
      reason: "尺码偏小磨脚",
      category: "size",
      categoryLabel: "尺码问题",
      lineCount: 1,
    });
    expect(customResult.afterSales.crossMonthLag).toMatchObject({
      sameMonthCount: 1,
      nextMonthCount: 0,
      twoMonthsLaterCount: 0,
      avgDaysFromOrderToAfterSale: 9,
      avgDaysFromSignToAfterSale: 2,
    });

    // 店铺集中度与日趋势升序
    expect(customResult.stores.byStore[0]!.top3ConcentrationPct).toBe(100);
    expect(customResult.stores.dailyTrend.map((d) => d.dateUs)).toEqual([
      "2026-12-01",
      "2026-12-21",
      "2026-12-22",
      "2026-12-23",
    ]);

    // 发货模式与州分布
    expect(customResult.fulfillment.byMode[0]!.fulfillmentMode).toBe("商家自发货");
    expect(customResult.fulfillment.byState.map((s) => s.state)).toEqual(["TX", "CA"]);
  });
});
