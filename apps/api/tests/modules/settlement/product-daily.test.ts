import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApiApp } from "../../../src/app.js";
import { createSchemaDatabase } from "../../../src/db/schema-db.js";
import {
  latestProductCatalogSyncSlot,
  nextProductCatalogSyncAt,
} from "../../../src/modules/settlement/order-sync-schedule.js";
import { diagnoseProductDailySop } from "../../../src/modules/settlement/product-daily-sop.js";
import {
  createProductCatalogSyncRun,
  finishProductCatalogSyncRun,
  listDailyProductMetrics,
  replaceStoreOnlineProducts,
  upsertDailyProductOpenApiMetrics,
  upsertDailyProductTrafficMetrics,
} from "../../../src/modules/settlement/product-daily-store.js";
import { createOrderSyncRun, finishOrderSyncRun } from "../../../src/modules/settlement/store.js";
import { dispatchProductTraffic, productTrafficSchedule, tickProductTraffic } from "../../../src/modules/settlement/product-traffic-sync.js";
import { dispatchWorkerJobCompletion } from "../../../src/worker-api/result-handlers.js";
import { createIsolatedTestDatabase } from "../../helpers/test-db.js";

const baseSopInput = {
  daysOnline: 3,
  units14d: 0,
  consecutiveSaleDays: 0,
  returnCount14d: 0,
  afterSaleRatePct: 0,
  estimatedNetProfitCny14d: null,
  regularSizeCount: 6,
  outOfStockSizes: [] as string[],
  impressions1d: 10,
  clicks1d: 0,
  ctr1dPct: 0,
  addToCart1d: 0,
  impressions7d: 100,
  clicks7d: 2,
  ctr7dPct: 2,
  addToCart7d: 0,
};

