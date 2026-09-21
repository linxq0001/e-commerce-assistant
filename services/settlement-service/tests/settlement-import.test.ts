import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, test } from "vitest";
import { readFirstWorksheetRows } from "../src/xlsx.js";
import { parseOfficialOrderRows } from "../src/official-orders.js";
import { parseForwarderLedgerRows, requireForwarderLedger } from "../src/forwarder-ledger.js";
import {
  contentDigest,
  importForwarderReceipts,
  importOfficialOrderLines,
  listForwarderReceipts,
  listOfficialOrderLines,
  listSettlementImports,
  migrateSettlement,
} from "../src/settlement-store.js";
import { buildOrderProfitReport } from "../src/order-profit.js";
import { buildWorkbook } from "./support/xlsx-fixture.js";

const openDatabases: DatabaseSync[] = [];
const tempDirectories: string[] = [];

afterEach(async () => {
  for (const database of openDatabases.splice(0)) database.close();
  for (const directory of tempDirectories.splice(0)) await rm(directory, { recursive: true, force: true });
});

async function openDatabase(): Promise<DatabaseSync> {
  const directory = await mkdtemp(join(tmpdir(), "settlement-"));
  tempDirectories.push(directory);
  const database = new DatabaseSync(join(directory, "settlement.sqlite"));
  migrateSettlement(database);
  openDatabases.push(database);
  return database;
}

/** 官方导出用内联字符串，货代台账用共享字符串表，两条路径都要覆盖。 */
const officialRows = [
  ["订单基础信息", "订单基础信息", null, null, null, null, null, "省份", "城市"],
  ["订单类型", "订单号", "订单状态", "商品名称", "货号", "规格", "运单号", "预计商品收入", "卖家包裹"],
  ["普通订单", "SO-1", "待揽收", "Shoes", "1001", "Black-CN38", "TRACK-1", 21.58, "PKG-1"],
  ["普通订单", "SO-1", "待揽收", "Shoes", "1001", "Black-CN39", "TRACK-1", 21.58, "PKG-1"],
  ["普通订单", "SO-2", "用户已退款", "Shoes", "1002", "Black-CN39", null, 0, "PKG-2"],
  ["普通订单", "SO-3", "待处理", "Shoes", "1001", "Black-CN40", null, 25.33, "PKG-3"],
];

const ledgerRows = [
  ["内部订单号", "线上订单号", "数量", "商品单价", "运费运补", "官方单国际物流费", "尾程面单", "国内代打包", "国际物流单号", "店铺名称", "商品编码", "下单时间", "订单备注"],
  [9001, "", 1, 21.58, 21, 52.8, 0, 2, "TRACK-1", "林小姐女鞋-01", "SKU-A", "2026-09-07 11:54:01", 0.48],
  [9001, "SO-1", 1, 21.58, 0, 0, 0, 0, "TRACK-1", "林小姐女鞋-01", "SKU-B", "2026-09-07 11:54:01", 0.5],
];

