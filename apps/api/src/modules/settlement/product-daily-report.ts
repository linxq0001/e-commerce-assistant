import { forwarderCostCny } from "./forwarder-ledger.js";
import { settlementParameters } from "./order-profit.js";
import {
  diffUsDateKeys,
  formatUsPacificDateKey,
  getUsPacificTMinusOneCutoff,
  latestProductCatalogSyncSlot,
  shiftUsDateKey,
  usPacificDayStart,
} from "./order-sync-schedule.js";
import {
  isUnshippedCancelledOrderLine,
  roundMoney,
  type ReturnCaseWithItems,
} from "./order-summary-report.js";
import type { SelectionPricing } from "./ports.js";
import {
  completeTrafficWindow,
  diagnoseProductDailySop,
  type ProductDailySopDiagnosis,
  type ProductDailySopTag,
} from "./product-daily-sop.js";
import type {
  DailyProductMetricRow,
  ProductCatalogSyncStatus,
  DailyProductOpenApiMetricInput,
  StoreOnlineProductRow,
} from "./product-daily-store.js";
import type { ForwarderReceiptRow, OfficialOrderLineRow } from "./store.js";

export type ProductDailyView =
  | "all"
  | "pending"
  | "t14_watch"
  | "t7_rescue"
  | "t14_delist"
  | "potential"
  | "size_stockout";

export interface ProductDailyReportItem {
  dateUs: string;
  storeId: string;
  storeName: string;
  spu: string;
  skc: string;
  productCode: string;
  title: string;
  imageUrl: string;
  categoryId: string;
  color: string;
  shelfStatus: "online" | "offline";
  firstShelfTime: string | null;
  firstShelfDateUs: string | null;
  daysOnline: number | null;
  minCostUsd: number | null;
  orders1d: number | null;
  units1d: number | null;
  orders7d: number | null;
  units7d: number | null;
  orders14d: number | null;
  units14d: number | null;
  consecutiveSaleDays: number | null;
  netIncomeUsd14d: number | null;
  returnCount14d: number | null;
  afterSaleRatePct: number | null;
  estimatedNetProfitCny14d: number | null;
  totalInventory: number | null;
  regularSizeCount: number | null;
  inStockRegularSizeCount: number | null;
  outOfStockSizes: string[];
  impressions1d: number | null;
  clicks1d: number | null;
  ctr1dPct: number | null;
  addToCart1d: number | null;
  visitors1d: number | null;
  impressions7d: number | null;
  clicks7d: number | null;
  ctr7dPct: number | null;
  addToCart7d: number | null;
  visitors7d: number | null;
  inventorySyncedAt: string;
  restockAdvice: string | null;
  trafficSyncedAt: string | null;
  trafficDateUs: string | null;
  diagnosis: ProductDailySopDiagnosis;
}

export interface ProductDailySummary {
  totalOnlineSkcs: number;
  activeSellingSkcs: number | null;
  sellThroughRatePct: number | null;
  t7RescueCount: number;
  t14DelistCount: number;
  t14WatchCount: number;
  potentialCount: number;
  sizeStockoutCount: number;
  pendingCount: number;
  trafficCoveredSkcs: number;
}

export interface ProductDailyReportResult {
  dateUs: string;
  availableDates: string[];
  stores: Array<{ storeId: string; storeName: string; openApiReady: boolean; hasZiniaoBinding: boolean }>;
  summary: ProductDailySummary;
  items: ProductDailyReportItem[];
  total: number;
  page: number;
  pageSize: number;
}

function round1(value: number): number {
  return Math.round((value + Number.EPSILON) * 10) / 10;
}

function normalizeKey(value: string): string {
  return value.trim().toLowerCase();
}

function pushToMap<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const existing = map.get(key);
  if (existing) existing.push(value);
  else map.set(key, [value]);
}

