import { describe, expect, test } from "vitest";
import {
  buildOrderSummaryReport,
  serializeOrderSummaryCsv,
  type ReturnCaseWithItems,
} from "../../../src/modules/settlement/order-summary-report.js";
import {
  getThreeMonthSyncWindowStartIso,
  getUsPacificTMinusOneCutoff,
  latestOrderSyncSlot,
} from "../../../src/modules/settlement/order-sync-schedule.js";
import type { OfficialOrderLineRow } from "../../../src/modules/settlement/store.js";

function makeLine(overrides: Partial<OfficialOrderLineRow>): OfficialOrderLineRow {
  return {
    lineId: "store-1|ORD-1|G1",
    sourceRow: 0,
    orderNumber: "ORD-1",
    orderStatus: "已签收",
    orderCreatedAt: "2026-12-29T18:00:00.000Z", // 2026-12-29 10:00:00 PST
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
    expectedIncomeUsd: 25.5,
    consumptionTaxCny: 0,
    fulfillmentServiceFeeCny: 0,
    stockMark: "",
    fulfillmentMode: "商家自发货",
    signedAt: "2026-12-30T20:00:00.000Z",
    productImageUrl: "https://img.example.com/shoe-1.jpg",
    state: "CA",
    city: "LA",
    storeId: "store-1",
    storeName: "001店",
    importId: "run-1",
    importedAt: "2026-12-30T00:00:00.000Z",
    ...overrides,
  };
}