describe("settlement import", () => {
  test("reads inline strings and merged group headers from the official export", () => {
    const lines = parseOfficialOrderRows(readFirstWorksheetRows(buildWorkbook(officialRows)));
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatchObject({
      orderNumber: "SO-1",
      productCode: "1001",
      spec: "Black-CN38",
      size: "CN38",
      trackingNumber: "TRACK-1",
      expectedIncomeUsd: 21.58,
    });
    expect(lines[0]!.requiredAt).toBe("");
  });

  test("reads shared strings from the forwarder ledger and derives the receiving date", () => {
    const bytes = buildWorkbook(ledgerRows, { sharedStrings: true });
    const parsed = requireForwarderLedger(
      parseForwarderLedgerRows(readFirstWorksheetRows(bytes), "9月6号林小姐96.6.xlsx"),
    );
    expect(parsed.receivedLabel).toBe("9月6号");
    expect(parsed.receipts).toHaveLength(2);
    expect(parsed.receipts[0]).toMatchObject({
      receivedOn: "2026-09-06",
      internalOrderId: "9001",
      onlineOrderNumber: "",
      trackingNumber: "TRACK-1",
      intlFreightCny: 52.8,
      packingCny: 2,
      weightKg: 0.48,
    });
    expect(parsed.receipts[1]).toMatchObject({ onlineOrderNumber: "SO-1", intlFreightCny: 0 });
  });

  test("keeps one package billed once and reports profit per line", async () => {
    const database = await openDatabase();
    const officialBytes = buildWorkbook(officialRows);
    importOfficialOrderLines(database, parseOfficialOrderRows(readFirstWorksheetRows(officialBytes)), "orders.xlsx", contentDigest(officialBytes), new Date("2026-09-19T00:00:00Z"));

    const ledgerBytes = buildWorkbook(ledgerRows, { sharedStrings: true });
    const parsed = requireForwarderLedger(parseForwarderLedgerRows(readFirstWorksheetRows(ledgerBytes), "9月6号林小姐96.6.xlsx"));
    importForwarderReceipts(database, parsed.receipts, "9月6号林小姐96.6.xlsx", parsed.receivedLabel, contentDigest(ledgerBytes), new Date("2026-09-19T00:00:00Z"));

    const report = buildOrderProfitReport({
      officialLines: listOfficialOrderLines(database),
      receipts: listForwarderReceipts(database),
      selections: [{
        selectionId: "selection-1001",
        productCode: "1001",
        sourceProductId: "collected-1001",
        category: "women_shoes",
        decision: "selected",
        supplierPriceCny: 40,
        shippingCostCny: 0,
        weightKg: 0.5,
      }],
      imports: listSettlementImports(database, 10),
    });

    // 台账第二行的线上订单号是空的，只能靠国际物流单号回填到同一订单。
    expect(report.summary.receivedOrderCount).toBe(1);
    expect(report.summary.receivedLineCount).toBe(2);
    expect(report.summary.packageCount).toBe(1);
    expect(report.summary.forwarderCostCny).toBe(54.8);
    expect(report.summary.lastMileFreightCny).toBe(21);
    const receivedRows = report.orders.filter((row) => row.received);
    expect(receivedRows.map((row) => row.forwarderCostCny)).toEqual([54.8, 0]);
    expect(receivedRows.map((row) => row.weightKg)).toEqual([0.48, 0.5]);
    // 21.58 × 7 − 54.8 − 40 − 21 = 35.26；第二行不重复承担包裹费用与尾程运费。
    expect(receivedRows[0]!.profitCny).toBe(35.26);
    expect(receivedRows[1]!.profitCny).toBe(111.06);
    // 未收货的 SO-3 也在同一张官方订单表里，只是标记未签收。
    expect(report.orders.map((row) => row.received)).toEqual([true, true, false]);
    expect(report.orders.at(-1)).toMatchObject({ orderNumber: "SO-3", pendingReason: "not_shipped", forwarderCostCny: null });
  });

  test("excludes refunded orders from profit and lists them separately", async () => {
    const database = await openDatabase();
    const bytes = buildWorkbook(officialRows);
    importOfficialOrderLines(database, parseOfficialOrderRows(readFirstWorksheetRows(bytes)), "orders.xlsx", contentDigest(bytes), new Date("2026-09-19T00:00:00Z"));
    const report = buildOrderProfitReport({
      officialLines: listOfficialOrderLines(database),
      receipts: [],
      selections: [],
      imports: [],
    });
    expect(report.summary.invalidOrderCount).toBe(1);
    expect(report.summary.unreceivedOrderCount).toBe(2);
    expect(report.invalid.map((row) => row.orderNumber)).toEqual(["SO-2"]);
    expect(report.summary.profitCny).toBe(0);
  });

  test("leaves profit empty instead of zero when a product has no selection price", async () => {
    const database = await openDatabase();
    const officialBytes = buildWorkbook(officialRows);
    importOfficialOrderLines(database, parseOfficialOrderRows(readFirstWorksheetRows(officialBytes)), "orders.xlsx", contentDigest(officialBytes), new Date("2026-09-19T00:00:00Z"));
    const ledgerBytes = buildWorkbook(ledgerRows, { sharedStrings: true });
    const parsed = requireForwarderLedger(parseForwarderLedgerRows(readFirstWorksheetRows(ledgerBytes), "9月6号林小姐96.6.xlsx"));
    importForwarderReceipts(database, parsed.receipts, "9月6号林小姐96.6.xlsx", parsed.receivedLabel, contentDigest(ledgerBytes), new Date("2026-09-19T00:00:00Z"));

    const report = buildOrderProfitReport({
      officialLines: listOfficialOrderLines(database),
      receipts: listForwarderReceipts(database),
      selections: [],
      imports: [],
    });
    expect(report.summary.missingPriceLineCount).toBe(2);
    expect(report.summary.profitCny).toBe(0);
    const receivedRows = report.orders.filter((row) => row.received);
    expect(receivedRows.map((row) => row.profitCny)).toEqual([null, null]);
    expect(receivedRows[0]!.priceSource).toBe("missing");
  });

  test("treats 尾程面单 and 运费运补 as the same last-mile charge", async () => {
    const database = await openDatabase();
    const orderRows = [
      ["订单类型", "订单号", "订单状态", "商品名称", "货号", "规格", "运单号", "预计商品收入"],
      ["普通订单", "SO-9", "待揽收", "Shoes", "1001", "Black-CN38", "TRACK-9", 30],
    ];
    const orderBytes = buildWorkbook(orderRows);
    importOfficialOrderLines(database, parseOfficialOrderRows(readFirstWorksheetRows(orderBytes)), "orders.xlsx", contentDigest(orderBytes), new Date("2026-09-19T00:00:00Z"));

    // 这份台账把尾程费用填在「尾程面单」列，而不是「运费运补」列。
    const rows = [
      ["内部订单号", "线上订单号", "官方单国际物流费", "尾程面单", "国内代打包", "国际物流单号", "下单时间", "订单备注"],
      [9100, "SO-9", 30, 21, 2, "TRACK-9", "2026-09-07 11:54:01", 0.5],
    ];
    const bytes = buildWorkbook(rows, { sharedStrings: true });
    const parsed = requireForwarderLedger(parseForwarderLedgerRows(readFirstWorksheetRows(bytes), "9月7号林小姐53.xlsx"));
    importForwarderReceipts(database, parsed.receipts, "9月7号林小姐53.xlsx", parsed.receivedLabel, contentDigest(bytes), new Date("2026-09-19T00:00:00Z"));

    const report = buildOrderProfitReport({
      officialLines: listOfficialOrderLines(database),
      receipts: listForwarderReceipts(database),
      selections: [{
        selectionId: "selection-1001",
        productCode: "1001",
        sourceProductId: "collected-1001",
        category: "women_shoes",
        decision: "selected",
        supplierPriceCny: 40,
        shippingCostCny: 0,
        weightKg: 0.5,
      }],
      imports: [],
    });

    const row = report.orders.filter((candidate) => candidate.received)[0]!;
    // 同一项费用换成另一列填写时仍只算一次：不算进货代支出，只作为尾程运费。
    expect(row.lastMileFreightCny).toBe(21);
    expect(row.lastMileCny).toBe(0);
    expect(row.forwarderCostCny).toBe(32);
    expect(row.weightKg).toBe(0.5);
    expect(row.profitCny).toBe(210 - 32 - 40 - 21);
  });

  test("uses the official fulfilment fee as the actual last-mile cost when it has a value", async () => {
    const database = await openDatabase();
    const orderRows = [
      ["订单类型", "订单号", "订单状态", "商品名称", "货号", "规格", "运单号", "预计商品收入", "履约服务费"],
      ["普通订单", "SO-F", "待揽收", "Shoes", "1001", "Black-CN38", "TRACK-F", 30, 8],
    ];
    const orderBytes = buildWorkbook(orderRows);
    importOfficialOrderLines(database, parseOfficialOrderRows(readFirstWorksheetRows(orderBytes)), "orders.xlsx", contentDigest(orderBytes), new Date("2026-09-19T00:00:00Z"));

    const rows = [
      ["内部订单号", "线上订单号", "官方单国际物流费", "运费运补", "国内代打包", "国际物流单号", "下单时间"],
      [9200, "SO-F", 30, 21, 2, "TRACK-F", "2026-09-07 11:54:01"],
    ];
    const bytes = buildWorkbook(rows, { sharedStrings: true });
    const parsed = requireForwarderLedger(parseForwarderLedgerRows(readFirstWorksheetRows(bytes), "9月7号林小姐53.xlsx"));
    importForwarderReceipts(database, parsed.receipts, "9月7号林小姐53.xlsx", parsed.receivedLabel, contentDigest(bytes), new Date("2026-09-19T00:00:00Z"));

    const report = buildOrderProfitReport({
      officialLines: listOfficialOrderLines(database),
      receipts: listForwarderReceipts(database),
      selections: [{
        selectionId: "selection-1001",
        productCode: "1001",
        sourceProductId: "collected-1001",
        category: "women_shoes",
        decision: "selected",
        supplierPriceCny: 40,
        shippingCostCny: 0,
        weightKg: 0.5,
      }],
      imports: [],
    });

    const row = report.orders.filter((candidate) => candidate.received)[0]!;
    // 官方履约服务费有值就以它为准，台账里的 21 不再叠加。
    expect(row.lastMileFreightCny).toBe(8);
    expect(row.lastMileFreightSource).toBe("official_fulfillment_fee");
    expect(row.forwarderCostCny).toBe(32);
    expect(row.profitCny).toBe(210 - 32 - 40 - 8);
  });

  test("re-importing the same file does not duplicate lines", async () => {
    const database = await openDatabase();
    const officialBytes = buildWorkbook(officialRows);
    const lines = parseOfficialOrderRows(readFirstWorksheetRows(officialBytes));
    const digest = contentDigest(officialBytes);
    expect(importOfficialOrderLines(database, lines, "orders.xlsx", digest, new Date("2026-09-19T00:00:00Z")).idempotent).toBe(false);
    expect(importOfficialOrderLines(database, lines, "orders.xlsx", digest, new Date("2026-09-19T00:00:00Z")).idempotent).toBe(true);

    const ledgerBytes = buildWorkbook(ledgerRows, { sharedStrings: true });
    const parsed = requireForwarderLedger(parseForwarderLedgerRows(readFirstWorksheetRows(ledgerBytes), "9月6号林小姐96.6.xlsx"));
    const ledgerDigest = contentDigest(ledgerBytes);
    importForwarderReceipts(database, parsed.receipts, "9月6号林小姐96.6.xlsx", parsed.receivedLabel, ledgerDigest, new Date("2026-09-19T00:00:00Z"));
    importForwarderReceipts(database, parsed.receipts, "9月6号林小姐96.6.xlsx", parsed.receivedLabel, ledgerDigest, new Date("2026-09-19T00:00:00Z"));
    expect(listForwarderReceipts(database)).toHaveLength(2);
  });

  test("rejects a ledger file whose name does not carry the receiving date", () => {
    const parsed = parseForwarderLedgerRows(readFirstWorksheetRows(buildWorkbook(ledgerRows, { sharedStrings: true })), "ledger.xlsx");
    expect(() => requireForwarderLedger(parsed)).toThrowError(/receiving date/);
  });

  test("lists every official order by creation time and flags forwarder receipt", async () => {
    const database = await openDatabase();
    const orderRows = [
      ["订单类型", "订单号", "订单状态", "订单创建时间", "商品名称", "货号", "规格", "运单号", "预计商品收入"],
      // 导出文件里 SO-B 在前，但 SO-A 的下单时间更晚，列表应按创建时间把 SO-A 排在前面。
      ["普通订单", "SO-B", "待揽收", "2026-09-05 09:00:00", "Shoes", "1002", "Black-CN39", "TRACK-B", 20],
      ["普通订单", "SO-A", "待揽收", "2026-09-06 09:00:00", "Shoes", "1001", "Black-CN38", "TRACK-A", 20],
      ["普通订单", "SO-C", "待处理", "2026-09-04 09:00:00", "Shoes", "1003", "Black-CN40", null, 20],
    ];
    const orderBytes = buildWorkbook(orderRows);
    importOfficialOrderLines(database, parseOfficialOrderRows(readFirstWorksheetRows(orderBytes)), "orders.xlsx", contentDigest(orderBytes), new Date("2026-09-19T00:00:00Z"));

    const first = [
      ["内部订单号", "线上订单号", "官方单国际物流费", "运费运补", "国内代打包", "国际物流单号", "下单时间"],
      [1, "SO-B", 10, 21, 2, "TRACK-B", "2026-09-07 09:00:00"],
    ];
    const second = [
      ["内部订单号", "线上订单号", "官方单国际物流费", "运费运补", "国内代打包", "国际物流单号", "下单时间"],
      [2, "SO-A", 10, 21, 2, "TRACK-A", "2026-09-07 08:00:00"],
    ];
    for (const [rows, name] of [[first, "9月6号林小姐31.48.xlsx"], [second, "9月7号林小姐31.48.xlsx"]] as const) {
      const bytes = buildWorkbook([...rows], { sharedStrings: true });
      const parsed = requireForwarderLedger(parseForwarderLedgerRows(readFirstWorksheetRows(bytes), name));
      importForwarderReceipts(database, parsed.receipts, name, parsed.receivedLabel, contentDigest(bytes), new Date("2026-09-19T00:00:00Z"));
    }

    const report = buildOrderProfitReport({
      officialLines: listOfficialOrderLines(database),
      receipts: listForwarderReceipts(database),
      selections: [],
      imports: [],
    });

    // 全部官方订单都在同一张表里：按下单时间倒序，并标记货代是否已签收。
    expect(report.orders.map((row) => row.orderNumber)).toEqual(["SO-A", "SO-B", "SO-C"]);
    expect(report.orders.map((row) => row.received)).toEqual([true, true, false]);
    expect(report.orders.map((row) => row.receivedLabel)).toEqual(["9月7号", "9月6号", ""]);
    expect(report.orders.at(-1)).toMatchObject({ pendingReason: "not_shipped", forwarderCostCny: null, profitCny: null });
  });
});