function resolveLastMileCny(line: OfficialOrderLineRow, receipt: ForwarderReceiptRow): number {
  if (line.fulfillmentServiceFeeCny > 0) return roundMoney(line.fulfillmentServiceFeeCny);
  if (receipt.lastMileFreightCny > 0) return roundMoney(receipt.lastMileFreightCny);
  if (receipt.lastMileCny > 0) return roundMoney(receipt.lastMileCny);
  if (receipt.intlFreightCny + receipt.operationFeeCny + receipt.packingCny > 0) {
    return roundMoney(settlementParameters.lastMileFreightCny);
  }
  return 0;
}

function buildReturnKeyMatcher(returnCases: ReturnCaseWithItems[]) {
  const byOrder = new Map<string, ReturnCaseWithItems[]>();
  for (const rc of returnCases) {
    const key = `${rc.storeId}|${normalizeKey(rc.orderNumber)}`;
    pushToMap(byOrder, key, rc);
  }
  return byOrder;
}

function countReturnsForLine(
  line: OfficialOrderLineRow,
  returnsByOrder: Map<string, ReturnCaseWithItems[]>,
): number {
  const orderKey = `${line.storeId}|${normalizeKey(line.orderNumber)}`;
  const cases = returnsByOrder.get(orderKey);
  if (!cases || cases.length === 0) return 0;

  let matchedCount = 0;
  const lineProductId = normalizeKey(line.productId);
  const lineSku = normalizeKey(line.sheinSku);
  const lineCode = normalizeKey(line.productCode);

  for (const rc of cases) {
    if (rc.items.length === 0) {
      matchedCount += 1;
      continue;
    }
    const matched = rc.items.some((item) => {
      const itemProductId = normalizeKey(item.productId);
      const itemSku = normalizeKey(item.sku);
      const itemCode = normalizeKey(item.productCode);
      return (
        (lineProductId && itemProductId && lineProductId === itemProductId)
        || (lineSku && itemSku && lineSku === itemSku)
        || (lineCode && itemCode && lineCode === itemCode)
      );
    });
    if (matched) matchedCount += 1;
  }
  return matchedCount;
}

function computeConsecutiveSaleDays(saleDateSet: Set<string>, anchorDateUs: string): number {
  // Count streak ending at dateUs (or dateUs - 1 if today hasn't accumulated full sales yet).
  let startOffset = 0;
  if (!saleDateSet.has(anchorDateUs) && saleDateSet.has(shiftUsDateKey(anchorDateUs, -1))) {
    startOffset = -1;
  }
  let streak = 0;
  for (let offset = startOffset; offset >= -13; offset -= 1) {
    const key = shiftUsDateKey(anchorDateUs, offset);
    if (saleDateSet.has(key)) streak += 1;
    else break;
  }
  return streak;
}

/**
 * Computes daily, 7-day, and 14-day sales/return/profit metrics for every online SKC,
 * including zero-order online items.
 */
