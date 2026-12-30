import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createApiApp } from "../../../src/app.js";
import { createSchemaDatabase } from "../../../src/db/schema-db.js";
import type { SelectionPricing } from "../../../src/modules/settlement/ports.js";
import {
  listOfficialOrderLines,
  migrateSettlement,
  upsertSyncedOrders,
} from "../../../src/modules/settlement/store.js";
import { createIsolatedTestDatabase } from "../../helpers/test-db.js";
import { buildWorkbook, type FixtureCell } from "./xlsx-fixture.js";

const officialRows: FixtureCell[][] = [
  ["订单类型", "订单号", "订单状态", "商品名称", "货号", "规格", "运单号", "预计商品收入"],
  ["普通订单", "SO-1", "待揽收", "Shoes", "1001", "Black-CN38", "TRACK-1", 21.58],
];

const ledgerRows: FixtureCell[][] = [
  [
    "内部订单号",
    "线上订单号",
    "商品单价",
    "运费运补",
    "官方单国际物流费",
    "尾程面单",
    "国内代打包",
    "国际物流单号",
    "下单时间",
  ],
  [9001, "SO-1", 21.58, 21, 52.8, 0, 2, "TRACK-1", "2026-09-07 11:54:01"],
];

describe("settlement Hono module", () => {
  let mediaDir = "";
  let dbHandle: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;

  beforeAll(async () => {
    mediaDir = await mkdtemp(join(tmpdir(), "eca-settle-media-"));
    dbHandle = await createIsolatedTestDatabase("eca_settle_test");
  });

  afterAll(async () => {
    await dbHandle?.cleanup();
    if (mediaDir) {
      await rm(mediaDir, { recursive: true, force: true });
    }
  });

  test("imports official orders & forwarder ledger and builds profit report", async () => {
    const pricing: SelectionPricing[] = [
      {
        selectionId: "selection-1001",
        productCode: "1001",
        sourceProductId: "collected-1001",
        category: "women_shoes",
        decision: "selected",
        supplierPriceCny: 40,
        shippingCostCny: 0,
        weightKg: 0.5,
      },
    ];

    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      settlementSelectionPricingPort: {
        listSelectionPricing: async () => pricing,
      },
      settlementStoreCommercePort: {
        listStores: async () => [
          { storeId: "store-1", storeName: "女鞋-001", connectionStatus: "connected" },
        ],
        readOrders: async () => ({ items: [] }),
        readReturns: async () => ({ items: [] }),
      },
      now: () => new Date("2026-09-19T00:00:00Z"),
    });

    const officialRes = await app.request("/api/settlement/imports/official-orders", {
      method: "POST",
      headers: {
        "x-file-name": encodeURIComponent("导出订单.xlsx"),
        "x-store-id": encodeURIComponent("store-1"),
        "x-store-name": encodeURIComponent("女鞋-001"),
      },
      body: new Uint8Array(buildWorkbook(officialRows)),
    });
    expect(officialRes.status).toBe(201);
    expect(await officialRes.json()).toMatchObject({
      idempotent: false,
      item: { kind: "official_orders", rowCount: 1, storeId: "store-1" },
    });

    const repeatedRes = await app.request("/api/settlement/imports/official-orders", {
      method: "POST",
      headers: {
        "x-file-name": encodeURIComponent("导出订单.xlsx"),
        "x-store-id": encodeURIComponent("store-1"),
        "x-store-name": encodeURIComponent("女鞋-001"),
      },
      body: new Uint8Array(buildWorkbook(officialRows)),
    });
    expect(repeatedRes.status).toBe(200);
    expect(await repeatedRes.json()).toMatchObject({ idempotent: true });

    const ledgerRes = await app.request("/api/settlement/imports/forwarder-ledger", {
      method: "POST",
      headers: { "x-file-name": encodeURIComponent("9月6号林小姐96.6.xlsx") },
      body: new Uint8Array(buildWorkbook(ledgerRows, { sharedStrings: true })),
    });
    expect(ledgerRes.status).toBe(201);
    expect(await ledgerRes.json()).toMatchObject({
      item: { kind: "forwarder_ledger", receivedLabel: "9月6号", forwarderName: "弘联" },
    });

    const reportRes = await app.request("/api/settlement/order-profits");
    expect(reportRes.status).toBe(200);
    const body = (await reportRes.json()) as {
      parameters: { exchangeRateCnyPerUsd: number; lastMileFreightCny: number };
      summary: {
        receivedOrderCount: number;
        forwarderCostCny: number;
        profitCny: number;
        invalidOrderCount: number;
      };
      orders: Array<{
        storeName: string;
        forwarderName: string;
        orderNumber: string;
        received: boolean;
        productCode: string;
        supplierPriceCny: number | null;
        lastMileFreightCny: number | null;
        profitCny: number | null;
      }>;
    };
    expect(body.parameters.exchangeRateCnyPerUsd).toBe(6.6);
    expect(body.summary).toMatchObject({
      receivedOrderCount: 1,
      forwarderCostCny: 54.8,
      profitCny: 26.63,
      invalidOrderCount: 0,
    });
    expect(body.orders[0]).toMatchObject({
      storeName: "女鞋-001",
      forwarderName: "弘联",
      orderNumber: "SO-1",
      received: true,
      profitCny: 26.63,
    });

    const importsRes = await app.request("/api/settlement/imports");
    expect(importsRes.status).toBe(200);
    expect(((await importsRes.json()) as { items: unknown[] }).items).toHaveLength(2);
  });

  test("queues manual order sync and exposes sync runs, statuses, and returns", async () => {
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      settlementSelectionPricingPort: { listSelectionPricing: async () => [] },
      settlementStoreCommercePort: {
        listStores: async () => [
          { storeId: "store-1", storeName: "女鞋-001", connectionStatus: "connected" },
        ],
        readOrders: async () => ({
          items: [
            {
              lineId: "line-sync-1",
              sourceRow: 0,
              orderNumber: "SO-SYNC-1",
              orderStatus: "待揽收",
              orderCreatedAt: "2026-11-20T00:00:00.000Z",
              updatedAt: "2026-11-20T01:00:00.000Z",
              requiredAt: "",
              productName: "Boots",
              productCode: "1001",
              spec: "Black-CN38",
              size: "CN38",
              sheinSku: "SKU-1",
              skc: "SKC-1",
              productId: "P-1",
              trackingNumber: "TRK-SYNC-1",
              packageCode: "",
              currency: "USD",
              expectedIncomeUsd: 20,
              consumptionTaxCny: 0,
              fulfillmentServiceFeeCny: 0,
              stockMark: "",
              state: "",
              city: "",
            },
          ],
        }),
        readReturns: async () => ({ items: [] }),
      },
      now: () => new Date("2026-11-21T00:00:00Z"),
    });

    const syncRes = await app.request("/api/settlement/order-sync-runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeId: "store-1" }),
    });
    expect(syncRes.status).toBe(202);

    await vi.waitFor(async () => {
      const runsRes = await app.request("/api/settlement/order-sync-runs");
      const { items } = (await runsRes.json()) as {
        items: Array<{ status: string; orderCount: number }>;
      };
      expect(items[0]).toMatchObject({ status: "completed", orderCount: 1 });
    });

    const statusesRes = await app.request("/api/settlement/order-sync-statuses");
    expect(statusesRes.status).toBe(200);
    expect(await statusesRes.json()).toMatchObject({
      items: [{ storeName: "女鞋-001", status: "completed" }],
    });

    const returnsRes = await app.request("/api/settlement/returns");
    expect(returnsRes.status).toBe(200);
    expect(await returnsRes.json()).toEqual({ items: [] });
  });

  test("returns 502 when selection pricing port fails unless allowMissingPricing=true", async () => {
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      settlementSelectionPricingPort: {
        listSelectionPricing: async () => {
          throw new Error("selection down");
        },
      },
    });

    const failRes = await app.request("/api/settlement/order-profits");
    expect(failRes.status).toBe(502);
    expect(((await failRes.json()) as { code: string }).code).toBe(
      "selection_service_unavailable",
    );

    const summaryRes = await app.request(
      "/api/settlement/order-profits?allowMissingPricing=true&view=summary",
    );
    expect(summaryRes.status).toBe(200);
    expect(await summaryRes.json()).toMatchObject({ pricingUnavailable: true });
  });

  test("deduplicates legacy 5-part synced line_ids in upsertSyncedOrders and migrateSettlement", async () => {
    const db = createSchemaDatabase(dbHandle.ctx.pool, "settlement");
    const store = { storeId: "store-dedup", storeName: "女鞋-002" };

    // Insert two legacy 5-part rows for the same (store_id, order_number, goodsId) with different spec strings
    await db.execute(
      `INSERT INTO official_order_lines
        (line_id, source_row, order_number, order_status, order_created_at, required_at, product_name, product_code,
         spec, size, shein_sku, skc, product_id, tracking_number, package_code, currency,
         expected_income_usd, consumption_tax_cny, fulfillment_service_fee_cny,
         fulfillment_fee_usd, shipping_subsidy_usd, stock_mark,
         fulfillment_mode, signed_at, product_image_url, state, city,
         store_id, store_name, import_id, imported_at, platform_updated_at, source_kind)
       VALUES
        ($1, 0, 'GSU-DEDUP-1', '待揽收', '2026-11-27T00:00:00.000Z', '', 'Shoes', '777', 'Apricot(杏色)-CN41', 'CN41',
         'SKU-A', 'SKC-A', '3398140753496078', 'TRK-1', 'PKG-1', 'USD', 27.94, 0, 0, NULL, NULL, '', '', '', '', '', '',
         $3, $4, 'run-old', '2026-11-30T09:00:00.000Z', '2026-11-27T19:00:00.000Z', 'sync'),
        ($2, 0, 'GSU-DEDUP-1', '已退款', '2026-11-27T00:00:00.000Z', '', 'Shoes', '777', '杏色-CN41', 'CN41',
         'SKU-A', 'SKC-A', '19934118893', 'TRK-1', 'PKG-1', 'USD', 27.94, 0, 0, 2.59, 0, '', '', '', '', '', '',
         $3, $4, 'run-new', '2026-12-29T13:00:00.000Z', '2026-12-24T10:00:00.000Z', 'sync')`,
      [
        `${store.storeId}|GSU-DEDUP-1|19934118893|SKU-A|Apricot(杏色)-CN41`,
        `${store.storeId}|GSU-DEDUP-1|19934118893|SKU-A|杏色-CN41`,
        store.storeId,
        store.storeName,
      ],
    );

    await migrateSettlement(db);

    let rows = (await listOfficialOrderLines(db)).filter((r) => r.orderNumber === "GSU-DEDUP-1");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      lineId: `${store.storeId}|GSU-DEDUP-1|19934118893`,
      orderStatus: "已退款",
      spec: "杏色-CN41",
      fulfillmentFeeUsd: 2.59,
    });

    // Now simulate a legacy 5-part row replaced by upsertSyncedOrders with the stable 2-part lineId
    await db.execute(
      `INSERT INTO official_order_lines
        (line_id, source_row, order_number, order_status, order_created_at, required_at, product_name, product_code,
         spec, size, shein_sku, skc, product_id, tracking_number, package_code, currency,
         expected_income_usd, consumption_tax_cny, fulfillment_service_fee_cny,
         fulfillment_fee_usd, shipping_subsidy_usd, stock_mark,
         fulfillment_mode, signed_at, product_image_url, state, city,
         store_id, store_name, import_id, imported_at, platform_updated_at, source_kind)
       VALUES
        ($1, 0, 'GSU-DEDUP-2', '待揽收', '2026-11-27T00:00:00.000Z', '', 'Shoes', '888', 'Apricot(杏色)-CN40', 'CN40',
         'SKU-B', 'SKC-B', '999999', 'TRK-2', 'PKG-2', 'USD', 20, 0, 0, NULL, NULL, '', '', '', '', '', '',
         $2, $3, 'run-old', '2026-11-30T09:00:00.000Z', '2026-11-27T19:00:00.000Z', 'sync')`,
      [`${store.storeId}|GSU-DEDUP-2|123456|SKU-B|Apricot(杏色)-CN40`, store.storeId, store.storeName],
    );

    await upsertSyncedOrders(
      db,
      store,
      [
        {
          lineId: "GSU-DEDUP-2|123456",
          sourceRow: 0,
          orderNumber: "GSU-DEDUP-2",
          orderStatus: "已签收",
          orderCreatedAt: "2026-11-27T00:00:00.000Z",
          updatedAt: "2026-12-29T12:00:00.000Z",
          requiredAt: "",
          productName: "Shoes",
          productCode: "888",
          spec: "杏色-CN40",
          size: "CN40",
          sheinSku: "SKU-B",
          skc: "SKC-B",
          productId: "123456",
          trackingNumber: "TRK-2",
          packageCode: "PKG-2",
          currency: "USD",
          expectedIncomeUsd: 20,
          consumptionTaxCny: 0,
          fulfillmentServiceFeeCny: 0,
          fulfillmentFeeUsd: 2.1,
          shippingSubsidyUsd: 0,
          stockMark: "",
          state: "",
          city: "",
        },
      ],
      "run-sync-new",
      new Date("2026-12-29T14:00:00.000Z"),
    );

    rows = (await listOfficialOrderLines(db)).filter((r) => r.orderNumber === "GSU-DEDUP-2");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      lineId: `${store.storeId}|GSU-DEDUP-2|123456`,
      orderStatus: "已签收",
      spec: "杏色-CN40",
      fulfillmentFeeUsd: 2.1,
    });
  });
});
