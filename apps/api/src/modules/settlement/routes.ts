import { desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { AppDatabase } from "../../db/pool.js";
import type { SchemaDatabase } from "../../db/schema-db.js";
import { platformJobs } from "../../db/schema/platform.js";
import { enqueueJob } from "../../jobs/queue.js";
import { SettlementRequestError } from "./errors.js";
import { parseForwarderLedgerRows, requireForwarderLedger } from "./forwarder-ledger.js";
import { parseOfficialOrderRows } from "./official-orders.js";
import { buildOrderProfitReport } from "./order-profit.js";
import { buildOrderSummaryAnalytics } from "./order-summary-analytics.js";
import {
  buildOrderSummaryReport,
  serializeOrderSummaryCsv,
  type ReturnCaseWithItems,
} from "./order-summary-report.js";
import { createOrderSyncController } from "./order-sync.js";
import {
  nextOrderSyncAt,
  nextProductCatalogSyncAt,
  shiftUsDateKey,
} from "./order-sync-schedule.js";
import type {
  SelectionPricing,
  SettlementSelectionPricingPort,
  SettlementStoreCommercePort,
} from "./ports.js";
import {
  buildProductDailyReport,
  serializeProductDailyCsv,
} from "./product-daily-report.js";
import {
  listAvailableMetricDates,
  listDailyProductMetrics,
  listLatestTrafficMetricsByStoreSkc,
  listProductCatalogSyncStatuses,
  listStoreOnlineProducts,
} from "./product-daily-store.js";
import { createProductCatalogSyncController } from "./product-daily-sync.js";
import {
  contentDigest,
  importForwarderReceipts,
  importOfficialOrderLines,
  listForwarderReceipts,
  listOfficialOrderLines,
  listOrderSyncRuns,
  listOrderSyncStatuses,
  listReturnCases,
  listSettlementImports,
} from "./store.js";
import { readFirstWorksheetRows } from "./xlsx.js";

const MAXIMUM_UPLOAD_BYTES = 20 * 1024 * 1024;

export interface SettlementRoutesOptions {
  database: SchemaDatabase;
  appDb?: AppDatabase;
  selectionPricingPort: SettlementSelectionPricingPort;
  storeCommercePort?: SettlementStoreCommercePort;
  now?: () => Date;
}

export interface ProductTrafficJobStatus {
  storeId: string;
  storeName: string;
  externalStoreId: string;
  jobId: string;
  status: string;
  errorCode: string | null;
  errorDetail: string | null;
  checkpointReason: string | null;
  collectedSkcCount: number | null;
  dateUs: string | null;
  updatedAt: string;
}

async function listLatestProductTrafficStatuses(
  appDb: AppDatabase | undefined,
): Promise<ProductTrafficJobStatus[]> {
  if (!appDb) return [];
  const rows = await appDb
    .select()
    .from(platformJobs)
    .where(eq(platformJobs.type, "store.product_analytics"))
    .orderBy(desc(platformJobs.updatedAt))
    .limit(100);
  const byStore = new Map<string, ProductTrafficJobStatus>();
  for (const row of rows) {
    const payload = row.payload ?? {};
    const storeId = typeof payload.storeId === "string" ? payload.storeId.trim() : "";
    if (!storeId || byStore.has(storeId)) continue;
    const result = row.result ?? {};
    const checkpoint = row.checkpoint;
    const checkpointMeta =
      checkpoint && typeof checkpoint === "object"
        ? (checkpoint as Record<string, unknown>)
        : {};
    byStore.set(storeId, {
      storeId,
      storeName: typeof payload.storeName === "string" ? payload.storeName : storeId,
      externalStoreId: typeof payload.externalStoreId === "string" ? payload.externalStoreId : "",
      jobId: row.id,
      status: row.status,
      errorCode: row.errorCode,
      errorDetail: row.errorDetail,
      checkpointReason: typeof checkpointMeta.reason === "string" ? checkpointMeta.reason : null,
      collectedSkcCount:
        typeof result.totalSkcs === "number" && Number.isFinite(result.totalSkcs)
          ? result.totalSkcs
          : Array.isArray(result.items)
            ? result.items.length
            : null,
      dateUs: typeof result.dateUs === "string" ? result.dateUs : null,
      updatedAt: row.updatedAt.toISOString(),
    });
  }
  return [...byStore.values()].sort((a, b) => a.storeName.localeCompare(b.storeName));
}

export function createSettlementModule(options: SettlementRoutesOptions) {
  const { database, appDb, selectionPricingPort, storeCommercePort } = options;
  const now = options.now ?? (() => new Date());
  const orderSync = storeCommercePort
    ? createOrderSyncController(database, storeCommercePort, now)
    : undefined;
  const productCatalogSync = storeCommercePort
    ? createProductCatalogSyncController(database, storeCommercePort, selectionPricingPort, now)
    : undefined;

  const router = new Hono()
    .get("/imports", async (c) => {
      const items = await listSettlementImports(database, 100);
      return c.json({ items }, 200);
    })
    .get("/order-sync-statuses", async (c) => {
      const items = await listOrderSyncStatuses(database);
      return c.json({ items }, 200);
    })
    .get("/order-sync-runs", async (c) => {
      const items = await listOrderSyncRuns(database);
      return c.json({ items }, 200);
    })
    .post("/order-sync-runs", async (c) => {
      if (!orderSync) {
        throw new SettlementRequestError("sync_unavailable", "店铺订单同步未配置。", 409);
      }
      let body: Record<string, unknown>;
      try {
        const parsed: unknown = await c.req.json();
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new SettlementRequestError("invalid_request", "Provide a JSON object.", 400);
        }
        body = parsed as Record<string, unknown>;
      } catch (error) {
        if (error instanceof SettlementRequestError) throw error;
        throw new SettlementRequestError("invalid_request", "Provide valid JSON.", 400);
      }

      if (typeof body.storeId !== "string" || !body.storeId.trim()) {
        throw new SettlementRequestError("invalid_request", "请选择要同步的店铺。", 400);
      }
      try {
        const created = await orderSync.trigger(body.storeId.trim());
        return c.json(created, created.reused ? 200 : 202);
      } catch (error) {
        if (error instanceof SettlementRequestError) throw error;
        throw new SettlementRequestError(
          "sync_unavailable",
          error instanceof Error ? error.message : "无法创建同步任务。",
          409,
        );
      }
    })
    .post("/order-sync-runs/all", async (c) => {
      if (!orderSync) {
        throw new SettlementRequestError("sync_unavailable", "店铺订单同步未配置。", 409);
      }
      try {
        const runs = await orderSync.triggerAll();
        return c.json({ runs }, 202);
      } catch (error) {
        if (error instanceof SettlementRequestError) throw error;
        throw new SettlementRequestError(
          "sync_unavailable",
          error instanceof Error ? error.message : "无法触发全店同步。",
          409,
        );
      }
    })
    .get("/reports/order-summary", async (c) => {
      const current = now();
      const [officialLines, returnCases, selections, syncStatuses, knownStores] = await Promise.all([
        listOfficialOrderLines(database),
        listReturnCases(database) as Promise<ReturnCaseWithItems[]>,
        selectionPricingPort.listSelectionPricing().catch(() => [] as SelectionPricing[]),
        listOrderSyncStatuses(database) as Promise<
          Array<{
            storeId: string;
            storeName: string;
            status: string;
            lastSuccessAt: string | null;
            nextSyncAt: string;
            lastError: string | null;
            updatedAt: string;
          }>
        >,
        storeCommercePort
          ? storeCommercePort
              .listStores()
              .then((list) => list.map((s) => ({ storeId: s.storeId, storeName: s.storeName })))
              .catch(() => [])
          : Promise.resolve([]),
      ]);

      const pageParam = c.req.query("page");
      const pageSizeParam = c.req.query("pageSize");
      const report = buildOrderSummaryReport({
        officialLines,
        returnCases,
        selections,
        knownStores,
        filter: {
          ...(c.req.query("month") ? { month: c.req.query("month")! } : {}),
          ...(c.req.query("productCode") ? { productCode: c.req.query("productCode")! } : {}),
          ...(c.req.query("orderNumber") ? { orderNumber: c.req.query("orderNumber")! } : {}),
          ...(c.req.query("storeId") ? { storeId: c.req.query("storeId")! } : {}),
          ...(c.req.query("orderDateFrom") ? { orderDateFrom: c.req.query("orderDateFrom")! } : {}),
          ...(c.req.query("orderDateTo") ? { orderDateTo: c.req.query("orderDateTo")! } : {}),
          ...(c.req.query("afterSaleDateFrom") ? { afterSaleDateFrom: c.req.query("afterSaleDateFrom")! } : {}),
          ...(c.req.query("afterSaleDateTo") ? { afterSaleDateTo: c.req.query("afterSaleDateTo")! } : {}),
          ...(pageParam ? { page: Number(pageParam) } : {}),
          ...(pageSizeParam ? { pageSize: Number(pageSizeParam) } : {}),
        },
        now: current,
      });

      const lastSuccessAt = syncStatuses
        .map((item) => item.lastSuccessAt)
        .filter((value): value is string => Boolean(value))
        .sort((a, b) => b.localeCompare(a))[0] ?? null;
      const syncingCount = syncStatuses.filter(
        (item) => item.status === "queued" || item.status === "running",
      ).length;

      return c.json(
        {
          ...report,
          syncMeta: {
            lastSuccessAt,
            nextSyncAt: nextOrderSyncAt(current),
            syncingCount,
            statuses: syncStatuses,
          },
        },
        200,
      );
    })
    .get("/reports/order-summary/export", async (c) => {
      const current = now();
      const [officialLines, returnCases, selections] = await Promise.all([
        listOfficialOrderLines(database),
        listReturnCases(database) as Promise<ReturnCaseWithItems[]>,
        selectionPricingPort.listSelectionPricing().catch(() => [] as SelectionPricing[]),
      ]);

      const report = buildOrderSummaryReport({
        officialLines,
        returnCases,
        selections,
        filter: {
          ...(c.req.query("month") ? { month: c.req.query("month")! } : {}),
          ...(c.req.query("productCode") ? { productCode: c.req.query("productCode")! } : {}),
          ...(c.req.query("orderNumber") ? { orderNumber: c.req.query("orderNumber")! } : {}),
          ...(c.req.query("storeId") ? { storeId: c.req.query("storeId")! } : {}),
          ...(c.req.query("orderDateFrom") ? { orderDateFrom: c.req.query("orderDateFrom")! } : {}),
          ...(c.req.query("orderDateTo") ? { orderDateTo: c.req.query("orderDateTo")! } : {}),
          ...(c.req.query("afterSaleDateFrom") ? { afterSaleDateFrom: c.req.query("afterSaleDateFrom")! } : {}),
          ...(c.req.query("afterSaleDateTo") ? { afterSaleDateTo: c.req.query("afterSaleDateTo")! } : {}),
          page: 1,
          pageSize: 500,
        },
        now: current,
      });

      // 当筛选结果超过 500 行时，重新不分页拉全量行导出
      let allRows = report.items;
      if (report.total > report.items.length) {
        const fullRows: typeof report.items = [];
        const totalPages = Math.ceil(report.total / 500);
        for (let p = 1; p <= totalPages; p += 1) {
          const pageReport = buildOrderSummaryReport({
            officialLines,
            returnCases,
            selections,
            filter: {
              ...(c.req.query("month") ? { month: c.req.query("month")! } : {}),
              ...(c.req.query("productCode") ? { productCode: c.req.query("productCode")! } : {}),
              ...(c.req.query("orderNumber") ? { orderNumber: c.req.query("orderNumber")! } : {}),
              ...(c.req.query("storeId") ? { storeId: c.req.query("storeId")! } : {}),
              ...(c.req.query("orderDateFrom") ? { orderDateFrom: c.req.query("orderDateFrom")! } : {}),
              ...(c.req.query("orderDateTo") ? { orderDateTo: c.req.query("orderDateTo")! } : {}),
              ...(c.req.query("afterSaleDateFrom") ? { afterSaleDateFrom: c.req.query("afterSaleDateFrom")! } : {}),
              ...(c.req.query("afterSaleDateTo") ? { afterSaleDateTo: c.req.query("afterSaleDateTo")! } : {}),
              page: p,
              pageSize: 500,
            },
            now: current,
          });
          fullRows.push(...pageReport.items);
        }
        allRows = fullRows;
      }

      const csv = serializeOrderSummaryCsv(allRows);
      const fileName = `order-summary-${report.month}.csv`;
      return new Response(csv, {
        status: 200,
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="${fileName}"`,
          "cache-control": "no-store",
        },
      });
    })
    .get("/reports/order-summary/analytics", async (c) => {
      const current = now();
      const [officialLines, returnCases, selections, receipts, syncStatuses, knownStores] = await Promise.all([
        listOfficialOrderLines(database),
        listReturnCases(database) as Promise<ReturnCaseWithItems[]>,
        selectionPricingPort.listSelectionPricing().catch(() => [] as SelectionPricing[]),
        listForwarderReceipts(database),
        listOrderSyncStatuses(database) as Promise<
          Array<{
            storeId: string;
            storeName: string;
            status: string;
            lastSuccessAt: string | null;
            nextSyncAt: string;
            lastError: string | null;
            updatedAt: string;
          }>
        >,
        storeCommercePort
          ? storeCommercePort
              .listStores()
              .then((list) => list.map((s) => ({ storeId: s.storeId, storeName: s.storeName })))
              .catch(() => [])
          : Promise.resolve([]),
      ]);

      const readNumParam = (name: string): number | undefined => {
        const raw = c.req.query(name);
        if (raw === undefined || raw.trim() === "") return undefined;
        const parsed = Number(raw);
        return Number.isFinite(parsed) ? parsed : undefined;
      };

      const pseudoMinLines = readNumParam("pseudoMinLines");
      const pseudoAfterSalePct = readNumParam("pseudoAfterSalePct");
      const overdueDays = readNumParam("overdueDays");
      const expandMinLines = readNumParam("expandMinLines");
      const expandMaxAfterSalePct = readNumParam("expandMaxAfterSalePct");

      const analytics = buildOrderSummaryAnalytics({
        officialLines,
        returnCases,
        selections,
        receipts,
        knownStores,
        filter: {
          ...(c.req.query("month") ? { month: c.req.query("month")! } : {}),
          ...(c.req.query("productCode") ? { productCode: c.req.query("productCode")! } : {}),
          ...(c.req.query("orderNumber") ? { orderNumber: c.req.query("orderNumber")! } : {}),
          ...(c.req.query("storeId") ? { storeId: c.req.query("storeId")! } : {}),
          ...(c.req.query("orderDateFrom") ? { orderDateFrom: c.req.query("orderDateFrom")! } : {}),
          ...(c.req.query("orderDateTo") ? { orderDateTo: c.req.query("orderDateTo")! } : {}),
          ...(c.req.query("afterSaleDateFrom") ? { afterSaleDateFrom: c.req.query("afterSaleDateFrom")! } : {}),
          ...(c.req.query("afterSaleDateTo") ? { afterSaleDateTo: c.req.query("afterSaleDateTo")! } : {}),
        },
        thresholds: {
          ...(pseudoMinLines !== undefined ? { pseudoBestSellerMinLines: pseudoMinLines } : {}),
          ...(pseudoAfterSalePct !== undefined ? { pseudoBestSellerAfterSaleRatePct: pseudoAfterSalePct } : {}),
          ...(overdueDays !== undefined ? { overdueUnsignedDays: overdueDays } : {}),
          ...(expandMinLines !== undefined ? { expansionMinValidLines: expandMinLines } : {}),
          ...(expandMaxAfterSalePct !== undefined ? { expansionMaxAfterSaleRatePct: expandMaxAfterSalePct } : {}),
        },
        now: current,
      });

      const lastSuccessAt = syncStatuses
        .map((item) => item.lastSuccessAt)
        .filter((value): value is string => Boolean(value))
        .sort((a, b) => b.localeCompare(a))[0] ?? null;
      const syncingCount = syncStatuses.filter(
        (item) => item.status === "queued" || item.status === "running",
      ).length;

      return c.json(
        {
          ...analytics,
          syncMeta: {
            lastSuccessAt,
            nextSyncAt: nextOrderSyncAt(current),
            syncingCount,
            statuses: syncStatuses,
          },
        },
        200,
      );
    })
    .get("/reports/product-daily", async (c) => {
      const current = now();
      const dateUsQuery = c.req.query("dateUs")?.trim();
      const storeIdQuery = c.req.query("storeId")?.trim();
      const viewQuery = c.req.query("view")?.trim();
      const qQuery = c.req.query("q")?.trim();
      const pageParam = c.req.query("page");
      const pageSizeParam = c.req.query("pageSize");

      const [
        availableDates,
        onlineProducts,
        officialLines,
        returnCases,
        receipts,
        selections,
        catalogSyncStatuses,
        knownStores,
        trafficStatuses,
      ] = await Promise.all([
        listAvailableMetricDates(database, 30),
        listStoreOnlineProducts(database, storeIdQuery ? { storeId: storeIdQuery } : {}),
        listOfficialOrderLines(database),
        listReturnCases(database) as Promise<ReturnCaseWithItems[]>,
        listForwarderReceipts(database),
        selectionPricingPort.listSelectionPricing().catch(() => [] as SelectionPricing[]),
        listProductCatalogSyncStatuses(database),
        storeCommercePort
          ? storeCommercePort
              .listStores()
              .then((list) =>
                list.map((s) => ({
                  storeId: s.storeId,
                  storeName: s.storeName,
                  openApiReady: s.openApiReady ?? s.connectionStatus === "connected",
                  hasZiniaoBinding: Boolean(s.ziniaoExternalStoreId),
                })),
              )
              .catch(() => [])
          : Promise.resolve([]),
        listLatestProductTrafficStatuses(appDb),
      ]);

      const anchorDateUs =
        dateUsQuery && /^\d{4}-\d{2}-\d{2}$/.test(dateUsQuery)
          ? dateUsQuery
          : availableDates[0];

      const [exactDateMetrics, latestTrafficMetrics] = await Promise.all([
        anchorDateUs
          ? listDailyProductMetrics(database, {
              dateUs: anchorDateUs,
              ...(storeIdQuery ? { storeId: storeIdQuery } : {}),
            })
          : Promise.resolve([]),
        anchorDateUs
          ? listLatestTrafficMetricsByStoreSkc(database, {
              minDateUs: shiftUsDateKey(anchorDateUs, -2),
              maxDateUs: anchorDateUs,
              ...(storeIdQuery ? { storeId: storeIdQuery } : {}),
            })
          : Promise.resolve([]),
      ]);

      const report = buildProductDailyReport({
        ...(dateUsQuery ? { dateUs: dateUsQuery } : {}),
        availableDates,
        stores: knownStores,
        onlineProducts,
        exactDateMetrics,
        latestTrafficMetrics,
        officialLines,
        returnCases,
        receipts,
        selections,
        filter: {
          ...(storeIdQuery ? { storeId: storeIdQuery } : {}),
          ...(viewQuery ? { view: viewQuery } : {}),
          ...(qQuery ? { q: qQuery } : {}),
          ...(pageParam ? { page: Number(pageParam) } : {}),
          ...(pageSizeParam ? { pageSize: Number(pageSizeParam) } : {}),
        },
        now: current,
      });

      const lastSuccessAt =
        catalogSyncStatuses
          .map((item) => item.lastSuccessAt)
          .filter((value): value is string => Boolean(value))
          .sort((a, b) => b.localeCompare(a))[0] ?? null;
      const syncingCount = catalogSyncStatuses.filter(
        (item) => item.status === "queued" || item.status === "running",
      ).length;
      const activeTrafficJobCount = trafficStatuses.filter(
        (item) => item.status === "queued" || item.status === "running",
      ).length;

      return c.json(
        {
          ...report,
          catalogSyncMeta: {
            lastSuccessAt,
            nextSyncAt: nextProductCatalogSyncAt(current),
            syncingCount,
            statuses: catalogSyncStatuses,
          },
          trafficSyncMeta: {
            activeCount: activeTrafficJobCount,
            statuses: trafficStatuses,
          },
        },
        200,
      );
    })
    .get("/reports/product-daily/export", async (c) => {
      const current = now();
      const dateUsQuery = c.req.query("dateUs")?.trim();
      const storeIdQuery = c.req.query("storeId")?.trim();
      const viewQuery = c.req.query("view")?.trim();
      const qQuery = c.req.query("q")?.trim();

      const [availableDates, onlineProducts, officialLines, returnCases, receipts, selections] =
        await Promise.all([
          listAvailableMetricDates(database, 30),
          listStoreOnlineProducts(database, storeIdQuery ? { storeId: storeIdQuery } : {}),
          listOfficialOrderLines(database),
          listReturnCases(database) as Promise<ReturnCaseWithItems[]>,
          listForwarderReceipts(database),
          selectionPricingPort.listSelectionPricing().catch(() => [] as SelectionPricing[]),
        ]);

      const anchorDateUs =
        dateUsQuery && /^\d{4}-\d{2}-\d{2}$/.test(dateUsQuery)
          ? dateUsQuery
          : availableDates[0];
      const [exactDateMetrics, latestTrafficMetrics] = await Promise.all([
        anchorDateUs
          ? listDailyProductMetrics(database, {
              dateUs: anchorDateUs,
              ...(storeIdQuery ? { storeId: storeIdQuery } : {}),
            })
          : Promise.resolve([]),
        anchorDateUs
          ? listLatestTrafficMetricsByStoreSkc(database, {
              minDateUs: shiftUsDateKey(anchorDateUs, -2),
              maxDateUs: anchorDateUs,
              ...(storeIdQuery ? { storeId: storeIdQuery } : {}),
            })
          : Promise.resolve([]),
      ]);

      const firstPage = buildProductDailyReport({
        ...(dateUsQuery ? { dateUs: dateUsQuery } : {}),
        availableDates,
        stores: [],
        onlineProducts,
        exactDateMetrics,
        latestTrafficMetrics,
        officialLines,
        returnCases,
        receipts,
        selections,
        filter: {
          ...(storeIdQuery ? { storeId: storeIdQuery } : {}),
          ...(viewQuery ? { view: viewQuery } : {}),
          ...(qQuery ? { q: qQuery } : {}),
          page: 1,
          pageSize: 500,
        },
        now: current,
      });

      const allRows = [...firstPage.items];
      if (firstPage.total > allRows.length) {
        const totalPages = Math.ceil(firstPage.total / 500);
        for (let p = 2; p <= totalPages; p += 1) {
          const next = buildProductDailyReport({
            ...(dateUsQuery ? { dateUs: dateUsQuery } : {}),
            availableDates,
            stores: [],
            onlineProducts,
            exactDateMetrics,
            latestTrafficMetrics,
            officialLines,
            returnCases,
            receipts,
            selections,
            filter: {
              ...(storeIdQuery ? { storeId: storeIdQuery } : {}),
              ...(viewQuery ? { view: viewQuery } : {}),
              ...(qQuery ? { q: qQuery } : {}),
              page: p,
              pageSize: 500,
            },
            now: current,
          });
          allRows.push(...next.items);
        }
      }

      const csv = serializeProductDailyCsv(allRows);
      const fileName = `product-daily-${firstPage.dateUs}.csv`;
      return new Response(csv, {
        status: 200,
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="${fileName}"`,
          "cache-control": "no-store",
        },
      });
    })
    .post("/reports/product-daily/sync", async (c) => {
      if (!productCatalogSync) {
        throw new SettlementRequestError("sync_unavailable", "店铺在架商品同步未配置。", 409);
      }
      const rawBody = await c.req.json().catch(() => ({}));
      const body =
        rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
          ? (rawBody as Record<string, unknown>)
          : {};
      const storeId = typeof body.storeId === "string" ? body.storeId.trim() : "";
      try {
        if (storeId) {
          const created = await productCatalogSync.trigger(storeId);
          return c.json({ runs: [{ storeId, ...created }] }, created.reused ? 200 : 202);
        }
        const runs = await productCatalogSync.triggerAll();
        return c.json({ runs }, 202);
      } catch (error) {
        throw new SettlementRequestError(
          "sync_unavailable",
          error instanceof Error ? error.message : "无法触发在架商品同步。",
          409,
        );
      }
    })
    .post("/reports/product-daily/traffic-sync", async (c) => {
      if (!appDb || !storeCommercePort) {
        throw new SettlementRequestError("sync_unavailable", "紫鸟流量采集队列未配置。", 409);
      }
      const rawBody = await c.req.json().catch(() => ({}));
      const body =
        rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
          ? (rawBody as Record<string, unknown>)
          : {};
      const storeId = typeof body.storeId === "string" ? body.storeId.trim() : "";
      const allStores = await storeCommercePort.listStores();
      const targetStores = storeId
        ? allStores.filter((s) => s.storeId === storeId)
        : allStores.filter((s) => Boolean(s.ziniaoExternalStoreId));

      if (storeId && targetStores.length === 0) {
        throw new SettlementRequestError("not_found", "找不到指定店铺。", 404);
      }

      const activeJobs = await appDb
        .select()
        .from(platformJobs)
        .where(eq(platformJobs.type, "store.product_analytics"))
        .orderBy(desc(platformJobs.createdAt))
        .limit(100);
      const activeByStore = new Map<string, string>();
      for (const job of activeJobs) {
        if (job.status !== "queued" && job.status !== "running") continue;
        const jobStoreId = typeof job.payload?.storeId === "string" ? job.payload.storeId : "";
        if (jobStoreId && !activeByStore.has(jobStoreId)) {
          activeByStore.set(jobStoreId, job.id);
        }
      }

      const jobs: Array<{ storeId: string; storeName: string; jobId: string; status: string; reused: boolean }> = [];
      const skippedStores: Array<{ storeId: string; storeName: string; reason: string }> = [];

      for (const store of targetStores) {
        if (!store.ziniaoExternalStoreId) {
          skippedStores.push({
            storeId: store.storeId,
            storeName: store.storeName,
            reason: "未绑定紫鸟店铺",
          });
          continue;
        }
        const existingJobId = activeByStore.get(store.storeId);
        if (existingJobId) {
          jobs.push({
            storeId: store.storeId,
            storeName: store.storeName,
            jobId: existingJobId,
            status: "queued",
            reused: true,
          });
          continue;
        }
        const job = await enqueueJob(appDb, {
          type: "store.product_analytics",
          capability: "ziniao",
          payload: {
            storeId: store.storeId,
            storeName: store.storeName,
            externalStoreId: store.ziniaoExternalStoreId,
            ...(store.ziniaoExternalStoreName
              ? { externalStoreName: store.ziniaoExternalStoreName }
              : {}),
          },
        });
        jobs.push({
          storeId: store.storeId,
          storeName: store.storeName,
          jobId: job.id,
          status: job.status,
          reused: false,
        });
      }

      return c.json({ jobs, skippedStores }, 202);
    })
    .get("/reports/product-daily/traffic-statuses", async (c) => {
      const statuses = await listLatestProductTrafficStatuses(appDb);
      return c.json({ statuses }, 200);
    })
    .get("/returns", async (c) => {
      const storeId = c.req.query("storeId")?.trim() || undefined;
      const items = await listReturnCases(database, storeId);
      return c.json({ items }, 200);
    })
    .post("/imports/official-orders", async (c) => {
      const bytes = await readUploadBytes(c.req.raw);
      const fileName = readEncodedHeader(c.req.header("x-file-name"), "x-file-name") || "official-orders.xlsx";
      const storeId = readEncodedHeader(c.req.header("x-store-id"), "x-store-id");
      const storeName = readEncodedHeader(c.req.header("x-store-name"), "x-store-name");
      if (!storeId || !storeName) {
        throw new SettlementRequestError(
          "invalid_request",
          "Select the target store before importing official orders.",
          400,
        );
      }
      const lines = parseOfficialOrderRows(readFirstWorksheetRows(bytes));
      if (lines.length === 0) {
        throw new SettlementRequestError(
          "unsupported_file",
          "The order export does not contain any order lines.",
          400,
        );
      }
      const result = await importOfficialOrderLines(
        database,
        { storeId, storeName },
        lines,
        fileName,
        contentDigest(bytes),
        now(),
      );
      return c.json(result, result.idempotent ? 200 : 201);
    })
    .post("/imports/forwarder-ledger", async (c) => {
      const bytes = await readUploadBytes(c.req.raw);
      const fileName = readEncodedHeader(c.req.header("x-file-name"), "x-file-name") || "forwarder-ledger.xlsx";
      const current = now();
      const parsed = requireForwarderLedger(
        parseForwarderLedgerRows(readFirstWorksheetRows(bytes), fileName, current.getFullYear()),
      );
      if (parsed.receipts.length === 0) {
        throw new SettlementRequestError(
          "unsupported_file",
          "The ledger does not contain any received rows.",
          400,
        );
      }
      const result = await importForwarderReceipts(
        database,
        parsed.receipts,
        fileName,
        parsed.receivedLabel,
        contentDigest(bytes, `${parsed.forwarderCode}:${parsed.receivedLabel}`),
        current,
      );
      return c.json(result, result.idempotent ? 200 : 201);
    })
    .get("/order-profits", async (c) => {
      let pricingUnavailable = false;
      const allowMissingPricing = c.req.query("allowMissingPricing") === "true";
      const view = c.req.query("view") ?? "";
      const needsImports = view === "";
      const [selections, officialLines, receipts, imports] = await Promise.all([
        selectionPricingPort.listSelectionPricing().catch(() => {
          if (!allowMissingPricing) {
            throw new SettlementRequestError(
              "selection_service_unavailable",
              "选品服务暂时不可用，无法计算采购成本和收益。",
              502,
            );
          }
          pricingUnavailable = true;
          return [] as SelectionPricing[];
        }),
        listOfficialOrderLines(database),
        listForwarderReceipts(database),
        needsImports ? listSettlementImports(database, 100) : Promise.resolve([]),
      ]);
      const report = buildOrderProfitReport({
        officialLines,
        receipts,
        selections,
        imports,
      });
      const unavailableFlag = pricingUnavailable ? { pricingUnavailable } : {};
      if (view === "summary") {
        return c.json({ summary: report.summary, parameters: report.parameters, ...unavailableFlag }, 200);
      }
      if (view === "overview") {
        return c.json({
          summary: report.summary,
          parameters: report.parameters,
          byReceivedDay: report.byReceivedDay,
          byProductCode: report.byProductCode,
          ...unavailableFlag,
        }, 200);
      }
      if (view === "invalid") {
        return c.json({
          summary: report.summary,
          parameters: report.parameters,
          invalid: report.invalid,
          ...unavailableFlag,
        }, 200);
      }
      if (view === "receipts") {
        const receivedOrders = report.orders.filter((row) => row.received);
        const pageParam = c.req.query("page");
        if (pageParam !== undefined) {
          const paged = paginateOrderRows(receivedOrders, {
            forwarder: true,
            page: pageParam,
            pageSize: c.req.query("pageSize"),
            q: c.req.query("q"),
            receipt: "received",
            sort: c.req.query("sort"),
          });
          return c.json({
            summary: report.summary,
            parameters: report.parameters,
            ...paged,
            ...unavailableFlag,
          }, 200);
        }
        return c.json({
          summary: report.summary,
          parameters: report.parameters,
          orders: receivedOrders,
          ...unavailableFlag,
        }, 200);
      }
      if (view === "official-orders") {
        const pageParam = c.req.query("page");
        if (pageParam !== undefined) {
          const paged = paginateOrderRows(report.orders, {
            forwarder: false,
            page: pageParam,
            pageSize: c.req.query("pageSize"),
            q: c.req.query("q"),
            receipt: c.req.query("receipt"),
            sort: c.req.query("sort"),
          });
          return c.json({
            summary: report.summary,
            parameters: report.parameters,
            ...paged,
            ...unavailableFlag,
          }, 200);
        }
        return c.json({
          summary: report.summary,
          parameters: report.parameters,
          orders: report.orders,
          ...unavailableFlag,
        }, 200);
      }
      return c.json(pricingUnavailable ? { ...report, pricingUnavailable } : report, 200);
    });

  return {
    router,
    tickOrderSync: () => orderSync?.tick() ?? Promise.resolve(false),
    tickProductCatalogSync: () => productCatalogSync?.tick() ?? Promise.resolve(false),
  };
}