export function computeDailyProductOpenApiMetrics(input: {
  dateUs: string;
  onlineProducts: StoreOnlineProductRow[];
  officialLines: OfficialOrderLineRow[];
  returnCases: ReturnCaseWithItems[];
  receipts: ForwarderReceiptRow[];
  selections: SelectionPricing[];
}): DailyProductOpenApiMetricInput[] {
  const { dateUs } = input;
  const start7d = shiftUsDateKey(dateUs, -6);
  const start14d = shiftUsDateKey(dateUs, -13);

  const selectionByCode = new Map<string, SelectionPricing>();
  for (const sel of input.selections) {
    const key = normalizeKey(sel.productCode);
    if (key && !selectionByCode.has(key)) selectionByCode.set(key, sel);
  }

  const receiptsByOrder = new Map<string, ForwarderReceiptRow[]>();
  const receiptsByTracking = new Map<string, ForwarderReceiptRow[]>();
  for (const receipt of input.receipts) {
    if (receipt.onlineOrderNumber) {
      pushToMap(receiptsByOrder, normalizeKey(receipt.onlineOrderNumber), receipt);
    }
    if (receipt.trackingNumber) {
      pushToMap(receiptsByTracking, normalizeKey(receipt.trackingNumber), receipt);
    }
  }

  const returnsByOrder = buildReturnKeyMatcher(input.returnCases);

  const productByStoreSkc = new Map<string, StoreOnlineProductRow>();
  const productsByStoreCode = new Map<string, StoreOnlineProductRow[]>();
  for (const product of input.onlineProducts) {
    productByStoreSkc.set(`${product.storeId}|${normalizeKey(product.skc)}`, product);
    const codeKey = normalizeKey(product.productCode);
    if (codeKey) {
      pushToMap(productsByStoreCode, `${product.storeId}|${codeKey}`, product);
    }
  }

  interface AggState {
    orders1d: Set<string>;
    units1d: number;
    orders7d: Set<string>;
    units7d: number;
    orders14d: Set<string>;
    units14d: number;
    saleDates14d: Set<string>;
    netIncomeUsd14d: number;
    returnCount14d: number;
    profitCnySum: number;
    profitKnownCount: number;
    countedReturnOrders: Set<string>;
  }

  const aggByKey = new Map<string, AggState>();
  const ensureAgg = (key: string): AggState => {
    let agg = aggByKey.get(key);
    if (!agg) {
      agg = {
        orders1d: new Set(),
        units1d: 0,
        orders7d: new Set(),
        units7d: 0,
        orders14d: new Set(),
        units14d: 0,
        saleDates14d: new Set(),
        netIncomeUsd14d: 0,
        returnCount14d: 0,
        profitCnySum: 0,
        profitKnownCount: 0,
        countedReturnOrders: new Set(),
      };
      aggByKey.set(key, agg);
    }
    return agg;
  };

  for (const line of input.officialLines) {
    const orderDateUs = formatUsPacificDateKey(line.orderCreatedAt);
    if (!orderDateUs || orderDateUs < start14d || orderDateUs > dateUs) continue;
    const returnCount = countReturnsForLine(line, returnsByOrder);
    if (isUnshippedCancelledOrderLine(line, returnCount > 0)) continue;

    let targetKey = "";
    if (line.skc) {
      const skcKey = `${line.storeId}|${normalizeKey(line.skc)}`;
      if (productByStoreSkc.has(skcKey)) targetKey = skcKey;
    }
    if (!targetKey && line.productCode) {
      const candidates = productsByStoreCode.get(`${line.storeId}|${normalizeKey(line.productCode)}`);
      if (candidates && candidates.length === 1) {
        targetKey = `${candidates[0]!.storeId}|${normalizeKey(candidates[0]!.skc)}`;
      }
    }
    if (!targetKey) continue;

    const agg = ensureAgg(targetKey);
    const orderNo = normalizeKey(line.orderNumber);
    agg.orders14d.add(orderNo);
    agg.units14d += 1;
    agg.saleDates14d.add(orderDateUs);
    if (orderDateUs >= start7d) {
      agg.orders7d.add(orderNo);
      agg.units7d += 1;
    }
    if (orderDateUs === dateUs) {
      agg.orders1d.add(orderNo);
      agg.units1d += 1;
    }

    const netIncomeUsd =
      line.expectedIncomeUsd
      + (line.shippingSubsidyUsd ?? 0)
      - (line.fulfillmentFeeUsd ?? 0);
    agg.netIncomeUsd14d += netIncomeUsd;

    const returnDedupKey = `${orderNo}|${normalizeKey(line.sheinSku || line.productId || line.lineId)}`;
    if (returnCount > 0 && !agg.countedReturnOrders.has(returnDedupKey)) {
      agg.countedReturnOrders.add(returnDedupKey);
      agg.returnCount14d += returnCount;
    }

    const pricing = selectionByCode.get(normalizeKey(line.productCode));
    if (pricing) {
      const rate = settlementParameters.exchangeRateCnyPerUsd;
      const revenueCny = roundMoney(netIncomeUsd * rate);
      const productCostCny = roundMoney(pricing.supplierPriceCny + pricing.shippingCostCny);
      const matchedReceipts =
        receiptsByOrder.get(orderNo)
        ?? (line.trackingNumber ? receiptsByTracking.get(normalizeKey(line.trackingNumber)) : undefined)
        ?? [];
      const receipt = matchedReceipts[0];
      const logisticsCny = receipt
        ? roundMoney(
            forwarderCostCny({
              intlFreightCny: receipt.intlFreightCny,
              lastMileCny:
                receipt.lastMileCny > 0 && receipt.lastMileFreightCny === 0
                  ? receipt.lastMileCny
                  : 0,
              operationFeeCny: receipt.operationFeeCny,
              packingCny: receipt.packingCny,
            }) + resolveLastMileCny(line, receipt),
          )
        : line.fulfillmentServiceFeeCny > 0
          ? roundMoney(line.fulfillmentServiceFeeCny)
          : roundMoney(settlementParameters.lastMileFreightCny);

      agg.profitCnySum += returnCount > 0
        ? -(productCostCny + logisticsCny)
        : revenueCny - productCostCny - logisticsCny;
      agg.profitKnownCount += 1;
    }
  }

  return input.onlineProducts.map((product) => {
    const key = `${product.storeId}|${normalizeKey(product.skc)}`;
    const agg = aggByKey.get(key);
    const firstShelfDateUs = product.firstShelfTime
      ? formatUsPacificDateKey(product.firstShelfTime)
      : "";
    const daysOnline = firstShelfDateUs
      ? Math.max(0, diffUsDateKeys(dateUs, firstShelfDateUs))
      : null;

    const units14d = agg?.units14d ?? 0;
    const returnCount14d = agg?.returnCount14d ?? 0;
    const afterSaleRatePct = units14d > 0 ? round1((returnCount14d / units14d) * 100) : 0;
    const estimatedNetProfitCny14d =
      units14d > 0 && agg && agg.profitKnownCount === units14d
        ? roundMoney(agg.profitCnySum)
        : null;

    return {
      dateUs,
      storeId: product.storeId,
      skc: product.skc,
      storeName: product.storeName,
      spu: product.spu,
      productCode: product.productCode,
      daysOnline,
      orders1d: agg?.orders1d.size ?? 0,
      units1d: agg?.units1d ?? 0,
      orders7d: agg?.orders7d.size ?? 0,
      units7d: agg?.units7d ?? 0,
      orders14d: agg?.orders14d.size ?? 0,
      units14d,
      consecutiveSaleDays: agg ? computeConsecutiveSaleDays(agg.saleDates14d, dateUs) : 0,
      netIncomeUsd14d: roundMoney(agg?.netIncomeUsd14d ?? 0),
      returnCount14d,
      afterSaleRatePct,
      estimatedNetProfitCny14d,
      totalInventory: product.totalInventory,
      regularSizeCount: product.regularSizeCount,
      inStockRegularSizeCount: product.inStockRegularSizeCount,
      outOfStockSizes: product.outOfStockSizes,
    };
  });
}