function makeReturn(overrides: Partial<ReturnCaseWithItems>): ReturnCaseWithItems {
  return {
    returnId: "store-1|RET-1",
    storeId: "store-1",
    storeName: "001店",
    returnNumber: "RET-1",
    orderNumber: "ORD-1",
    status: "已完成",
    reason: "尺码偏小",
    createdAt: "2026-12-30T19:00:00.000Z", // 2026-12-30 11:00:00 PST
    updatedAt: "2026-12-30T19:00:00.000Z",
    completedAt: "2026-12-31T19:00:00.000Z",
    currency: "USD",
    refundAmount: 25.5,
    carrier: "UPS",
    trackingNumber: "RTRK-1",
    syncedAt: "2026-12-31T00:00:00.000Z",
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

describe("order summary report & Beijing 07:00 / US Pacific schedule", () => {
  test("computes daily Beijing 07:00 slot (UTC 23:00), US T-1 cutoff (China T-2), and 3-month lookback", () => {
    // 北京时间 2026-12-30 07:00:00 = UTC 2026-12-29 23:00:00 = 美西 2026-12-29 15:00:00
    const beijing7am = new Date("2026-12-29T23:00:00.000Z");
    expect(new Date(latestOrderSyncSlot(beijing7am)).toISOString()).toBe("2026-12-29T23:00:00.000Z");

    const cutoff = getUsPacificTMinusOneCutoff(beijing7am);
    // 美西时间 T-1 为 2026-12-28（对应中国时间 12-30 的 T-2）
    expect(cutoff.dateKey).toBe("2026-12-28");
    expect(cutoff.cutoffIso).toBe("2026-12-29T07:59:59.999Z");

    // 12 月对应的近 3 个月回溯起点应为 10 月 1 日美西 00:00:00 (PDT = UTC-7 -> 07:00:00Z)
    expect(getThreeMonthSyncWindowStartIso(beijing7am)).toBe("2026-10-01T07:00:00.000Z");
  });

  test("sorts by US day descending, then store ascending (001 before 002), then created time descending", () => {
    const report = buildOrderSummaryReport({
      officialLines: [
        makeLine({
          lineId: "s2|ORD-29-B",
          storeId: "s2",
          storeName: "002店",
          orderNumber: "ORD-29-B",
          orderCreatedAt: "2026-12-29T20:00:00.000Z", // 12-29 12:00 PST
        }),
        makeLine({
          lineId: "s1|ORD-29-A1",
          storeId: "s1",
          storeName: "001店",
          orderNumber: "ORD-29-A1",
          orderCreatedAt: "2026-12-29T18:00:00.000Z", // 12-29 10:00 PST
        }),
        makeLine({
          lineId: "s1|ORD-29-A2",
          storeId: "s1",
          storeName: "001店",
          orderNumber: "ORD-29-A2",
          orderCreatedAt: "2026-12-29T21:00:00.000Z", // 12-29 13:00 PST
        }),
        makeLine({
          lineId: "s1|ORD-28-A1",
          storeId: "s1",
          storeName: "001店",
          orderNumber: "ORD-28-A1",
          orderCreatedAt: "2026-12-28T22:00:00.000Z", // 12-28 14:00 PST
        }),
      ],
      returnCases: [],
      selections: [],
      filter: { month: "2026-12" },
      now: new Date("2026-12-30T10:00:00.000Z"),
    });

    expect(report.items.map((item) => `${item.orderDateUs}|${item.storeName}|${item.orderNumber}`)).toEqual([
      "2026-12-29|001店|ORD-29-A2",
      "2026-12-29|001店|ORD-29-A1",
      "2026-12-29|002店|ORD-29-B",
      "2026-12-28|001店|ORD-28-A1",
    ]);
  });

  test("matches cross-month after-sales within 3-month window (Dec return -> Oct/Nov/Dec orders) and tracks cross-month sign time", () => {
    const octOrder = makeLine({
      lineId: "s1|ORD-OCT|G1",
      storeId: "s1",
      storeName: "001店",
      orderNumber: "ORD-OCT",
      productId: "G1",
      orderCreatedAt: "2026-10-15T18:00:00.000Z", // 10 月订单
      signedAt: "2026-11-05T19:00:00.000Z", // 11 月跨月签收
      expectedIncomeUsd: 30,
    });
    const octOrderOtherItem = makeLine({
      lineId: "s1|ORD-OCT|G2",
      storeId: "s1",
      storeName: "001店",
      orderNumber: "ORD-OCT",
      productId: "G2",
      productCode: "SHOE-002",
      sheinSku: "SKU-002",
      orderCreatedAt: "2026-10-15T18:00:00.000Z",
      signedAt: "2026-11-05T19:00:00.000Z",
      expectedIncomeUsd: 40,
    });
    const decReturnForOct = makeReturn({
      returnId: "s1|RET-DEC-1",
      storeId: "s1",
      returnNumber: "RET-DEC-1",
      orderNumber: "ORD-OCT",
      createdAt: "2026-12-10T18:00:00.000Z", // 12 月隔月售后（距 10 月在 3 个月窗口内）
      reason: "不喜欢款式",
      items: [
        {
          itemId: "RET-DEC-1|G1",
          orderLineId: "",
          productId: "G1",
          productCode: "SHOE-001",
          productName: "Women Sandals",
          sku: "SKU-001",
          spec: "黑色-CN38",
          quantity: 1,
        },
      ],
    });

    const octReport = buildOrderSummaryReport({
      officialLines: [octOrder, octOrderOtherItem],
      returnCases: [decReturnForOct],
      selections: [],
      filter: { month: "2026-10" },
      now: new Date("2026-12-30T10:00:00.000Z"),
    });

    expect(octReport.items).toHaveLength(2);
    const matched = octReport.items.find((row) => row.lineId === "s1|ORD-OCT|G1")!;
    const unmatched = octReport.items.find((row) => row.lineId === "s1|ORD-OCT|G2")!;

    // 精确匹配到 G1，未误挂到 G2
    expect(matched.afterSaleNumber).toBe("RET-DEC-1");
    expect(matched.afterSaleReason).toBe("不喜欢款式");
    expect(matched.afterSales[0]).toMatchObject({
      returnNumber: "RET-DEC-1",
      status: "已完成",
      reason: "不喜欢款式",
      currency: "USD",
      refundAmount: 25.5,
      carrier: "UPS",
      trackingNumber: "RTRK-1",
    });
    expect(matched.signedAtUs).toBe("2026-11-05 11:00:00");
    expect(unmatched.afterSales).toHaveLength(0);

    // 页眉汇总：总预估收入 70，剔除 G1 售后后有效预估收入 40
    expect(octReport.summary).toEqual({
      totalExpectedIncomeUsd: 70,
      validExpectedIncomeUsd: 40,
      orderCount: 1,
      lineCount: 2,
      afterSaleLineCount: 1,
    });
  });

  test("filters by productCode, orderNumber, storeId, orderDate, and afterSaleDate and serializes 13-column CSV", () => {
    const line1 = makeLine({
      lineId: "s1|ORD-1|G1",
      storeId: "s1",
      storeName: "001店",
      orderNumber: "ORD-1",
      productCode: "BOOT-888",
      expectedIncomeUsd: 50,
    });
    const line2 = makeLine({
      lineId: "s2|ORD-2|G2",
      storeId: "s2",
      storeName: "002店",
      orderNumber: "ORD-2",
      productCode: "HEEL-999",
      expectedIncomeUsd: 60,
    });
    const ret1 = makeReturn({
      returnId: "s1|RET-888",
      storeId: "s1",
      returnNumber: "RET-888",
      orderNumber: "ORD-1",
      createdAt: "2026-12-30T19:00:00.000Z", // 2026-12-30 PST
      reason: "尺码偏小",
    });

    const filtered = buildOrderSummaryReport({
      officialLines: [line1, line2],
      returnCases: [ret1],
      selections: [],
      filter: {
        month: "2026-12",
        productCode: "888",
        afterSaleDateFrom: "2026-12-30",
        afterSaleDateTo: "2026-12-30",
      },
      now: new Date("2026-12-31T10:00:00.000Z"),
    });

    expect(filtered.items).toHaveLength(1);
    expect(filtered.items[0]!.orderNumber).toBe("ORD-1");
    expect(filtered.summary.totalExpectedIncomeUsd).toBe(50);
    expect(filtered.summary.validExpectedIncomeUsd).toBe(0);

    const csv = serializeOrderSummaryCsv(filtered.items);
    const firstLine = csv.replace(/^\uFEFF/, "").split("\r\n")[0];
    expect(firstLine).toBe(
      "商品图片,店铺,订单号,订单状态,货号,规格,订单创建时间(美西),发货模式,订单签收时间(美西),预计商品收入(USD),售后单号,售后时间(美西),售后原因",
    );
    expect(csv).toContain("BOOT-888");
    expect(csv).toContain("RET-888");
  });
});