describe("14-day product daily SOP diagnosis engine", () => {
  test("checks the configured Beijing slot against Pacific civil dates including DST and year boundaries", () => {
    expect(productTrafficSchedule(new Date("2027-01-01T07:59:00+08:00"), "08:00")?.due).toBe(false);
    expect(productTrafficSchedule(new Date("2027-01-01T08:00:00+08:00"), "08:00")).toMatchObject({
      dateUs: "2026-12-30", due: true,
    });
    expect(productTrafficSchedule(new Date("2026-07-02T15:01:00+08:00"), "08:00")?.due).toBe(false);
    expect(productTrafficSchedule(new Date("2026-12-02T15:01:00+08:00"), "08:00")?.due).toBe(true);
    expect(productTrafficSchedule(new Date(), "off")).toBeNull();
    expect(productTrafficSchedule(new Date(), "25:00")).toBeNull();
  });

  test("does not recommend delisting on incomplete or stale data, even at T+21 or with a red line", () => {
    for (const input of [{ impressions1d: null }, { addToCart7d: null }, { pendingReason: "日期过期" }, { ctr7dPct: 90 }]) {
      expect(diagnoseProductDailySop({
        ...baseSopInput, daysOnline: 21, units14d: 1, estimatedNetProfitCny14d: -5, ...input,
      }).tag).toBe("pending");
    }
  });

  test("classifies cold_start for items online < 7 days with 0 sales", () => {
    const res = diagnoseProductDailySop({ ...baseSopInput, daysOnline: 5 });
    expect(res.tag).toBe("cold_start");
    expect(res.sizeStockout).toBe(false);
  });

  test("classifies all t7_rescue sub-diagnoses based on traffic funnel thresholds", () => {
    expect(diagnoseProductDailySop({ ...baseSopInput, daysOnline: 7, clicks7d: null }).subReason).toBe(
      "近7天流量缺失或异常",
    );
    expect(
      diagnoseProductDailySop({
        ...baseSopInput,
        daysOnline: 8,
        impressions7d: 80,
        clicks7d: 2,
        ctr7dPct: 2.5,
        addToCart7d: 0,
      }).subReason,
    ).toBe("曝光不足100·改词/查类目");
    expect(
      diagnoseProductDailySop({
        ...baseSopInput,
        daysOnline: 9,
        impressions7d: 350,
        clicks7d: 4,
        ctr7dPct: 1.14,
        addToCart7d: 0,
      }).subReason,
    ).toBe("高曝低点·换首图/首段钩子");
    expect(
      diagnoseProductDailySop({
        ...baseSopInput,
        daysOnline: 10,
        impressions7d: 300,
        clicks7d: 22,
        ctr7dPct: 7.3,
        addToCart7d: 1,
      }).subReason,
    ).toBe("有流无单·核价/查断码");
    expect(
      diagnoseProductDailySop({
        ...baseSopInput,
        daysOnline: 11,
        impressions7d: 150,
        clicks7d: 5,
        ctr7dPct: 3.3,
        addToCart7d: 0,
      }).subReason,
    ).toBe("低流待优");
  });

  test("handles t14_watch exception (< T+21) and mandatory t14_delist at T+21", () => {
    const watch = diagnoseProductDailySop({
      ...baseSopInput,
      daysOnline: 16,
      impressions7d: 400,
      clicks7d: 14,
      ctr7dPct: 3.5,
      addToCart7d: 6,
    });
    expect(watch.tag).toBe("t14_watch");

    const delistAt21 = diagnoseProductDailySop({
      ...baseSopInput,
      daysOnline: 21,
      impressions7d: 400,
      clicks7d: 14,
      ctr7dPct: 3.5,
      addToCart7d: 6,
    });
    expect(delistAt21.tag).toBe("t14_delist");
    expect(delistAt21.subReason).toBe("在架满21天，近14天0单");
  });

  test("forces t14_delist on high after-sale rate (>25%) or negative profit red lines", () => {
    const highReturn = diagnoseProductDailySop({
      ...baseSopInput,
      daysOnline: 10,
      units14d: 6,
      returnCount14d: 2,
      afterSaleRatePct: 33.3,
      estimatedNetProfitCny14d: 50,
    });
    expect(highReturn.tag).toBe("t14_delist");
    expect(highReturn.triggeredRedLines).toContain("高退货红线(>25%)");

    const negProfit = diagnoseProductDailySop({
      ...baseSopInput,
      daysOnline: 10,
      units14d: 5,
      returnCount14d: 0,
      afterSaleRatePct: 0,
      estimatedNetProfitCny14d: -12.5,
    });
    expect(negProfit.tag).toBe("t14_delist");
    expect(negProfit.triggeredRedLines).toContain("负毛利红线(净利<0)");
  });

  test("classifies potential (>=5 units or >=3 consecutive sale days), active (1-4 units), and independent sizeStockout", () => {
    const byUnits = diagnoseProductDailySop({
      ...baseSopInput,
      daysOnline: 5,
      units14d: 5,
      estimatedNetProfitCny14d: 120,
      outOfStockSizes: ["CN37", "CN38"],
    });
    expect(byUnits.tag).toBe("potential");
    expect(byUnits.sizeStockout).toBe(true);

    const byStreak = diagnoseProductDailySop({
      ...baseSopInput,
      daysOnline: 6,
      units14d: 3,
      consecutiveSaleDays: 3,
      estimatedNetProfitCny14d: 30,
    });
    expect(byStreak.tag).toBe("potential");

    const active = diagnoseProductDailySop({
      ...baseSopInput,
      daysOnline: 12,
      units14d: 2,
      estimatedNetProfitCny14d: 18,
    });
    expect(active.tag).toBe("active");
  });

  test("schedules daily product catalog sync at Beijing 07:10 (UTC 23:10)", () => {
    const before = new Date("2026-12-29T23:05:00.000Z"); // Beijing 07:05
    expect(new Date(latestProductCatalogSyncSlot(before)).toISOString()).toBe(
      "2026-12-28T23:10:00.000Z",
    );
    expect(nextProductCatalogSyncAt(before)).toBe("2026-12-29T23:10:00.000Z");

    const exact = new Date("2026-12-29T23:10:05.000Z"); // Beijing 07:10:05
    expect(new Date(latestProductCatalogSyncSlot(exact)).toISOString()).toBe(
      "2026-12-29T23:10:00.000Z",
    );
  });
});