function paginateOrderRows(
  rows: ReturnType<typeof buildOrderProfitReport>["orders"],
  options: {
    forwarder: boolean;
    page?: string | undefined;
    pageSize?: string | undefined;
    q?: string | undefined;
    receipt?: string | undefined;
    sort?: string | undefined;
  },
) {
  const receipt = options.forwarder
    ? "received"
    : options.receipt === "received" || options.receipt === "pending"
      ? options.receipt
      : "all";
  const sort = options.sort === "oldest" || options.sort === "newest"
    ? options.sort
    : options.forwarder
      ? "oldest"
      : "newest";
  const keyword = (options.q ?? "").trim().toLowerCase();
  const list = rows.filter((row) => {
    if (receipt === "received" && !row.received) return false;
    if (receipt === "pending" && row.received) return false;
    if (!keyword) return true;
    return [row.storeName, row.forwarderName, row.orderNumber, row.productCode, row.productName, row.spec, row.trackingNumber]
      .some((field) => field.toLowerCase().includes(keyword));
  });
  const base = options.forwarder
    ? [...list].sort((left, right) =>
      left.receivedOn.localeCompare(right.receivedOn)
      || left.internalOrderId.localeCompare(right.internalOrderId)
      || left.orderNumber.localeCompare(right.orderNumber))
    : list;
  const ordered = options.forwarder
    ? (sort === "oldest" ? base : [...base].reverse())
    : (sort === "oldest" ? [...base].reverse() : base);
  const rawPageSize = Number(options.pageSize);
  const pageSize = Number.isFinite(rawPageSize) && rawPageSize >= 1
    ? Math.min(200, Math.floor(rawPageSize))
    : 20;
  const totalCount = ordered.length;
  const pageCount = Math.max(1, Math.ceil(totalCount / pageSize));
  const rawPage = Math.floor(Number(options.page));
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.min(rawPage, pageCount) : 1;
  const receivedCount = ordered.reduce((count, row) => count + (row.received ? 1 : 0), 0);
  return {
    orders: ordered.slice((page - 1) * pageSize, page * pageSize),
    pagination: { page, pageSize, totalCount, pageCount, receivedCount },
  };
}

async function readUploadBytes(request: Request): Promise<Uint8Array> {
  const buf = new Uint8Array(await request.arrayBuffer());
  if (buf.byteLength > MAXIMUM_UPLOAD_BYTES) {
    throw new SettlementRequestError(
      "invalid_request",
      "The uploaded file is larger than 20 MB.",
      400,
    );
  }
  if (buf.byteLength === 0) {
    throw new SettlementRequestError(
      "invalid_request",
      "Provide the exported file as the request body.",
      400,
    );
  }
  return buf;
}

function readEncodedHeader(raw: string | undefined, name: string): string {
  if (!raw) return "";
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    throw new SettlementRequestError("invalid_request", `The ${name} header is not valid.`, 400);
  }
}