const SOP_SORT_PRIORITY: Record<ProductDailySopTag, number> = {
  pending: 6,
  t14_delist: 0,
  t7_rescue: 1,
  t14_watch: 2,
  potential: 3,
  active: 4,
  cold_start: 5,
};

export function buildProductDailyReport(input: {
  dateUs?: string;
  availableDates: string[];
  stores: Array<{ storeId: string; storeName: string; openApiReady: boolean; hasZiniaoBinding: boolean }>;
  onlineProducts: StoreOnlineProductRow[];
  exactDateMetrics: DailyProductMetricRow[];
  orderCoverage: Array<{ storeId: string; windowFrom: string; windowTo: string }>;
  catalogSyncStatuses: ProductCatalogSyncStatus[];
  exportAll?: boolean;
  officialLines: OfficialOrderLineRow[];
  returnCases: ReturnCaseWithItems[];
  receipts: ForwarderReceiptRow[];
  selections: SelectionPricing[];
  filter: {
    storeId?: string;
    view?: string;
    q?: string;
    page?: number;
    pageSize?: number;
  };
  now: Date;
}): ProductDailyReportResult {
  const defaultDateUs = getUsPacificTMinusOneCutoff(input.now).dateKey;
  const dateUs =
    input.dateUs && /^\d{4}-\d{2}-\d{2}$/.test(input.dateUs)
      ? input.dateUs
      : defaultDateUs;

  const availableDates = [...new Set([dateUs, defaultDateUs, ...input.availableDates])].sort((a, b) =>
    b.localeCompare(a),
  );

  const storeScopedProducts = input.filter.storeId
    ? input.onlineProducts.filter((item) => item.storeId === input.filter.storeId)
    : input.onlineProducts;

  const freshOpenApiMetrics = computeDailyProductOpenApiMetrics({
    dateUs,
    onlineProducts: storeScopedProducts,
    officialLines: input.officialLines,
    returnCases: input.returnCases,
    receipts: input.receipts,
    selections: input.selections,
  });
  const freshByKey = new Map(
    freshOpenApiMetrics.map((m) => [`${m.storeId}|${normalizeKey(m.skc)}`, m]),
  );
  const exactByKey = new Map(
    input.exactDateMetrics.map((m) => [`${m.storeId}|${normalizeKey(m.skc)}`, m]),
  );
  const start = usPacificDayStart(shiftUsDateKey(dateUs, -13));
  const end = usPacificDayStart(shiftUsDateKey(dateUs, 1)) - 1;
  const coveredStores = new Set(input.orderCoverage
    .filter((run) => Date.parse(run.windowFrom) <= start && Date.parse(run.windowTo) >= end)
    .map((run) => run.storeId));
  const catalogSlot = latestProductCatalogSyncSlot(input.now);
  const syncedStores = new Set(input.catalogSyncStatuses
    .filter((run) => run.status === "completed" && !run.failedSpuCount && run.lastSuccessAt
      && Date.parse(run.lastSuccessAt) >= catalogSlot)
    .map((run) => run.storeId));
  const allItems: ProductDailyReportItem[] = storeScopedProducts.map((product) => {
    const key = `${product.storeId}|${normalizeKey(product.skc)}`;
    const fresh = freshByKey.get(key)!;
    const exact = exactByKey.get(key);
    const trafficRow = exact?.dateUs === dateUs && exact.trafficSyncedAt ? exact : undefined;
    const salesReady = coveredStores.has(product.storeId);
    const stockReady = syncedStores.has(product.storeId) && Date.parse(product.syncedAt) >= catalogSlot
      && product.regularSizeCount > 0 && product.skus.every((sku) => Number.isFinite(sku.inventory))
      && product.inStockRegularSizeCount + product.outOfStockSizes.length === product.regularSizeCount;

    const impressions1d = trafficRow?.impressions1d ?? null;
    const clicks1d = trafficRow?.clicks1d ?? null;
    const ctr1dPct = trafficRow?.ctr1dPct ?? null;
    const addToCart1d = trafficRow?.addToCart1d ?? null;
    const visitors1d = trafficRow?.visitors1d ?? null;
    const impressions7d = trafficRow?.impressions7d ?? null;
    const clicks7d = trafficRow?.clicks7d ?? null;
    const ctr7dPct = trafficRow?.ctr7dPct ?? null;
    const addToCart7d = trafficRow?.addToCart7d ?? null;
    const visitors7d = trafficRow?.visitors7d ?? null;

    const pendingReason = dateUs !== defaultDateUs ? "非最新美西完整日，仅供回看"
      : !stockReady ? "在架或库存快照缺失、过期或不完整"
      : !salesReady ? "订单同步未覆盖完整14天"
      : !trafficRow?.trafficSyncedAt || !(Date.parse(trafficRow.trafficSyncedAt) > end) ? "缺少已结算当日流量"
      : "";
    const diagnosis = diagnoseProductDailySop({
      ...fresh,
      pendingReason,
      outOfStockSizes: stockReady && dateUs === defaultDateUs ? product.outOfStockSizes : [],
      impressions1d, clicks1d, ctr1dPct, addToCart1d,
      impressions7d, clicks7d, ctr7dPct, addToCart7d,
    });
    const restockAdvice = !diagnosis.sizeStockout ? null
      : diagnosis.tag === "t14_delist" ? "与待下架重叠，先复核是否保留，暂缓补货"
      : "复核可售库存，按需求补齐 " + product.outOfStockSizes.join("/");

    const firstShelfDateUs = product.firstShelfTime
      ? formatUsPacificDateKey(product.firstShelfTime) || null
      : null;

    return {
      dateUs,
      storeId: product.storeId,
      storeName: product.storeName,
      spu: product.spu,
      skc: product.skc,
      productCode: product.productCode,
      title: product.title,
      imageUrl: product.imageUrl,
      categoryId: product.categoryId,
      color: product.color,
      shelfStatus: product.shelfStatus,
      firstShelfTime: product.firstShelfTime,
      firstShelfDateUs,
      daysOnline: fresh.daysOnline,
      minCostUsd: product.minCostUsd,
      orders1d: salesReady ? fresh.orders1d : null,
      units1d: salesReady ? fresh.units1d : null,
      orders7d: salesReady ? fresh.orders7d : null,
      units7d: salesReady ? fresh.units7d : null,
      orders14d: salesReady ? fresh.orders14d : null,
      units14d: salesReady ? fresh.units14d : null,
      consecutiveSaleDays: salesReady ? fresh.consecutiveSaleDays : null,
      netIncomeUsd14d: salesReady ? fresh.netIncomeUsd14d : null,
      returnCount14d: salesReady ? fresh.returnCount14d : null,
      afterSaleRatePct: salesReady ? fresh.afterSaleRatePct : null,
      estimatedNetProfitCny14d: salesReady ? fresh.estimatedNetProfitCny14d : null,
      totalInventory: stockReady ? product.totalInventory : null,
      regularSizeCount: stockReady ? product.regularSizeCount : null,
      inStockRegularSizeCount: stockReady ? product.inStockRegularSizeCount : null,
      outOfStockSizes: stockReady ? product.outOfStockSizes : [],
      inventorySyncedAt: product.syncedAt,
      restockAdvice,
      impressions1d,
      clicks1d,
      ctr1dPct,
      addToCart1d,
      visitors1d,
      impressions7d,
      clicks7d,
      ctr7dPct,
      addToCart7d,
      visitors7d,
      trafficSyncedAt: trafficRow?.trafficSyncedAt ?? null,
      trafficDateUs: trafficRow?.trafficSyncedAt ? trafficRow.dateUs : null,
      diagnosis,
    };
  });

  const totalOnlineSkcs = allItems.length;
  const activeSellingSkcs = allItems.some((item) => item.units14d === null)
    ? null : allItems.filter((item) => item.units14d! > 0).length;
  const summary: ProductDailySummary = {
    totalOnlineSkcs,
    activeSellingSkcs,
    sellThroughRatePct: activeSellingSkcs !== null && totalOnlineSkcs > 0 ? round1((activeSellingSkcs / totalOnlineSkcs) * 100) : null,
    t7RescueCount: allItems.filter((item) => item.diagnosis.tag === "t7_rescue").length,
    t14DelistCount: allItems.filter((item) => item.diagnosis.tag === "t14_delist").length,
    t14WatchCount: allItems.filter((item) => item.diagnosis.tag === "t14_watch").length,
    potentialCount: allItems.filter((item) => item.diagnosis.tag === "potential").length,
    sizeStockoutCount: allItems.filter((item) => item.diagnosis.sizeStockout).length,
    pendingCount: allItems.filter((item) => item.diagnosis.tag === "pending").length,
    trafficCoveredSkcs: allItems.filter((item) => item.trafficSyncedAt && Date.parse(item.trafficSyncedAt) > end
      && completeTrafficWindow(item.impressions1d, item.clicks1d, item.ctr1dPct, item.addToCart1d)
      && completeTrafficWindow(item.impressions7d, item.clicks7d, item.ctr7dPct, item.addToCart7d)).length,
  };

  const view = (input.filter.view ?? "all") as ProductDailyView;
  const keyword = (input.filter.q ?? "").trim().toLowerCase();

  const filtered = allItems.filter((item) => {
    if (view === "size_stockout" && !item.diagnosis.sizeStockout) return false;
    if (view !== "all" && view !== "size_stockout" && item.diagnosis.tag !== view) return false;

    if (!keyword) return true;
    return [item.storeName, item.productCode, item.skc, item.spu, item.title, item.color].some((field) =>
      field.toLowerCase().includes(keyword),
    );
  });

  filtered.sort((left, right) => {
    const pDiff = SOP_SORT_PRIORITY[left.diagnosis.tag] - SOP_SORT_PRIORITY[right.diagnosis.tag];
    if (pDiff !== 0) return pDiff;
    if (right.units14d !== left.units14d) return (right.units14d ?? -1) - (left.units14d ?? -1);
    const leftDays = left.daysOnline ?? -1;
    const rightDays = right.daysOnline ?? -1;
    if (rightDays !== leftDays) return rightDays - leftDays;
    return left.skc.localeCompare(right.skc);
  });

  const rawPageSize = Number(input.filter.pageSize);
  const pageSize =
    Number.isFinite(rawPageSize) && rawPageSize >= 1
      ? Math.min(500, Math.floor(rawPageSize))
      : 50;
  const total = filtered.length;
  const maxPage = Math.max(1, Math.ceil(total / pageSize));
  const rawPage = Math.floor(Number(input.filter.page));
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.min(rawPage, maxPage) : 1;
  const items = input.exportAll ? filtered : filtered.slice((page - 1) * pageSize, page * pageSize);

  return {
    dateUs,
    availableDates,
    stores: input.stores,
    summary,
    items,
    total,
    page,
    pageSize,
  };
}

