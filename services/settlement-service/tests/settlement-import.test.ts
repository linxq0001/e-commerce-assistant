import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAsyncServiceDatabase, type AsyncServiceDatabase } from "@commerce/service-runtime";
import { afterEach, describe, expect, test } from "vitest";
import { settlementServiceDefinition } from "../src/definition.js";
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

const openDatabases: AsyncServiceDatabase[] = [];
const tempDirectories: string[] = [];
const primaryStore = { storeId: "store-1", storeName: "女鞋-001" };

afterEach(async () => {
  for (const database of openDatabases.splice(0)) await database.close();
  for (const directory of tempDirectories.splice(0)) await rm(directory, { recursive: true, force: true });
});

async function openDatabase(): Promise<AsyncServiceDatabase> {
  const directory = await mkdtemp(join(tmpdir(), "settlement-"));
  tempDirectories.push(directory);
  const database = await openAsyncServiceDatabase(settlementServiceDefinition, { dataDir: directory });
  await migrateSettlement(database);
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

const huanyuRows = [
  ["客户单号", "渠道转单号", "长", "宽", "高", "材积重", "实重", "收费重", "计费", "操作费", "打包费", "合计金额"],
  ["TRACK-H", "13", 24.5, 21.8, 13.2, 0.881, 0.676, 0.89, 71.2, 5, 2, 78.2],
];

const huanyuBarcodeRows = [
  ["NO", "时间", "条码", "长", "宽", "高", "体积", "重量", "体积比", "最大值", "计费", "操作费", "打包费"],
  [11712, "2026-10-08 18:54:58", "GFUS01075635953280", 27.2, 10.9, 10.5, 3113.04, 0.537, 0.38913, 0.537, 42.96, 5, 2],
  [11715, "2026-10-08 18:55:11", "420528049200190352018936252249", 30.3, 15.8, 10.3, 4931.02, 0.554, 0.6163775, 0.6163775, 49.3102, 5, 2],
];

const mingshisuRows = [
  ["序号", "收货日期", "原单号", "转单号", "运输方式", "目的国家", "件数", "计费重", "应收运费", "应收杂费", "总金额", "费用说明", "备注"],
  [1, "2026-10-07", "MS20261002093719098", "GFUS01076596467204", "MSS-Y2美西", "美国", 1, 1.19, 77.35, 5, 82.35, "速递:77.35(自动计费，公式：1.19*65.0收货自动计费);杂费:5.00;", "配货：女靴;女靴;"],
  [2, "2026-10-07", "MS20261002091716036", "GFUS01076596776326", "MSS-Y2美西", "美国", 1, 0.7, 45.5, 5, 50.5, "速递:45.50(自动计费，公式：0.7*65.0收货自动计费);杂费:5.00;", "配货：女靴;"],
  [3, "2026-10-07", "MS20261002091716036TB", "MS20261002091716036TB", "Y2增值服务-国内", "美国", 1, 0.1, 0, 4, 4, "CN代贴单:4.00(CN代贴单：MS20261002091716036，MS20261002093719098);", null],
  [4, "2026-10-06", "MS20261004040225082", "GFUS01076571023236", "MSS-Y2美东", "美国", 1, 0.54, 35.1, 5, 40.1, "速递:35.10(自动计费，公式：0.54*65.0收货自动计费);杂费:5.00;", "配货：女靴;"],
  [5, "2026-10-06", "MS20261003054316151", "GFUS01076595744132", "MSS-Y2美东", "美国", 1, 0.83, 53.95, 5, 58.95, "速递:53.95(自动计费，公式：0.83*65.0收货自动计费);杂费:5.00;", "配货：靴子;"],
  [6, "2026-10-06", "MS20261002161505107", "GFUS01076596309251", "MSS-Y2义乌-美西", "美国", 1, 0.76, 50.16, 5, 55.16, "速递:50.16(自动计费，公式：0.76*66.0收货自动计费);杂费:5.00;", "配货：女靴;"],
  [7, "2026-10-06", "MS20261004010518172", "GFUS01076582190720", "MSS-Y2美西", "美国", 1, 0.73, 47.45, 5, 52.45, "速递:47.45(自动计费，公式：0.73*65.0收货自动计费);杂费:5.00;", "配货：靴子;"],
  [8, "2026-10-06", "MS20261004010518172TB", "MS20261004010518172TB", "Y2增值服务-国内", "美国", 1, 0.2, 0, 4, 4, "CN代贴单:4.00(CN代贴单：MS20261004010518172，MS20261002161505107);", null],
  [9, "2026-10-06", "MS20261003054316151TB", "MS20261003054316151TB", "Y2增值服务-国内", "美国", 1, 0.5, 0, 4, 4, "CN代贴单:4.00(CN代贴单 MS20261003054316151,MS20261004040225082);", null],
  ["开户名", "银行", "开户行", null, "帐号", null, null, null, null, null, null, null, null],
  ["广州市明仕速国际货运代理有限公司", "招商银行", "招商银行股份有限公司广州机场路支行", null, "120920199310606", null, null, null, null, null, null, null, null],
];

describe("settlement import", () => {
  test("backfills legacy forwarder receipts as Honglian", async () => {
    const database = await openDatabase();
    const bytes = buildWorkbook(ledgerRows, { sharedStrings: true });
    const parsed = requireForwarderLedger(
      parseForwarderLedgerRows(readFirstWorksheetRows(bytes), "9月6号林小姐96.6.xlsx"),
    );
    await importForwarderReceipts(
      database,
      parsed.receipts,
      "9月6号林小姐96.6.xlsx",
      parsed.receivedLabel,
      contentDigest(bytes),
      new Date("2026-09-19T00:00:00Z"),
    );
    await database.exec(`
      UPDATE forwarder_receipts SET forwarder_code = '', forwarder_name = '';
      UPDATE settlement_imports SET forwarder_code = '', forwarder_name = ''
        WHERE kind = 'forwarder_ledger';
    `);

    await migrateSettlement(database);

    expect((await listForwarderReceipts(database))[0]).toMatchObject({
      forwarderCode: "honglian",
      forwarderName: "弘联",
    });
    expect((await listSettlementImports(database, 10))[0]).toMatchObject({
      forwarderCode: "honglian",
      forwarderName: "弘联",
    });
  });

  test("upgrades the legacy import index to include the store scope", async () => {
    const directory = await mkdtemp(join(tmpdir(), "settlement-legacy-"));
    tempDirectories.push(directory);
    const database = await openAsyncServiceDatabase(settlementServiceDefinition, { dataDir: directory });
    openDatabases.push(database);
    await database.exec(`
      CREATE TABLE settlement_imports (
        import_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        file_name TEXT NOT NULL,
        content_sha256 TEXT NOT NULL,
        row_count INTEGER NOT NULL,
        received_label TEXT NOT NULL DEFAULT '',
        imported_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX settlement_imports_digest_idx
        ON settlement_imports(kind, content_sha256);
    `);

    await migrateSettlement(database);

    const columns = await database.query<{ name: string }>(`
      SELECT a.attname AS name
      FROM pg_class idx
      JOIN pg_index i ON i.indexrelid = idx.oid
      JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
      JOIN pg_namespace n ON n.oid = idx.relnamespace
      WHERE idx.relname = 'settlement_imports_digest_idx'
        AND n.nspname = current_schema()
      ORDER BY array_position(i.indkey, a.attnum)
    `);
    expect(columns.map(({ name }) => name)).toEqual(["kind", "content_sha256", "store_id"]);
  });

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

  test("recognizes a Huanyu ledger and maps its freight components", () => {
    const parsed = requireForwarderLedger(parseForwarderLedgerRows(
      readFirstWorksheetRows(buildWorkbook(huanyuRows)),
      "林小姐9.28账单.xlsx",
      2026,
    ));
    expect(parsed).toMatchObject({
      forwarderCode: "huanyu",
      forwarderName: "寰宇",
      receivedLabel: "9月28号",
    });
    expect(parsed.receipts).toHaveLength(1);
    expect(parsed.receipts[0]).toMatchObject({
      receivedOn: "2026-09-28",
      internalOrderId: "TRACK-H",
      trackingNumber: "TRACK-H",
      weightKg: 0.676,
      intlFreightCny: 71.2,
      operationFeeCny: 5,
      packingCny: 2,
    });
  });

  test("recognizes the Huanyu barcode ledger and derives an omitted receiving date", () => {
    const parsed = requireForwarderLedger(parseForwarderLedgerRows(
      readFirstWorksheetRows(buildWorkbook(huanyuBarcodeRows)),
      "林小姐账单.xls",
      2026,
    ));
    expect(parsed).toMatchObject({
      forwarderCode: "huanyu",
      forwarderName: "寰宇",
      receivedLabel: "10月8号",
    });
    expect(parsed.receipts).toHaveLength(2);
    expect(parsed.receipts[0]).toMatchObject({
      receivedOn: "2026-10-08",
      receivedLabel: "10月8号",
      internalOrderId: "GFUS01075635953280",
      trackingNumber: "GFUS01075635953280",
      weightKg: 0.537,
      intlFreightCny: 42.96,
      operationFeeCny: 5,
      packingCny: 2,
    });
    expect(parsed.receipts[1]).toMatchObject({
      receiptId: "huanyu|420528049200190352018936252249|10月8号",
      internalOrderId: "420528049200190352018936252249",
      trackingNumber: "9200190352018936252249",
    });
  });

  test("recognizes a Mingshisu ledger and allocates domestic label fees", () => {
    const parsed = requireForwarderLedger(parseForwarderLedgerRows(
      readFirstWorksheetRows(buildWorkbook(mingshisuRows)),
      "90260IP20261008.xls",
      2026,
    ));

    expect(parsed).toMatchObject({
      forwarderCode: "mingshisu",
      forwarderName: "明仕速",
      receivedLabel: "10月8号",
    });
    expect(parsed.receipts).toHaveLength(6);
    expect(parsed.receipts[0]).toMatchObject({
      receivedOn: "2026-10-07",
      receivedLabel: "10月7号",
      internalOrderId: "MS20261002093719098",
      trackingNumber: "GFUS01076596467204",
      weightKg: 1.19,
      intlFreightCny: 77.35,
      operationFeeCny: 5,
      packingCny: 2,
    });
    expect(parsed.receipts.map((receipt) => receipt.internalOrderId)).not.toContain("MS20261002091716036TB");
    const totalCny = parsed.receipts.reduce(
      (sum, receipt) => sum + receipt.intlFreightCny + receipt.lastMileCny
        + receipt.operationFeeCny + receipt.packingCny,
      0,
    );
    expect(Math.round(totalCny * 100) / 100).toBe(351.51);
  });

  test("reads the legacy Excel format used by Lingjiexian and maps its receipts", async () => {
    const bytes = new Uint8Array(await readFile(new URL("./fixtures/lingjiexian-fixture.xls", import.meta.url)));
    const parsed = requireForwarderLedger(parseForwarderLedgerRows(
      readFirstWorksheetRows(bytes),
      "林小强2026-10-17_入库明细.xlsx",
      2026,
    ));

    expect(parsed).toMatchObject({
      forwarderCode: "lingjiexian",
      forwarderName: "零界限",
      receivedLabel: "10月17号",
    });
    expect(parsed.receipts).toHaveLength(2);
    expect(parsed.receipts[0]).toMatchObject({
      receivedOn: "2026-10-17",
      receivedLabel: "10月17号",
      internalOrderId: "PKG-LJX-1",
      onlineOrderNumber: "GSU-LJX-1",
      trackingNumber: "TRACK-LJX-1",
      weightKg: 1.044,
      intlFreightCny: 82.3,
    });
    expect(parsed.receipts[1]).toMatchObject({
      receivedOn: "2026-10-18",
      receivedLabel: "10月18号",
      trackingNumber: "TRANSFER-LJX-2",
      weightKg: 0.522,
      intlFreightCny: 43.15,
    });
  });

  test("merges each store's official order history independently", async () => {
    const database = await openDatabase();
    const firstBytes = buildWorkbook(officialRows);
    const firstLines = parseOfficialOrderRows(readFirstWorksheetRows(firstBytes));
    const secondStore = { storeId: "store-2", storeName: "女鞋-002" };

    await importOfficialOrderLines(database, primaryStore, firstLines, "store-1.xlsx", contentDigest(firstBytes), new Date("2026-09-19T00:00:00Z"));
    await importOfficialOrderLines(database, secondStore, firstLines, "store-2.xlsx", contentDigest(firstBytes), new Date("2026-09-19T00:00:00Z"));

    const refreshedRows = [
      ["订单类型", "订单号", "订单状态", "商品名称", "货号", "规格", "运单号", "预计商品收入"],
      ["普通订单", "SO-NEW", "待处理", "Shoes", "1001", "Black-CN38", "", 30],
    ];
    const refreshedBytes = buildWorkbook(refreshedRows);
    await importOfficialOrderLines(
      database,
      primaryStore,
      parseOfficialOrderRows(readFirstWorksheetRows(refreshedBytes)),
      "store-1-new.xlsx",
      contentDigest(refreshedBytes),
      new Date("2026-09-20T00:00:00Z"),
    );

    const lines = await listOfficialOrderLines(database);
    expect(lines.filter((line) => line.storeId === primaryStore.storeId).map((line) => line.orderNumber)).toEqual([
      "SO-1", "SO-1", "SO-2", "SO-3", "SO-NEW",
    ]);
    expect(lines.filter((line) => line.storeId === secondStore.storeId)).toHaveLength(4);
    expect((await listSettlementImports(database, 10)).filter((item) => item.kind === "official_orders")).toHaveLength(3);
  });

  test("claims legacy official orders without deleting them when 女鞋-001 imports", async () => {
    const database = await openDatabase();
    await database.execute(
      `
        INSERT INTO settlement_imports
          (import_id, kind, file_name, content_sha256, row_count, imported_at)
        VALUES ($1, 'official_orders', $2, $3, 1, $4)
      `,
      ["legacy-import", "legacy.xlsx", "legacy-digest", "2026-09-01T00:00:00.000Z"],
    );
    await database.execute(
      `
        INSERT INTO official_order_lines
          (line_id, order_number, order_status, import_id, imported_at)
        VALUES ($1, $2, $3, $4, $5)
      `,
      ["legacy-line", "SO-LEGACY", "待处理", "legacy-import", "2026-09-01T00:00:00.000Z"],
    );

    const secondStore = { storeId: "store-2", storeName: "女鞋-002" };
    const secondBytes = buildWorkbook([
      ["订单类型", "订单号", "订单状态", "商品名称", "货号", "规格", "预计商品收入"],
      ["普通订单", "SO-002", "待处理", "Shoes", "1002", "Black-CN39", 20],
    ]);
    await importOfficialOrderLines(
      database,
      secondStore,
      parseOfficialOrderRows(readFirstWorksheetRows(secondBytes)),
      "store-2.xlsx",
      contentDigest(secondBytes),
      new Date("2026-09-20T00:00:00Z"),
    );

    expect((await listOfficialOrderLines(database)).map((line) => [line.orderNumber, line.storeId])).toEqual([
      ["SO-002", secondStore.storeId],
      ["SO-LEGACY", ""],
    ]);
    expect(await database.queryOne(`
      SELECT store_id AS "storeId", store_name AS "storeName"
      FROM settlement_imports WHERE import_id = 'legacy-import'
    `)).toEqual({ storeId: "", storeName: "" });

    const primaryBytes = buildWorkbook([
      ["订单类型", "订单号", "订单状态", "商品名称", "货号", "规格", "预计商品收入"],
      ["普通订单", "SO-001-NEW", "待处理", "Shoes", "1001", "Black-CN38", 30],
    ]);
    await importOfficialOrderLines(
      database,
      primaryStore,
      parseOfficialOrderRows(readFirstWorksheetRows(primaryBytes)),
      "store-1-new.xlsx",
      contentDigest(primaryBytes),
      new Date("2026-09-21T00:00:00Z"),
    );

    expect((await listOfficialOrderLines(database)).map((line) => [line.orderNumber, line.storeId])).toEqual([
      ["SO-001-NEW", primaryStore.storeId],
      ["SO-002", secondStore.storeId],
      ["SO-LEGACY", primaryStore.storeId],
    ]);
    expect(await database.queryOne(`
      SELECT store_id AS "storeId", store_name AS "storeName"
      FROM settlement_imports WHERE import_id = 'legacy-import'
    `)).toEqual(primaryStore);
  });

  test("charges one Huanyu package once when one tracking number covers multiple order lines", async () => {
    const database = await openDatabase();
    const orderRows = [
      ["订单类型", "订单号", "订单状态", "商品名称", "货号", "规格", "运单号", "预计商品收入"],
      ["普通订单", "SO-H", "待揽收", "Shoes", "1001", "Black-CN38", "TRACK-H", 30],
      ["普通订单", "SO-H", "待揽收", "Shoes", "1001", "Black-CN39", "TRACK-H", 30],
    ];
    const orderBytes = buildWorkbook(orderRows);
    await importOfficialOrderLines(
      database,
      primaryStore,
      parseOfficialOrderRows(readFirstWorksheetRows(orderBytes)),
      "orders.xlsx",
      contentDigest(orderBytes),
      new Date("2026-09-29T00:00:00Z"),
    );

    const ledgerBytes = buildWorkbook(huanyuRows);
    const parsed = requireForwarderLedger(parseForwarderLedgerRows(
      readFirstWorksheetRows(ledgerBytes),
      "林小姐9.28账单.xlsx",
      2026,
    ));
    await importForwarderReceipts(database, parsed.receipts, "林小姐9.28账单.xlsx", parsed.receivedLabel, contentDigest(ledgerBytes), new Date("2026-09-29T00:00:00Z"));

    const report = buildOrderProfitReport({
      officialLines: await listOfficialOrderLines(database),
      receipts: await listForwarderReceipts(database),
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
      imports: await listSettlementImports(database, 10),
    });

    expect(report.summary.packageCount).toBe(1);
    expect(report.summary.forwarderCostCny).toBe(78.2);
    expect(report.byReceivedDay[0]).toMatchObject({ forwarderNames: ["寰宇"] });
    expect(report.orders.map((row) => row.forwarderCostCny)).toEqual([78.2, 0]);
    expect(report.orders[0]).toMatchObject({
      storeName: "女鞋-001",
      forwarderName: "寰宇",
      operationFeeCny: 5,
      packingCny: 2,
    });
  });

  test("keeps one package billed once and reports profit per line", async () => {
    const database = await openDatabase();
    const officialBytes = buildWorkbook(officialRows);
    await importOfficialOrderLines(database, primaryStore, parseOfficialOrderRows(readFirstWorksheetRows(officialBytes)), "orders.xlsx", contentDigest(officialBytes), new Date("2026-09-19T00:00:00Z"));

    const ledgerBytes = buildWorkbook(ledgerRows, { sharedStrings: true });
    const parsed = requireForwarderLedger(parseForwarderLedgerRows(readFirstWorksheetRows(ledgerBytes), "9月6号林小姐96.6.xlsx"));
    await importForwarderReceipts(database, parsed.receipts, "9月6号林小姐96.6.xlsx", parsed.receivedLabel, contentDigest(ledgerBytes), new Date("2026-09-19T00:00:00Z"));

    const report = buildOrderProfitReport({
      officialLines: await listOfficialOrderLines(database),
      receipts: await listForwarderReceipts(database),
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
      imports: await listSettlementImports(database, 10),
    });

    // 台账第二行的线上订单号是空的，只能靠国际物流单号回填到同一订单。
    expect(report.summary.receivedOrderCount).toBe(1);
    expect(report.summary.receivedLineCount).toBe(2);
    expect(report.summary.packageCount).toBe(1);
    expect(report.summary.forwarderCostCny).toBe(54.8);
    expect(report.summary.lastMileFreightCny).toBe(21);
    expect(report.byReceivedDay[0]).toMatchObject({ forwarderNames: ["弘联"] });
    const receivedRows = report.orders.filter((row) => row.received);
    expect(receivedRows.map((row) => row.forwarderCostCny)).toEqual([54.8, 0]);
    expect(receivedRows.map((row) => row.weightKg)).toEqual([0.48, 0.5]);
    // 21.58 × 6.6 − 54.8 − 40 − 21 = 26.63；第二行不重复承担包裹费用与尾程运费。
    expect(receivedRows[0]!.profitCny).toBe(26.63);
    expect(receivedRows[1]!.profitCny).toBe(102.43);
    // 未收货的 SO-3 也在同一张官方订单表里，只是标记未签收。
    expect(report.orders.map((row) => row.received)).toEqual([true, true, false]);
    expect(report.orders.at(-1)).toMatchObject({ orderNumber: "SO-3", pendingReason: "not_shipped", forwarderCostCny: null });
  });

  test("excludes refunded orders from profit and lists them separately", async () => {
    const database = await openDatabase();
    const bytes = buildWorkbook(officialRows);
    await importOfficialOrderLines(database, primaryStore, parseOfficialOrderRows(readFirstWorksheetRows(bytes)), "orders.xlsx", contentDigest(bytes), new Date("2026-09-19T00:00:00Z"));
    const report = buildOrderProfitReport({
      officialLines: await listOfficialOrderLines(database),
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
    await importOfficialOrderLines(database, primaryStore, parseOfficialOrderRows(readFirstWorksheetRows(officialBytes)), "orders.xlsx", contentDigest(officialBytes), new Date("2026-09-19T00:00:00Z"));
    const ledgerBytes = buildWorkbook(ledgerRows, { sharedStrings: true });
    const parsed = requireForwarderLedger(parseForwarderLedgerRows(readFirstWorksheetRows(ledgerBytes), "9月6号林小姐96.6.xlsx"));
    await importForwarderReceipts(database, parsed.receipts, "9月6号林小姐96.6.xlsx", parsed.receivedLabel, contentDigest(ledgerBytes), new Date("2026-09-19T00:00:00Z"));

    const report = buildOrderProfitReport({
      officialLines: await listOfficialOrderLines(database),
      receipts: await listForwarderReceipts(database),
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
    await importOfficialOrderLines(database, primaryStore, parseOfficialOrderRows(readFirstWorksheetRows(orderBytes)), "orders.xlsx", contentDigest(orderBytes), new Date("2026-09-19T00:00:00Z"));

    // 这份台账把尾程费用填在「尾程面单」列，而不是「运费运补」列。
    const rows = [
      ["内部订单号", "线上订单号", "官方单国际物流费", "尾程面单", "国内代打包", "国际物流单号", "下单时间", "订单备注"],
      [9100, "SO-9", 30, 21, 2, "TRACK-9", "2026-09-07 11:54:01", 0.5],
    ];
    const bytes = buildWorkbook(rows, { sharedStrings: true });
    const parsed = requireForwarderLedger(parseForwarderLedgerRows(readFirstWorksheetRows(bytes), "9月7号林小姐53.xlsx"));
    await importForwarderReceipts(database, parsed.receipts, "9月7号林小姐53.xlsx", parsed.receivedLabel, contentDigest(bytes), new Date("2026-09-19T00:00:00Z"));

    const report = buildOrderProfitReport({
      officialLines: await listOfficialOrderLines(database),
      receipts: await listForwarderReceipts(database),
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
    expect(row.profitCny).toBe(198 - 32 - 40 - 21);
  });

  test("uses the official fulfilment fee as the actual last-mile cost when it has a value", async () => {
    const database = await openDatabase();
    const orderRows = [
      ["订单类型", "订单号", "订单状态", "商品名称", "货号", "规格", "运单号", "预计商品收入", "履约服务费"],
      ["普通订单", "SO-F", "待揽收", "Shoes", "1001", "Black-CN38", "TRACK-F", 30, 8],
    ];
    const orderBytes = buildWorkbook(orderRows);
    await importOfficialOrderLines(database, primaryStore, parseOfficialOrderRows(readFirstWorksheetRows(orderBytes)), "orders.xlsx", contentDigest(orderBytes), new Date("2026-09-19T00:00:00Z"));

    const rows = [
      ["内部订单号", "线上订单号", "官方单国际物流费", "运费运补", "国内代打包", "国际物流单号", "下单时间"],
      [9200, "SO-F", 30, 21, 2, "TRACK-F", "2026-09-07 11:54:01"],
    ];
    const bytes = buildWorkbook(rows, { sharedStrings: true });
    const parsed = requireForwarderLedger(parseForwarderLedgerRows(readFirstWorksheetRows(bytes), "9月7号林小姐53.xlsx"));
    await importForwarderReceipts(database, parsed.receipts, "9月7号林小姐53.xlsx", parsed.receivedLabel, contentDigest(bytes), new Date("2026-09-19T00:00:00Z"));

    const report = buildOrderProfitReport({
      officialLines: await listOfficialOrderLines(database),
      receipts: await listForwarderReceipts(database),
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
    expect(row.profitCny).toBe(198 - 32 - 40 - 8);
  });

  test("re-importing the same file does not duplicate lines", async () => {
    const database = await openDatabase();
    const officialBytes = buildWorkbook(officialRows);
    const lines = parseOfficialOrderRows(readFirstWorksheetRows(officialBytes));
    const digest = contentDigest(officialBytes);
    expect((await importOfficialOrderLines(database, primaryStore, lines, "orders.xlsx", digest, new Date("2026-09-19T00:00:00Z"))).idempotent).toBe(false);
    expect((await importOfficialOrderLines(database, primaryStore, lines, "orders.xlsx", digest, new Date("2026-09-19T00:00:00Z"))).idempotent).toBe(true);

    const ledgerBytes = buildWorkbook(ledgerRows, { sharedStrings: true });
    const parsed = requireForwarderLedger(parseForwarderLedgerRows(readFirstWorksheetRows(ledgerBytes), "9月6号林小姐96.6.xlsx"));
    const ledgerDigest = contentDigest(ledgerBytes);
    await importForwarderReceipts(database, parsed.receipts, "9月6号林小姐96.6.xlsx", parsed.receivedLabel, ledgerDigest, new Date("2026-09-19T00:00:00Z"));
    await importForwarderReceipts(database, parsed.receipts, "9月6号林小姐96.6.xlsx", parsed.receivedLabel, ledgerDigest, new Date("2026-09-19T00:00:00Z"));
    expect(await listForwarderReceipts(database)).toHaveLength(2);
  });

  test("preserves a matched order number when a forwarder ledger is re-imported", async () => {
    const database = await openDatabase();
    const bytes = buildWorkbook(huanyuRows);
    const parsed = requireForwarderLedger(parseForwarderLedgerRows(
      readFirstWorksheetRows(bytes),
      "林小姐9.28账单.xlsx",
      2026,
    ));
    await importForwarderReceipts(
      database,
      parsed.receipts,
      "林小姐9.28账单.xlsx",
      parsed.receivedLabel,
      contentDigest(bytes, "initial"),
      new Date("2026-09-29T00:00:00Z"),
    );
    await database.execute(
      `UPDATE forwarder_receipts SET online_order_number = $1 WHERE receipt_id = $2`,
      ["GSU-H", parsed.receipts[0]!.receiptId],
    );

    await importForwarderReceipts(
      database,
      parsed.receipts,
      "林小姐9.28账单.xlsx",
      parsed.receivedLabel,
      contentDigest(bytes, "reimport"),
      new Date("2026-09-30T00:00:00Z"),
    );

    expect((await listForwarderReceipts(database))[0]?.onlineOrderNumber).toBe("GSU-H");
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
    await importOfficialOrderLines(database, primaryStore, parseOfficialOrderRows(readFirstWorksheetRows(orderBytes)), "orders.xlsx", contentDigest(orderBytes), new Date("2026-09-19T00:00:00Z"));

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
      await importForwarderReceipts(database, parsed.receipts, name, parsed.receivedLabel, contentDigest(bytes), new Date("2026-09-19T00:00:00Z"));
    }

    const report = buildOrderProfitReport({
      officialLines: await listOfficialOrderLines(database),
      receipts: await listForwarderReceipts(database),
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