describe("product daily persistence, non-destructive merges, and HTTP routes", () => {
  let mediaDir = "";
  let dbHandle: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;

  beforeAll(async () => {
    mediaDir = await mkdtemp(join(tmpdir(), "eca-product-daily-"));
    dbHandle = await createIsolatedTestDatabase("eca_prod_daily_test");
  });

  afterAll(async () => {
    await dbHandle?.cleanup();
    if (mediaDir) {
      await rm(mediaDir, { recursive: true, force: true });
    }
  });

  test("OpenAPI refresh never overwrites existing traffic columns, and traffic backfill preserves OpenAPI columns", async () => {
    const settlementDb = createSchemaDatabase(dbHandle.ctx.pool, "settlement");
    const now = new Date("2026-12-29T23:15:00.000Z");

    await replaceStoreOnlineProducts(
      settlementDb,
      { storeId: "store-a", storeName: "鞋05" },
      [
        {
          spu: "SPU-A",
          skc: "SKC-A",
          productCode: "PA-001",
          title: "Loafers",
          imageUrl: "https://img.example.com/a.jpg",
          categoryId: "1751",
          color: "Black",
          shelfStatus: "online",
          firstShelfTime: "2026-12-18T00:00:00.000Z",
          skus: [],
          minCostUsd: 15,
          totalInventory: 30,
          regularSizeCount: 5,
          inStockRegularSizeCount: 4,
          outOfStockSizes: ["CN39"],
        },
      ],
      { failedSpuCount: 0, now },
    );

    // 1. Write traffic metrics first (via Ziniao worker completion)
    await upsertDailyProductTrafficMetrics(settlementDb, {
      dateUs: "2026-12-28",
      storeId: "store-a",
      storeName: "鞋05",
      items: [
        {
          skc: "SKC-A",
          spu: "SPU-A",
          productCode: "PA-001",
          impressions1d: 291,
          clicks1d: 10,
          ctr1dPct: 3.44,
          addToCart1d: 2,
          visitors1d: 10,
          impressions7d: 1162,
          clicks7d: 46,
          ctr7dPct: 3.96,
          addToCart7d: 8,
          visitors7d: 46,
        },
      ],
      now,
    });

    // 2. Refresh OpenAPI snapshot metrics for the same day
    await upsertDailyProductOpenApiMetrics(
      settlementDb,
      [
        {
          dateUs: "2026-12-28",
          storeId: "store-a",
          skc: "SKC-A",
          storeName: "鞋05",
          spu: "SPU-A",
          productCode: "PA-001",
          daysOnline: 10,
          orders1d: 0,
          units1d: 0,
          orders7d: 0,
          units7d: 0,
          orders14d: 0,
          units14d: 0,
          consecutiveSaleDays: 0,
          netIncomeUsd14d: 0,
          returnCount14d: 0,
          afterSaleRatePct: 0,
          estimatedNetProfitCny14d: null,
          totalInventory: 28,
          regularSizeCount: 5,
          inStockRegularSizeCount: 3,
          outOfStockSizes: ["CN38", "CN39"],
        },
      ],
      new Date("2026-12-29T23:20:00.000Z"),
    );

    const rows = await listDailyProductMetrics(settlementDb, {
      dateUs: "2026-12-28",
      storeId: "store-a",
    });
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    // OpenAPI fields updated
    expect(row.daysOnline).toBe(10);
    expect(row.totalInventory).toBe(28);
    expect(row.outOfStockSizes).toEqual(["CN38", "CN39"]);
    // Traffic fields completely preserved!
    expect(row.impressions1d).toBe(291);
    expect(row.clicks1d).toBe(10);
    expect(row.ctr1dPct).toBe(3.44);
    expect(row.addToCart1d).toBe(2);
    expect(row.impressions7d).toBe(1162);
    expect(row.ctr7dPct).toBe(3.96);
    expect(row.addToCart7d).toBe(8);
    expect(row.trafficSyncedAt).toBe(now.toISOString());

    // 3. Re-run traffic backfill via worker job completion handler -> preserves OpenAPI columns
    const summary = await dispatchWorkerJobCompletion(
      { settlementDb },
      {
        id: "00000000-0000-4000-8000-000000000099",
        type: "store.product_analytics",
        capability: "ziniao",
        status: "succeeded",
        payload: { storeId: "store-a", storeName: "鞋05" },
        result: null,
        checkpoint: null,
        workerId: "w1",
        leaseExpiresAt: null,
        attempts: 1,
        maxAttempts: 3,
        errorCode: null,
        errorDetail: null,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      },
      {
        storeId: "store-a",
        storeName: "鞋05",
        dateUs: "2026-12-28",
        items: [
          {
            skc: "SKC-A",
            impressions1d: 310,
            clicks1d: 12,
            ctr1dPct: 3.87,
            addToCart1d: 3,
            visitors1d: 12,
            impressions7d: 1200,
            clicks7d: 48,
            ctr7dPct: 4,
            addToCart7d: 9,
            visitors7d: 48,
          },
        ],
      },
      new Date("2026-12-29T23:25:00.000Z"),
    );
    expect(summary).toEqual({
      handled: true,
      domain: "settlement",
      action: "product_analytics_synced",
    });

    const afterBackfill = (
      await listDailyProductMetrics(settlementDb, { dateUs: "2026-12-28", storeId: "store-a" })
    )[0]!;
    expect(afterBackfill.totalInventory).toBe(28);
    expect(afterBackfill.daysOnline).toBe(10);
    expect(afterBackfill.impressions1d).toBe(310);
    expect(afterBackfill.impressions7d).toBe(1200);
  });

  test("serves report, CSV export, and deduplicates queued traffic sync jobs", async () => {
    const database = createSchemaDatabase(dbHandle.ctx.pool, "settlement");
    const store = { storeId: "store-a", storeName: "鞋05" };
    const now = new Date("2026-12-29T23:25:00.000Z");
    const catalog = await createProductCatalogSyncRun(database, store, "scheduled", now);
    await finishProductCatalogSyncRun(database, catalog.runId, "completed", { skcCount: 1, spuCount: 1, failedSpuCount: 0 }, now);
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      internalApiToken: "test-token",
      mediaDir,
      settlementSelectionPricingPort: { listSelectionPricing: async () => [] },
      settlementStoreCommercePort: {
        listStores: async () => [
          {
            storeId: "store-a",
            storeName: "鞋05",
            connectionStatus: "connected",
            openApiReady: true,
            ziniaoExternalStoreId: "27901406274756",
            ziniaoExternalStoreName: "鞋05(包包测试)",
          },
          {
            storeId: "store-b",
            storeName: "无紫鸟店铺",
            connectionStatus: "connected",
            openApiReady: true,
          },
        ],
        readOrders: async () => ({ items: [] }),
        readReturns: async () => ({ items: [] }),
        readOnlineProductCatalog: async () => ({
          scannedAt: "2026-12-29T23:15:00.000Z",
          expectedSpuCount: 1,
          scannedSpuCount: 1,
          failedSpuCount: 0,
          items: [],
        }),
      },
      now: () => new Date("2026-12-29T23:15:00.000Z"),
    });

    const unverified = await app.request("/api/settlement/reports/product-daily");
    expect(await unverified.json()).toMatchObject({
      items: [{ units14d: null, diagnosis: { tag: "pending" } }],
    });
    const orders = await createOrderSyncRun(database, store, "scheduled", now);
    await finishOrderSyncRun(database, orders.runId, "completed", { orderCount: 0, returnCount: 0 }, now);
    const reportRes = await app.request("/api/settlement/reports/product-daily?dateUs=2026-12-28");
    expect(reportRes.status).toBe(200);
    const reportBody = (await reportRes.json()) as {
      dateUs: string;
      summary: { totalOnlineSkcs: number; t7RescueCount: number; sizeStockoutCount: number; trafficCoveredSkcs: number };
      items: Array<{ skc: string; diagnosis: { tag: string; subReason: string } }>;
    };
    expect(reportBody.dateUs).toBe("2026-12-28");
    expect(reportBody.summary.totalOnlineSkcs).toBe(1);
    expect(reportBody.summary.t7RescueCount).toBe(1);
    expect(reportBody.summary.sizeStockoutCount).toBe(1);
    expect(reportBody.summary.trafficCoveredSkcs).toBe(1);
    expect(reportBody.items[0]?.diagnosis.subReason).toBe("有流无单·核价/查断码");

    const csvRes = await app.request("/api/settlement/reports/product-daily/export?dateUs=2026-12-28");
    expect(csvRes.status).toBe(200);
    const csvBytes = new Uint8Array(await csvRes.arrayBuffer());
    expect([csvBytes[0], csvBytes[1], csvBytes[2]]).toEqual([0xef, 0xbb, 0xbf]);
    const csvText = new TextDecoder("utf-8").decode(csvBytes);
    expect(csvText).toContain("SKC-A");
    expect(csvText).toContain("T+7 待抢救");

    for (const view of ["t7_rescue", "t14_delist", "size_stockout", "t14_watch"]) {
      const csv = await app.request(`/api/settlement/reports/product-daily/export?view=${view}&storeId=store-a&q=SKC-A`);
      expect((await csv.text()).includes("SKC-A")).toBe(view === "t7_rescue" || view === "size_stockout");
    }
    const stale = await app.request("/api/settlement/reports/product-daily?dateUs=2026-12-29");
    expect(await stale.json()).toMatchObject({
      items: [{ impressions7d: null, trafficDateUs: null, diagnosis: { tag: "pending", sizeStockout: false } }],
    });
    const traffic1 = await app.request("/api/settlement/reports/product-daily/traffic-sync", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(traffic1.status).toBe(202);
    const body1 = (await traffic1.json()) as {
      jobs: Array<{ storeId: string; jobId: string; reused: boolean }>;
      skippedStores: Array<{ storeId: string }>;
    };
    expect(body1.jobs).toHaveLength(1);
    expect(body1.jobs[0]?.storeId).toBe("store-a");
    expect(body1.jobs[0]?.reused).toBe(false);
    expect(body1.skippedStores).toEqual([]);

    // Re-triggering while queued reuses the same job instead of duplicating
    const traffic2 = await app.request("/api/settlement/reports/product-daily/traffic-sync", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(traffic2.status).toBe(202);
    const body2 = (await traffic2.json()) as {
      jobs: Array<{ storeId: string; jobId: string; reused: boolean }>;
    };
    expect(body2.jobs[0]?.reused).toBe(true);
    expect(body2.jobs[0]?.jobId).toBe(body1.jobs[0]?.jobId);

    const statusesRes = await app.request("/api/settlement/reports/product-daily/traffic-statuses");
    expect(statusesRes.status).toBe(200);
    const statusesBody = (await statusesRes.json()) as {
      statuses: Array<{ storeId: string; status: string }>;
    };
    expect(statusesBody.statuses[0]).toMatchObject({ storeId: "store-a", status: "queued" });

    const workerPost = (path: string, body: Record<string, unknown>) => app.request(`/api/worker/jobs/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-internal-token": "test-token" },
      body: JSON.stringify({ workerId: "test-worker", ...body }),
    });
    const claim = await workerPost("claim", { capabilities: ["ziniao"] });
    expect(claim.status).toBe(200);
    const complete = (dateUs: string) => workerPost(`${body1.jobs[0]!.jobId}/complete`, { result: {
      dateUs, storeId: "store-a", externalStoreId: "27901406274756",
      period7dStart: "2026-12-22", period7dEnd: dateUs, siteUsed: "shein-us",
      totalSkcs: 1, items: [{ skc: "SKC-A", impressions7d: 99 }],
    } });
    expect((await complete("2026-12-27")).status).toBe(422);
    expect(await listDailyProductMetrics(database, { dateUs: "2026-12-27" })).toHaveLength(0);
    expect((await complete("2026-12-28")).status).toBe(200);
    expect((await listDailyProductMetrics(database, { dateUs: "2026-12-28" }))[0]?.impressions7d).toBe(99);
  });

  test("deduplicates seven stores per date under concurrent ticks and isolates auth pauses and failures", async () => {
    const stores = Array.from({ length: 7 }, (_, i) => ({
      storeId: `s${i}`, storeName: `Store ${i}`, ziniaoExternalStoreId: `z${i}`, connectionStatus: "needs_login",
    }));
    const source = { listStores: async () => stores };
    const db = dbHandle.ctx.db;
    const now = new Date("2026-12-31T08:05:00+08:00");
    await Promise.all([tickProductTraffic(db, source, now), tickProductTraffic(db, source, now)]);
    const counts = () => dbHandle.ctx.pool.query("SELECT id FROM platform.jobs WHERE payload->>'dateUs' = '2026-12-29'");
    expect((await counts()).rowCount).toBe(7);
    await dbHandle.ctx.pool.query(`UPDATE platform.jobs SET status = CASE payload->>'storeId'
      WHEN 's0' THEN 'paused_auth' WHEN 's1' THEN 'failed' ELSE 'succeeded' END
      WHERE payload->>'dateUs' = '2026-12-29'`);
    expect(await tickProductTraffic(db, source, now)).toBe(false);
    expect((await counts()).rowCount).toBe(7);
    const retry = await dispatchProductTraffic(db, stores, "2026-12-29", "manual");
    expect(retry.jobs.filter((job) => !job.reused)).toHaveLength(1);
    expect(retry.jobs[0]).toMatchObject({ storeId: "s0", status: "queued", reused: true });
    expect((await counts()).rowCount).toBe(8);
    const result = await dispatchProductTraffic(db, [{ ...stores[0]!, connectionRecoveryActive: true }, ...stores.slice(1)], "2026-12-30", "scheduled");
    expect(result.jobs).toHaveLength(6);
    expect(result.skippedStores).toHaveLength(1);
  });
});