function csvCell(value: unknown): string {
  const raw = typeof value === "string" && /^\s*[=+@-]/.test(value) ? "'" + value : String(value ?? "");
  if (/[",\n\r]/.test(raw)) {
    return `"${raw.replaceAll('"', '""')}"`;
  }
  return raw;
}

export function serializeProductDailyCsv(rows: ProductDailyReportItem[]): string {
  const header = [
    "数据日期(美西)",
    "店铺",
    "货号",
    "SPU",
    "SKC",
    "颜色",
    "标题",
    "首次上架日期",
    "在架天数(T+N)",
    "当日曝光",
    "当日点击",
    "当日CTR(%)",
    "当日加购",
    "近7天曝光",
    "近7天点击",
    "近7天CTR(%)",
    "近7天加购",
    "当日销量",
    "近7天销量",
    "近14天销量",
    "连续出单天数",
    "近14天净收入(USD)",
    "近14天退货单数",
    "售后率(%)",
    "预估净利(CNY)",
    "总库存",
    "常规码有货/总数",
    "断码尺码",
    "SOP诊断标签",
    "诊断说明",
    "动作建议",
    "流量日期(美西)",
    "流量同步时间(UTC)",
    "库存同步时间(UTC)",
    "补货建议",
  ];
  const lines = [header.map(csvCell).join(",")];
  for (const row of rows) {
    lines.push(
      [
        row.dateUs,
        row.storeName,
        row.productCode,
        row.spu,
        row.skc,
        row.color,
        row.title,
        row.firstShelfDateUs ?? "",
        row.daysOnline !== null ? `T+${row.daysOnline}` : "",
        row.impressions1d ?? "",
        row.clicks1d ?? "",
        row.ctr1dPct ?? "",
        row.addToCart1d ?? "",
        row.impressions7d ?? "",
        row.clicks7d ?? "",
        row.ctr7dPct ?? "",
        row.addToCart7d ?? "",
        row.units1d,
        row.units7d,
        row.units14d,
        row.consecutiveSaleDays,
        row.netIncomeUsd14d,
        row.returnCount14d,
        row.afterSaleRatePct,
        row.estimatedNetProfitCny14d ?? "",
        row.totalInventory,
        row.regularSizeCount === null ? "" : `${row.inStockRegularSizeCount}/${row.regularSizeCount}`,
        row.outOfStockSizes.join("/"),
        row.diagnosis.label,
        row.diagnosis.subReason,
        row.diagnosis.actionAdvice,
        row.trafficDateUs,
        row.trafficSyncedAt,
        row.inventorySyncedAt,
        row.restockAdvice,
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return `\uFEFF${lines.join("\n")}`;
}
