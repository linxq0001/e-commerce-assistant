import type { OrderProfitReport } from "../../../src/lib/order-profit-types.js";

export function report(overrides: {
  supplierPriceCny?: number | null;
  profitCny?: number | null;
  missingPriceLineCount?: number;
  empty?: boolean;
} = {}): OrderProfitReport {
  if (overrides.empty) {
    return {
      parameters: { exchangeRateCnyPerUsd: 6.6, lastMileFreightCny: 21 },
      summary: {
        officialOrderCount: 0, officialLineCount: 0, receivedOrderCount: 0, receivedLineCount: 0,
        packageCount: 0, unreceivedOrderCount: 0, invalidOrderCount: 0, incomeCny: 0,
        lastMileFreightCny: 0, forwarderCostCny: 0, productCostCny: 0, profitCny: 0, missingPriceLineCount: 0,
      },
      orders: [], invalid: [], byReceivedDay: [], byProductCode: [], imports: [],
    };
  }
  const supplierPriceCny = overrides.supplierPriceCny === undefined ? 46.9 : overrides.supplierPriceCny;
  const receivedProfitCny = overrides.profitCny === undefined ? 12.81 : overrides.profitCny;
  return {
    parameters: { exchangeRateCnyPerUsd: 6.6, lastMileFreightCny: 21 },
    summary: {
      officialOrderCount: 30, officialLineCount: 38, receivedOrderCount: 20, receivedLineCount: 21,
      packageCount: 20, unreceivedOrderCount: 10, invalidOrderCount: 2, incomeCny: 3760.33,
      lastMileFreightCny: 420, forwarderCostCny: 1564.16, productCostCny: 964.1, profitCny: 812.07,
      missingPriceLineCount: overrides.missingPriceLineCount ?? 0,
    },
    orders: [
      {
        storeId: "store-1", storeName: "女鞋-001",
        orderNumber: "GSU1SN44T0006S0", officialRow: 0, orderStatus: "已签收",
        orderCreatedAt: "2026-09-04 11:58:05", requiredAt: "2026-09-08 23:59",
        productCode: "976133698596", productName: "Women's Platform Ankle Boots, Chunky Sole Combat Boots",
        productId: "19654993988", sourceProductId: "collected-976133698596",
        selectionId: "selection-976133698596",
        spec: "Brown [Long](棕色[长筒])-CN38", size: "CN38", trackingNumber: "GFUS01071267219907",
        packageCode: "GU2609054228142083", expectedIncomeUsd: 25.33,
        received: true, receivedOn: "2026-09-06", receivedLabel: "9月6号",
        forwarderCode: "honglian", forwarderName: "弘联", internalOrderId: "1533892",
        forwarderProductCode: "6145612199957", weightKg: 0.48,
        incomeCny: 177.31, lastMileFreightCny: 21, intlFreightCny: 94.6, lastMileCny: 0,
        lastMileFreightSource: "default",
        operationFeeCny: 0, packingCny: 2, forwarderCostCny: 96.6,
        supplierPriceCny, shippingCostCny: supplierPriceCny === null ? null : 0,
        totalCostCny: supplierPriceCny === null ? null : 46.9,
        profitCny: receivedProfitCny,
        priceSource: supplierPriceCny === null ? "missing" : "selection",
        pendingReason: null,
      },
      {
        storeId: "store-1", storeName: "女鞋-001",
        orderNumber: "GSU1ST53M001EXE", officialRow: 4, orderStatus: "待揽收",
        orderCreatedAt: "2026-09-16 10:00:00", requiredAt: "2026-09-15 23:59",
        productCode: "820418116542", productName: "Silver Metallic Lace Up Sneakers",
        productId: "19681760378", sourceProductId: "", spec: "Silver(银色)-CN35", size: "CN35",
        selectionId: "",
        trackingNumber: "GFUS01072810777664", packageCode: "GU2609130429228036", expectedIncomeUsd: 23.05,
        received: false, receivedOn: "", receivedLabel: "", forwarderCode: "", forwarderName: "",
        internalOrderId: "", forwarderProductCode: "",
        weightKg: 0, incomeCny: null, lastMileFreightCny: null, intlFreightCny: null, lastMileCny: null,
        lastMileFreightSource: null,
        operationFeeCny: null, packingCny: null, forwarderCostCny: null, supplierPriceCny: null, shippingCostCny: null,
        totalCostCny: null, profitCny: null, priceSource: "none",
        pendingReason: "tracking_created_without_receipt",
      },
      {
        storeId: "store-1", storeName: "女鞋-001",
        orderNumber: "GSU1S833X000J21", officialRow: 12, orderStatus: "待处理",
        orderCreatedAt: "2026-09-03 09:00:00", requiredAt: "2026-09-22 23:59",
        productCode: "963110574544", productName: "Vintage Zipper Detail High Heel Ankle Boots",
        productId: "19703107423", sourceProductId: "", spec: "Black(黑色)-CN32", size: "CN32",
        selectionId: "selection-963110574544",
        trackingNumber: "", packageCode: "GU2609193460420613", expectedIncomeUsd: 13,
        received: false, receivedOn: "", receivedLabel: "", forwarderCode: "", forwarderName: "",
        internalOrderId: "", forwarderProductCode: "",
        weightKg: 0, incomeCny: null, lastMileFreightCny: null, intlFreightCny: null, lastMileCny: null,
        lastMileFreightSource: null,
        operationFeeCny: null, packingCny: null, forwarderCostCny: null, supplierPriceCny: null, shippingCostCny: null,
        totalCostCny: null, profitCny: null, priceSource: "none",
        pendingReason: "not_shipped",
      },
    ],
    invalid: [{
      storeId: "store-1", storeName: "女鞋-001",
      orderNumber: "GSU1SX082000M2Y", orderStatus: "用户已退款", orderCreatedAt: "2026-09-15 13:39",
      productCode: "799092103577", productName: "Boots", spec: "Black-CN40", size: "CN40",
      expectedIncomeUsd: 0, stockMark: "无货", state: "WISCONSIN", city: "Racine",
    }],
    byReceivedDay: [{ receivedLabel: "9月6号", receivedOn: "2026-09-06", forwarderNames: ["弘联"], packageCount: 1, lineCount: 1, forwarderCostCny: 96.6, profitCny: 12.81 }],
    byProductCode: [{ productCode: "976133698596", lineCount: 1, incomeCny: 177.31, forwarderCostCny: 96.6, productCostCny: 46.9, profitCny: 12.81 }],
    imports: [{
      importId: "settlement_import:official_orders:store-1:abc",
      kind: "official_orders",
      fileName: "导出订单.xlsx",
      rowCount: 38,
      receivedLabel: "",
      storeId: "store-1",
      storeName: "女鞋-001",
      forwarderCode: "",
      forwarderName: "",
      importedAt: "2026-09-19T21:00:00.000Z",
    }],
  };
}
