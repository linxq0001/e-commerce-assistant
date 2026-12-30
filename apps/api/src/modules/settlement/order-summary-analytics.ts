import { forwarderCostCny } from "./forwarder-ledger.js";
import { settlementParameters } from "./order-profit.js";
import {
  formatUsPacificMonthKey,
  parseTimestampMs,
  shiftMonthKey,
} from "./order-sync-schedule.js";
import {
  isCancelledOrRefundedStatus,
  prepareOrderSummaryData,
  roundMoney,
  type OrderSummaryFilter,
  type PreparedOrderSummaryRow,
  type ReturnCaseWithItems,
} from "./order-summary-report.js";
import type { SelectionPricing } from "./ports.js";
import type { ForwarderReceiptRow, OfficialOrderLineRow } from "./store.js";

export interface OrderSummaryAlertThresholds {
  pseudoBestSellerMinLines: number;
  pseudoBestSellerAfterSaleRatePct: number;
  overdueUnsignedDays: number;
  expansionMinValidLines: number;
  expansionMaxAfterSaleRatePct: number;
}

export const DEFAULT_ORDER_SUMMARY_ALERT_THRESHOLDS: OrderSummaryAlertThresholds = {
  pseudoBestSellerMinLines: 5,
  pseudoBestSellerAfterSaleRatePct: 20,
  overdueUnsignedDays: 15,
  expansionMinValidLines: 5,
  expansionMaxAfterSaleRatePct: 10,
};

export function resolveAnalyticsThresholds(
  overrides?: Partial<OrderSummaryAlertThresholds>,
): OrderSummaryAlertThresholds {
  const clampInt = (val: unknown, fallback: number, min: number, max: number): number => {
    const num = Number(val);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(max, Math.max(min, Math.round(num)));
  };
  const clampPct = (val: unknown, fallback: number): number => {
    const num = Number(val);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(100, Math.max(0, Math.round(num * 10) / 10));
  };

  return {
    pseudoBestSellerMinLines: clampInt(
      overrides?.pseudoBestSellerMinLines,
      DEFAULT_ORDER_SUMMARY_ALERT_THRESHOLDS.pseudoBestSellerMinLines,
      1,
      500,
    ),
    pseudoBestSellerAfterSaleRatePct: clampPct(
      overrides?.pseudoBestSellerAfterSaleRatePct,
      DEFAULT_ORDER_SUMMARY_ALERT_THRESHOLDS.pseudoBestSellerAfterSaleRatePct,
    ),
    overdueUnsignedDays: clampInt(
      overrides?.overdueUnsignedDays,
      DEFAULT_ORDER_SUMMARY_ALERT_THRESHOLDS.overdueUnsignedDays,
      1,
      180,
    ),
    expansionMinValidLines: clampInt(
      overrides?.expansionMinValidLines,
      DEFAULT_ORDER_SUMMARY_ALERT_THRESHOLDS.expansionMinValidLines,
      1,
      500,
    ),
    expansionMaxAfterSaleRatePct: clampPct(
      overrides?.expansionMaxAfterSaleRatePct,
      DEFAULT_ORDER_SUMMARY_ALERT_THRESHOLDS.expansionMaxAfterSaleRatePct,
    ),
  };
}

export type ReasonCategory = "size" | "quality" | "logistics" | "preference" | "other";
export type ProductDiagnosisTag = "star" | "pseudo_bestseller" | "negative_profit" | "expandable";
export type FreightReconciliationStatus = "full_ledger" | "partial_ledger" | "unreconciled";

export interface AnalyticsProfitSummary {
  exchangeRateCnyPerUsd: number;
  validRevenueCny: number;
  productCostCny: number;
  forwarderCostCny: number;
  lastMileFreightCny: number;
  sunkAfterSaleCostCny: number;
  estimatedNetProfitCny: number;
  profitMarginPct: number | null;
  ledgerMatchedLineCount: number;
  unreconciledFreightLineCount: number;
  missingCostLineCount: number;
}

export interface AnalyticsOverview {
  totalExpectedIncomeUsd: number;
  validExpectedIncomeUsd: number;
  afterSaleLossUsd: number;
  cancelledLossUsd: number;
  orderCount: number;
  lineCount: number;
  validLineCount: number;
  afterSaleLineCount: number;
  cancelledLineCount: number;
  signedLineCount: number;
  afterSaleRatePct: number;
  cancelRatePct: number;
  signRatePct: number;
  avgOrderValueUsd: number;
  profit: AnalyticsProfitSummary;
}

export interface ProductSpecDiagnosisItem {
  spec: string;
  size: string;
  totalLineCount: number;
  validLineCount: number;
  afterSaleLineCount: number;
  afterSaleRatePct: number;
  validExpectedIncomeUsd: number;
}

export interface ProductDiagnosisItem {
  productCode: string;
  productName: string;
  productImageUrl: string;
  sourceProductId: string;
  selectionId: string;
  storeCount: number;
  storeNames: string[];
  totalLineCount: number;
  validLineCount: number;
  afterSaleLineCount: number;
  cancelledLineCount: number;
  totalExpectedIncomeUsd: number;
  validExpectedIncomeUsd: number;
  afterSaleRatePct: number;
  cancelRatePct: number;
  freightReconciliation: FreightReconciliationStatus;
  estimatedNetProfitCny: number | null;
  profitMarginPct: number | null;
  missingCostLineCount: number;
  topReason: string;
  tags: ProductDiagnosisTag[];
  specs: ProductSpecDiagnosisItem[];
}

export interface AfterSaleReasonItem {
  reason: string;
  category: ReasonCategory;
  categoryLabel: string;
  lineCount: number;
  sharePct: number;
  lossUsd: number;
  topProductCodes: string[];
  suggestedAction: string;
}

export interface CrossMonthLagSummary {
  sameMonthCount: number;
  nextMonthCount: number;
  twoMonthsLaterCount: number;
  avgDaysFromOrderToAfterSale: number | null;
  avgDaysFromSignToAfterSale: number | null;
}

export interface StoreComparisonItem {
  storeId: string;
  storeName: string;
  orderCount: number;
  lineCount: number;
  validLineCount: number;
  totalExpectedIncomeUsd: number;
  validExpectedIncomeUsd: number;
  avgOrderValueUsd: number;
  afterSaleLineCount: number;
  afterSaleRatePct: number;
  cancelRatePct: number;
  signRatePct: number;
  top3ConcentrationPct: number;
  estimatedNetProfitCny: number | null;
  missingCostLineCount: number;
}

export interface DailyTrendPoint {
  dateUs: string;
  orderCount: number;
  lineCount: number;
  totalExpectedIncomeUsd: number;
  validExpectedIncomeUsd: number;
  afterSaleLineCount: number;
}

export interface FulfillmentModeItem {
  fulfillmentMode: string;
  lineCount: number;
  signedLineCount: number;
  signRatePct: number;
  afterSaleLineCount: number;
  afterSaleRatePct: number;
  avgDeliveryDays: number | null;
}

export interface FulfillmentStateItem {
  state: string;
  lineCount: number;
  validExpectedIncomeUsd: number;
  afterSaleLineCount: number;
  afterSaleRatePct: number;
  avgDeliveryDays: number | null;
}

export interface OverdueOrderItem {
  lineId: string;
  storeId: string;
  storeName: string;
  orderNumber: string;
  productCode: string;
  orderStatus: string;
  orderDateUs: string;
  fulfillmentMode: string;
  daysSinceOrder: number;
  expectedIncomeUsd: number;
  state: string;
}

export interface PseudoBestSellerAlert {
  productCode: string;
  productName: string;
  productImageUrl: string;
  sourceProductId: string;
  totalLineCount: number;
  afterSaleLineCount: number;
  afterSaleRatePct: number;
  estimatedNetProfitCny: number | null;
  topReason: string;
  suggestedAction: string;
}

export interface ExpansionCandidateAlert {
  productCode: string;
  productName: string;
  productImageUrl: string;
  sourceProductId: string;
  validLineCount: number;
  afterSaleLineCount: number;
  afterSaleRatePct: number;
  validExpectedIncomeUsd: number;
  estimatedNetProfitCny: number | null;
  activeStoreNames: string[];
  missingStoreNames: string[];
}

export interface MissingCostProductAlert {
  productCode: string;
  productName: string;
  lineCount: number;
  validExpectedIncomeUsd: number;
}

export interface OrderSummaryAnalyticsResult {
  month: string;
  cutoffDateUs: string;
  availableMonths: string[];
  availableStores: Array<{ storeId: string; storeName: string }>;
  thresholds: OrderSummaryAlertThresholds;
  totalStoresCount: number;
  overview: AnalyticsOverview;
  products: ProductDiagnosisItem[];
  afterSales: {
    byReason: AfterSaleReasonItem[];
    crossMonthLag: CrossMonthLagSummary;
  };
  stores: {
    byStore: StoreComparisonItem[];
    dailyTrend: DailyTrendPoint[];
  };
  fulfillment: {
    byMode: FulfillmentModeItem[];
    byState: FulfillmentStateItem[];
    overdueOrders: OverdueOrderItem[];
  };
  alerts: {
    pseudoBestSellers: PseudoBestSellerAlert[];
    expansionCandidates: ExpansionCandidateAlert[];
    overdueTotalCount: number;
    missingCostProducts: MissingCostProductAlert[];
  };
}

interface EnrichedLine {
  prepared: PreparedOrderSummaryRow;
  hasAfterSale: boolean;
  isCancelled: boolean;
  isSigned: boolean;
  isValid: boolean;
  isUnshippedCancel: boolean;
  isShippedLoss: boolean;
  ledgerMatched: boolean;
  forwarderCostCny: number;
  lastMileFreightCny: number;
  productCostCny: number | null;
  revenueCny: number;
  sunkCostCny: number;
  profitCny: number | null;
  deliveryDays: number | null;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function roundPct(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.round(((numerator / denominator) * 100 + Number.EPSILON) * 10) / 10;
}

function roundOneDecimal(value: number): number {
  return Math.round((value + Number.EPSILON) * 10) / 10;
}

function average(values: number[]): number | null {
  if (values.length === 0) return null;
  return roundOneDecimal(values.reduce((acc, v) => acc + v, 0) / values.length);
}

function matchReceiptsForOrder(
  lines: OfficialOrderLineRow[],
  byOrder: Map<string, ForwarderReceiptRow[]>,
  byTracking: Map<string, ForwarderReceiptRow[]>,
): ForwarderReceiptRow[] {
  const orderNumber = lines[0]?.orderNumber ?? "";
  const collected = [...(orderNumber ? (byOrder.get(orderNumber) ?? []) : [])];
  const seen = new Set(collected.map((receipt) => receipt.receiptId));
  for (const line of lines) {
    if (!line.trackingNumber) continue;
    for (const receipt of byTracking.get(line.trackingNumber) ?? []) {
      if (seen.has(receipt.receiptId)) continue;
      seen.add(receipt.receiptId);
      collected.push(receipt);
    }
  }
  if (collected.length === 0) return [];
  collected.sort(
    (left, right) =>
      left.receivedOn.localeCompare(right.receivedOn)
      || left.fileName.localeCompare(right.fileName)
      || left.sourceRow - right.sourceRow,
  );
  return lines.map((_, index) => collected[Math.min(index, collected.length - 1)]!);
}

function resolveLastMileForReceipt(
  line: OfficialOrderLineRow,
  receipt: ForwarderReceiptRow,
): number {
  if (line.fulfillmentServiceFeeCny > 0) {
    return roundMoney(line.fulfillmentServiceFeeCny);
  }
  if (receipt.lastMileFreightCny > 0) {
    return roundMoney(receipt.lastMileFreightCny);
  }
  if (receipt.lastMileCny > 0) {
    return roundMoney(receipt.lastMileCny);
  }
  if (receipt.intlFreightCny + receipt.operationFeeCny + receipt.packingCny > 0) {
    return roundMoney(settlementParameters.lastMileFreightCny);
  }
  return 0;
}

const REASON_RULES: Array<{
  category: ReasonCategory;
  label: string;
  pattern: RegExp;
  action: string;
}> = [
  {
    category: "size",
    label: "尺码问题",
    pattern: /尺码|偏大|偏小|太小|太大|码数|不合脚|磨脚|size|fit|small|large|tight|loose/i,
    action: "核查尺码表与详情页偏码提示，暂停高退货尺码",
  },
  {
    category: "quality",
    label: "质量/色差",
    pattern: /质量|破损|瑕疵|开胶|脱胶|色差|做工|坏|污|异味|defect|damage|quality|broken|color|stain/i,
    action: "排查 1688 供应商批次质量，必要时更换货源或下架",
  },
  {
    category: "logistics",
    label: "物流/时效",
    pattern: /物流|延迟|未收到|丢件|超时|配送|破损包裹|shipping|late|delivery|lost|transit/i,
    action: "复核货代时效与发货模式，跟进异常在途单",
  },
  {
    category: "preference",
    label: "主观偏好",
    pattern: /不喜欢|不合适|款式|风格|改变主意|买错|多拍|style|changed mind|don't like|no longer/i,
    action: "优化主图实拍与穿着场景展示，降低买家预期差",
  },
];

function classifyAfterSaleReason(reason: string): {
  category: ReasonCategory;
  categoryLabel: string;
  suggestedAction: string;
} {
  for (const rule of REASON_RULES) {
    if (rule.pattern.test(reason)) {
      return {
        category: rule.category,
        categoryLabel: rule.label,
        suggestedAction: rule.action,
      };
    }
  }
  return {
    category: "other",
    categoryLabel: "其他",
    suggestedAction: "查看退货明细备注并人工复核",
  };
}

function topReasonFromCounts(counts: Map<string, number>): string {
  let bestReason = "";
  let bestCount = 0;
  for (const [reason, count] of counts.entries()) {
    if (count > bestCount || (count === bestCount && reason.localeCompare(bestReason) < 0)) {
      bestReason = reason;
      bestCount = count;
    }
  }
  return bestReason;
}

export function buildOrderSummaryAnalytics(input: {
  officialLines: OfficialOrderLineRow[];
  returnCases: ReturnCaseWithItems[];
  selections: SelectionPricing[];
  receipts: ForwarderReceiptRow[];
  knownStores?: Array<{ storeId: string; storeName: string }>;
  filter?: OrderSummaryFilter;
  thresholds?: Partial<OrderSummaryAlertThresholds>;
  now?: Date;
}): OrderSummaryAnalyticsResult {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const thresholds = resolveAnalyticsThresholds(input.thresholds);
  const prepared = prepareOrderSummaryData({
    officialLines: input.officialLines,
    returnCases: input.returnCases,
    selections: input.selections,
    ...(input.knownStores ? { knownStores: input.knownStores } : {}),
    ...(input.filter ? { filter: input.filter } : {}),
    now,
  });

  const receiptsByOrder = new Map<string, ForwarderReceiptRow[]>();
  const receiptsByTracking = new Map<string, ForwarderReceiptRow[]>();
  for (const receipt of input.receipts) {
    if (receipt.onlineOrderNumber) {
      const list = receiptsByOrder.get(receipt.onlineOrderNumber);
      if (list) list.push(receipt);
      else receiptsByOrder.set(receipt.onlineOrderNumber, [receipt]);
    }
    if (receipt.trackingNumber) {
      const list = receiptsByTracking.get(receipt.trackingNumber);
      if (list) list.push(receipt);
      else receiptsByTracking.set(receipt.trackingNumber, [receipt]);
    }
  }

  // Group prepared rows by (storeId, orderNumber) for package-level freight deduplication
  const byOrderKey = new Map<string, PreparedOrderSummaryRow[]>();
  for (const item of prepared.preparedRows) {
    const key = `${item.row.storeId}|${item.row.orderNumber}`;
    const list = byOrderKey.get(key);
    if (list) list.push(item);
    else byOrderKey.set(key, [item]);
  }

  const enriched: EnrichedLine[] = [];
  const rate = settlementParameters.exchangeRateCnyPerUsd;

  for (const group of byOrderKey.values()) {
    const rawLines = group.map((item) => item.rawLine);
    const matchedReceipts = matchReceiptsForOrder(rawLines, receiptsByOrder, receiptsByTracking);

    for (let index = 0; index < group.length; index += 1) {
      const item = group[index]!;
      const { row, rawLine, selection } = item;
      const matchedReceipt = matchedReceipts[index];
      const ledgerMatched = Boolean(matchedReceipt);
      const carriesPackageCost =
        !matchedReceipt
        || index === 0
        || matchedReceipts[index - 1]!.receiptId !== matchedReceipt.receiptId;

      const hasAfterSale = row.afterSales.length > 0;
      const isCancelled = isCancelledOrRefundedStatus(row.orderStatus);
      const isSigned = Boolean(row.signedAt);
      const isValid = !hasAfterSale && !isCancelled;
      const isShippedOrSigned = Boolean(
        isSigned
        || rawLine.trackingNumber.trim()
        || matchedReceipt
        || row.orderStatus.includes("已发货")
        || row.orderStatus.includes("签收"),
      );
      const isUnshippedCancel =
        row.orderStatus.trim() === "揽收前已取消"
        || (isCancelled && !hasAfterSale && !isShippedOrSigned);
      const isShippedLoss = !isUnshippedCancel && (hasAfterSale || (isCancelled && isShippedOrSigned));

      const rawForwarderCost = matchedReceipt && carriesPackageCost
        ? roundMoney(
            forwarderCostCny({
              intlFreightCny: matchedReceipt.intlFreightCny,
              lastMileCny:
                !(matchedReceipt.lastMileCny > 0 && matchedReceipt.lastMileFreightCny === 0)
                  ? matchedReceipt.lastMileCny
                  : 0,
              operationFeeCny: matchedReceipt.operationFeeCny,
              packingCny: matchedReceipt.packingCny,
            }),
          )
        : 0;

      const rawLastMile = matchedReceipt
        ? carriesPackageCost
          ? resolveLastMileForReceipt(rawLine, matchedReceipt)
          : 0
        : rawLine.fulfillmentServiceFeeCny > 0
          ? roundMoney(rawLine.fulfillmentServiceFeeCny)
          : index === 0
            ? roundMoney(settlementParameters.lastMileFreightCny)
            : 0;

      const rawProductCost = selection
        ? roundMoney(selection.supplierPriceCny + selection.shippingCostCny)
        : null;

      let forwarderCost = 0;
      let lastMileFreight = 0;
      let productCost: number | null = null;
      let revenueCny = 0;
      let sunkCostCny = 0;
      let profitCny: number | null = null;

      if (isUnshippedCancel) {
        productCost = 0;
        profitCny = 0;
      } else if (isShippedLoss) {
        forwarderCost = rawForwarderCost;
        lastMileFreight = rawLastMile;
        productCost = rawProductCost;
        sunkCostCny = roundMoney((rawProductCost ?? 0) + forwarderCost + lastMileFreight);
        profitCny = rawProductCost === null
          ? null
          : roundMoney(-(rawProductCost + forwarderCost + lastMileFreight));
      } else {
        forwarderCost = rawForwarderCost;
        lastMileFreight = rawLastMile;
        productCost = rawProductCost;
        revenueCny = roundMoney(row.expectedIncomeUsd * rate);
        profitCny = rawProductCost === null
          ? null
          : roundMoney(revenueCny - rawProductCost - forwarderCost - lastMileFreight);
      }

      const createdMs = parseTimestampMs(row.orderCreatedAt);
      const signedMs = row.signedAt ? parseTimestampMs(row.signedAt) : null;
      const deliveryDays =
        createdMs !== null && signedMs !== null && signedMs >= createdMs
          ? (signedMs - createdMs) / MS_PER_DAY
          : null;

      enriched.push({
        prepared: item,
        hasAfterSale,
        isCancelled,
        isSigned,
        isValid,
        isUnshippedCancel,
        isShippedLoss,
        ledgerMatched,
        forwarderCostCny: forwarderCost,
        lastMileFreightCny: lastMileFreight,
        productCostCny: productCost,
        revenueCny,
        sunkCostCny,
        profitCny,
        deliveryDays,
      });
    }
  }

  // 1. Overview & profit summary
  let totalExpectedIncomeUsd = 0;
  let validExpectedIncomeUsd = 0;
  let afterSaleLossUsd = 0;
  let cancelledLossUsd = 0;
  let validLineCount = 0;
  let afterSaleLineCount = 0;
  let cancelledLineCount = 0;
  let signedLineCount = 0;
  const distinctOrders = new Set<string>();

  let validRevenueCny = 0;
  let productCostCny = 0;
  let totalForwarderCostCny = 0;
  let totalLastMileFreightCny = 0;
  let sunkAfterSaleCostCny = 0;
  let estimatedNetProfitCny = 0;
  let profitableValidRevenueCny = 0;
  let ledgerMatchedLineCount = 0;
  let unreconciledFreightLineCount = 0;
  let missingCostLineCount = 0;

  for (const e of enriched) {
    const { row } = e.prepared;
    if (!e.isUnshippedCancel) {
      totalExpectedIncomeUsd += row.expectedIncomeUsd;
    }
    if (row.orderNumber) {
      distinctOrders.add(`${row.storeId}|${row.orderNumber}`);
    }
    if (e.isSigned) signedLineCount += 1;
    if (e.hasAfterSale) {
      afterSaleLineCount += 1;
      afterSaleLossUsd += row.expectedIncomeUsd;
    } else if (e.isCancelled) {
      cancelledLineCount += 1;
      cancelledLossUsd += row.expectedIncomeUsd;
    } else {
      validLineCount += 1;
      validExpectedIncomeUsd += row.expectedIncomeUsd;
    }

    if (!e.isUnshippedCancel) {
      if (e.ledgerMatched) ledgerMatchedLineCount += 1;
      else unreconciledFreightLineCount += 1;
    }
    validRevenueCny += e.revenueCny;
    productCostCny += e.productCostCny ?? 0;
    totalForwarderCostCny += e.forwarderCostCny;
    totalLastMileFreightCny += e.lastMileFreightCny;
    sunkAfterSaleCostCny += e.sunkCostCny;
    if (e.profitCny === null) {
      missingCostLineCount += 1;
    } else {
      estimatedNetProfitCny += e.profitCny;
      if (e.isValid) profitableValidRevenueCny += e.revenueCny;
    }
  }

  const overview: AnalyticsOverview = {
    totalExpectedIncomeUsd: roundMoney(totalExpectedIncomeUsd),
    validExpectedIncomeUsd: roundMoney(validExpectedIncomeUsd),
    afterSaleLossUsd: roundMoney(afterSaleLossUsd),
    cancelledLossUsd: roundMoney(cancelledLossUsd),
    orderCount: distinctOrders.size,
    lineCount: enriched.length,
    validLineCount,
    afterSaleLineCount,
    cancelledLineCount,
    signedLineCount,
    afterSaleRatePct: roundPct(afterSaleLineCount, enriched.length),
    cancelRatePct: roundPct(cancelledLineCount, enriched.length),
    signRatePct: roundPct(signedLineCount, enriched.length),
    avgOrderValueUsd: distinctOrders.size > 0 ? roundMoney(totalExpectedIncomeUsd / distinctOrders.size) : 0,
    profit: {
      exchangeRateCnyPerUsd: rate,
      validRevenueCny: roundMoney(validRevenueCny),
      productCostCny: roundMoney(productCostCny),
      forwarderCostCny: roundMoney(totalForwarderCostCny),
      lastMileFreightCny: roundMoney(totalLastMileFreightCny),
      sunkAfterSaleCostCny: roundMoney(sunkAfterSaleCostCny),
      estimatedNetProfitCny: roundMoney(estimatedNetProfitCny),
      profitMarginPct:
        profitableValidRevenueCny > 0
          ? roundOneDecimal((estimatedNetProfitCny / profitableValidRevenueCny) * 100)
          : null,
      ledgerMatchedLineCount,
      unreconciledFreightLineCount,
      missingCostLineCount,
    },
  };

  // All known store names for cross-store expansion detection
  const allStoreNames = prepared.stores.map((s) => s.storeName).filter(Boolean);
  const totalStoresCount = allStoreNames.length;

  // 2. Products & specs diagnosis
  interface ProductAcc {
    productCode: string;
    productName: string;
    productImageUrl: string;
    sourceProductId: string;
    selectionId: string;
    storeNames: Set<string>;
    totalLineCount: number;
    validLineCount: number;
    afterSaleLineCount: number;
    cancelledLineCount: number;
    totalExpectedIncomeUsd: number;
    validExpectedIncomeUsd: number;
    nonCancelLines: number;
    ledgerLines: number;
    profitKnown: boolean;
    profitSumCny: number;
    profitableRevenueCny: number;
    missingCostLineCount: number;
    reasonCounts: Map<string, number>;
    specs: Map<
      string,
      {
        spec: string;
        size: string;
        totalLineCount: number;
        validLineCount: number;
        afterSaleLineCount: number;
        validExpectedIncomeUsd: number;
      }
    >;
  }

  const productMap = new Map<string, ProductAcc>();
  for (const e of enriched) {
    const { row, rawLine } = e.prepared;
    const codeKey = row.productCode.trim() || "未知货号";
    let acc = productMap.get(codeKey);
    if (!acc) {
      acc = {
        productCode: codeKey,
        productName: row.productName,
        productImageUrl: row.productImageUrl,
        sourceProductId: row.sourceProductId,
        selectionId: row.selectionId,
        storeNames: new Set(),
        totalLineCount: 0,
        validLineCount: 0,
        afterSaleLineCount: 0,
        cancelledLineCount: 0,
        totalExpectedIncomeUsd: 0,
        validExpectedIncomeUsd: 0,
        nonCancelLines: 0,
        ledgerLines: 0,
        profitKnown: false,
        profitSumCny: 0,
        profitableRevenueCny: 0,
        missingCostLineCount: 0,
        reasonCounts: new Map(),
        specs: new Map(),
      };
      productMap.set(codeKey, acc);
    }
    if (!acc.productName && row.productName) acc.productName = row.productName;
    if (!acc.productImageUrl && row.productImageUrl) acc.productImageUrl = row.productImageUrl;
    if (!acc.sourceProductId && row.sourceProductId) acc.sourceProductId = row.sourceProductId;
    if (!acc.selectionId && row.selectionId) acc.selectionId = row.selectionId;
    if (row.storeName) acc.storeNames.add(row.storeName);

    acc.totalLineCount += 1;
    acc.totalExpectedIncomeUsd += row.expectedIncomeUsd;
    if (e.hasAfterSale) {
      acc.afterSaleLineCount += 1;
      for (const ret of row.afterSales) {
        const reason = (ret.reason || ret.status || "未填原因").trim();
        acc.reasonCounts.set(reason, (acc.reasonCounts.get(reason) ?? 0) + 1);
      }
    } else if (e.isCancelled) {
      acc.cancelledLineCount += 1;
    } else {
      acc.validLineCount += 1;
      acc.validExpectedIncomeUsd += row.expectedIncomeUsd;
    }
    if (!e.isUnshippedCancel) {
      acc.nonCancelLines += 1;
      if (e.ledgerMatched) acc.ledgerLines += 1;
    }
    if (e.profitCny === null) {
      acc.missingCostLineCount += 1;
    } else {
      acc.profitKnown = true;
      acc.profitSumCny += e.profitCny;
      if (e.isValid) acc.profitableRevenueCny += e.revenueCny;
    }

    const specKey = row.spec.trim() || "默认规格";
    let specAcc = acc.specs.get(specKey);
    if (!specAcc) {
      specAcc = {
        spec: specKey,
        size: rawLine.size.trim(),
        totalLineCount: 0,
        validLineCount: 0,
        afterSaleLineCount: 0,
        validExpectedIncomeUsd: 0,
      };
      acc.specs.set(specKey, specAcc);
    }
    specAcc.totalLineCount += 1;
    if (e.hasAfterSale) specAcc.afterSaleLineCount += 1;
    else if (!e.isCancelled) {
      specAcc.validLineCount += 1;
      specAcc.validExpectedIncomeUsd += row.expectedIncomeUsd;
    }
  }

  const pseudoBestSellers: PseudoBestSellerAlert[] = [];
  const expansionCandidates: ExpansionCandidateAlert[] = [];
  const missingCostProducts: MissingCostProductAlert[] = [];

  const products: ProductDiagnosisItem[] = [...productMap.values()]
    .map((acc) => {
      const storeNames = [...acc.storeNames].sort((a, b) =>
        a.localeCompare(b, "zh-CN", { numeric: true }),
      );
      const afterSaleRatePct = roundPct(acc.afterSaleLineCount, acc.totalLineCount);
      const cancelRatePct = roundPct(acc.cancelledLineCount, acc.totalLineCount);
      const freightReconciliation: FreightReconciliationStatus =
        acc.nonCancelLines === 0 || acc.ledgerLines === 0
          ? "unreconciled"
          : acc.ledgerLines >= acc.nonCancelLines
            ? "full_ledger"
            : "partial_ledger";
      const estimatedNetProfitCny = acc.profitKnown ? roundMoney(acc.profitSumCny) : null;
      const profitMarginPct =
        acc.profitKnown && acc.profitableRevenueCny > 0
          ? roundOneDecimal((acc.profitSumCny / acc.profitableRevenueCny) * 100)
          : null;
      const topReason = topReasonFromCounts(acc.reasonCounts);

      const tags: ProductDiagnosisTag[] = [];
      const isNegativeProfit = estimatedNetProfitCny !== null && estimatedNetProfitCny < 0;
      const isPseudoBestSeller =
        acc.totalLineCount >= thresholds.pseudoBestSellerMinLines
        && (afterSaleRatePct >= thresholds.pseudoBestSellerAfterSaleRatePct || isNegativeProfit);
      const missingStoreNames =
        totalStoresCount > 1
          ? allStoreNames.filter((name) => !acc.storeNames.has(name))
          : [];
      const isExpandable =
        totalStoresCount > 1
        && missingStoreNames.length > 0
        && acc.validLineCount >= thresholds.expansionMinValidLines
        && afterSaleRatePct < thresholds.expansionMaxAfterSaleRatePct;

      if (isPseudoBestSeller) tags.push("pseudo_bestseller");
      if (isNegativeProfit) tags.push("negative_profit");
      if (isExpandable) tags.push("expandable");
      if (
        !isPseudoBestSeller
        && !isNegativeProfit
        && acc.validLineCount >= thresholds.expansionMinValidLines
        && afterSaleRatePct < thresholds.expansionMaxAfterSaleRatePct
      ) {
        tags.push("star");
      }

      if (isPseudoBestSeller) {
        const classified = topReason
          ? classifyAfterSaleReason(topReason)
          : { suggestedAction: "核查成本定价与退货原因，控制投放或考虑下架" };
        pseudoBestSellers.push({
          productCode: acc.productCode,
          productName: acc.productName,
          productImageUrl: acc.productImageUrl,
          sourceProductId: acc.sourceProductId,
          totalLineCount: acc.totalLineCount,
          afterSaleLineCount: acc.afterSaleLineCount,
          afterSaleRatePct,
          estimatedNetProfitCny,
          topReason,
          suggestedAction: isNegativeProfit && afterSaleRatePct < thresholds.pseudoBestSellerAfterSaleRatePct
            ? "预估净利为负，请复核供货价、运费及促销折扣"
            : classified.suggestedAction,
        });
      }

      if (isExpandable) {
        expansionCandidates.push({
          productCode: acc.productCode,
          productName: acc.productName,
          productImageUrl: acc.productImageUrl,
          sourceProductId: acc.sourceProductId,
          validLineCount: acc.validLineCount,
          afterSaleLineCount: acc.afterSaleLineCount,
          afterSaleRatePct,
          validExpectedIncomeUsd: roundMoney(acc.validExpectedIncomeUsd),
          estimatedNetProfitCny,
          activeStoreNames: storeNames,
          missingStoreNames,
        });
      }

      if (acc.missingCostLineCount > 0) {
        missingCostProducts.push({
          productCode: acc.productCode,
          productName: acc.productName,
          lineCount: acc.missingCostLineCount,
          validExpectedIncomeUsd: roundMoney(acc.validExpectedIncomeUsd),
        });
      }

      const specs: ProductSpecDiagnosisItem[] = [...acc.specs.values()]
        .map((s) => ({
          spec: s.spec,
          size: s.size,
          totalLineCount: s.totalLineCount,
          validLineCount: s.validLineCount,
          afterSaleLineCount: s.afterSaleLineCount,
          afterSaleRatePct: roundPct(s.afterSaleLineCount, s.totalLineCount),
          validExpectedIncomeUsd: roundMoney(s.validExpectedIncomeUsd),
        }))
        .sort((a, b) => b.totalLineCount - a.totalLineCount || a.spec.localeCompare(b.spec));

      return {
        productCode: acc.productCode,
        productName: acc.productName,
        productImageUrl: acc.productImageUrl,
        sourceProductId: acc.sourceProductId,
        selectionId: acc.selectionId,
        storeCount: storeNames.length,
        storeNames,
        totalLineCount: acc.totalLineCount,
        validLineCount: acc.validLineCount,
        afterSaleLineCount: acc.afterSaleLineCount,
        cancelledLineCount: acc.cancelledLineCount,
        totalExpectedIncomeUsd: roundMoney(acc.totalExpectedIncomeUsd),
        validExpectedIncomeUsd: roundMoney(acc.validExpectedIncomeUsd),
        afterSaleRatePct,
        cancelRatePct,
        freightReconciliation,
        estimatedNetProfitCny,
        profitMarginPct,
        missingCostLineCount: acc.missingCostLineCount,
        topReason,
        tags,
        specs,
      };
    })
    .sort(
      (a, b) =>
        b.validExpectedIncomeUsd - a.validExpectedIncomeUsd
        || b.totalLineCount - a.totalLineCount
        || a.productCode.localeCompare(b.productCode),
    );

  pseudoBestSellers.sort(
    (a, b) => b.afterSaleLineCount - a.afterSaleLineCount || b.afterSaleRatePct - a.afterSaleRatePct,
  );
  expansionCandidates.sort(
    (a, b) => b.validExpectedIncomeUsd - a.validExpectedIncomeUsd || b.validLineCount - a.validLineCount,
  );
  missingCostProducts.sort(
    (a, b) => b.lineCount - a.lineCount || b.validExpectedIncomeUsd - a.validExpectedIncomeUsd,
  );

  // 3. After-sales reason attribution & cross-month lag
  const reasonMap = new Map<
    string,
    { lineCount: number; lossUsd: number; productCounts: Map<string, number> }
  >();
  let totalReasonOccurrences = 0;
  let sameMonthCount = 0;
  let nextMonthCount = 0;
  let twoMonthsLaterCount = 0;
  const orderToAfterSaleDays: number[] = [];
  const signToAfterSaleDays: number[] = [];

  for (const e of enriched) {
    if (!e.hasAfterSale) continue;
    const { row } = e.prepared;
    const primaryReturn = row.afterSales[0]!;
    const reasonText = (primaryReturn.reason || primaryReturn.status || "未填原因").trim();
    let rAcc = reasonMap.get(reasonText);
    if (!rAcc) {
      rAcc = { lineCount: 0, lossUsd: 0, productCounts: new Map() };
      reasonMap.set(reasonText, rAcc);
    }
    rAcc.lineCount += 1;
    rAcc.lossUsd += row.expectedIncomeUsd;
    const pCode = row.productCode.trim() || "未知货号";
    rAcc.productCounts.set(pCode, (rAcc.productCounts.get(pCode) ?? 0) + 1);
    totalReasonOccurrences += 1;

    const orderMonth = formatUsPacificMonthKey(row.orderCreatedAt);
    const returnMonth = formatUsPacificMonthKey(primaryReturn.afterSaleAt);
    if (orderMonth && returnMonth) {
      if (returnMonth === orderMonth) sameMonthCount += 1;
      else if (returnMonth === shiftMonthKey(orderMonth, 1)) nextMonthCount += 1;
      else if (returnMonth >= shiftMonthKey(orderMonth, 2)) twoMonthsLaterCount += 1;
    }

    const orderMs = parseTimestampMs(row.orderCreatedAt);
    const returnMs = parseTimestampMs(primaryReturn.afterSaleAt);
    const signMs = row.signedAt ? parseTimestampMs(row.signedAt) : null;
    if (orderMs !== null && returnMs !== null && returnMs >= orderMs) {
      orderToAfterSaleDays.push((returnMs - orderMs) / MS_PER_DAY);
    }
    if (signMs !== null && returnMs !== null && returnMs >= signMs) {
      signToAfterSaleDays.push((returnMs - signMs) / MS_PER_DAY);
    }
  }

  const byReason: AfterSaleReasonItem[] = [...reasonMap.entries()]
    .map(([reason, acc]) => {
      const classified = classifyAfterSaleReason(reason);
      const topProductCodes = [...acc.productCounts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 3)
        .map(([code]) => code);
      return {
        reason,
        category: classified.category,
        categoryLabel: classified.categoryLabel,
        lineCount: acc.lineCount,
        sharePct: roundPct(acc.lineCount, totalReasonOccurrences),
        lossUsd: roundMoney(acc.lossUsd),
        topProductCodes,
        suggestedAction: classified.suggestedAction,
      };
    })
    .sort((a, b) => b.lineCount - a.lineCount || b.lossUsd - a.lossUsd);

  // 4. Multi-store comparison & daily trend
  interface StoreAcc {
    storeId: string;
    storeName: string;
    orders: Set<string>;
    lineCount: number;
    validLineCount: number;
    totalExpectedIncomeUsd: number;
    validExpectedIncomeUsd: number;
    afterSaleLineCount: number;
    cancelledLineCount: number;
    signedLineCount: number;
    productRevenue: Map<string, number>;
    profitKnown: boolean;
    profitSumCny: number;
    missingCostLineCount: number;
  }

  const storeAccMap = new Map<string, StoreAcc>();
  const dailyMap = new Map<
    string,
    {
      orders: Set<string>;
      lineCount: number;
      totalExpectedIncomeUsd: number;
      validExpectedIncomeUsd: number;
      afterSaleLineCount: number;
    }
  >();

  for (const e of enriched) {
    const { row } = e.prepared;
    const sKey = row.storeId || row.storeName;
    let sAcc = storeAccMap.get(sKey);
    if (!sAcc) {
      sAcc = {
        storeId: row.storeId,
        storeName: row.storeName,
        orders: new Set(),
        lineCount: 0,
        validLineCount: 0,
        totalExpectedIncomeUsd: 0,
        validExpectedIncomeUsd: 0,
        afterSaleLineCount: 0,
        cancelledLineCount: 0,
        signedLineCount: 0,
        productRevenue: new Map(),
        profitKnown: false,
        profitSumCny: 0,
        missingCostLineCount: 0,
      };
      storeAccMap.set(sKey, sAcc);
    }
    if (row.orderNumber) sAcc.orders.add(row.orderNumber);
    sAcc.lineCount += 1;
    sAcc.totalExpectedIncomeUsd += row.expectedIncomeUsd;
    if (e.isSigned) sAcc.signedLineCount += 1;
    if (e.hasAfterSale) {
      sAcc.afterSaleLineCount += 1;
    } else if (e.isCancelled) {
      sAcc.cancelledLineCount += 1;
    } else {
      sAcc.validLineCount += 1;
      sAcc.validExpectedIncomeUsd += row.expectedIncomeUsd;
      const pCode = row.productCode.trim() || "未知货号";
      sAcc.productRevenue.set(pCode, (sAcc.productRevenue.get(pCode) ?? 0) + row.expectedIncomeUsd);
    }
    if (e.profitCny === null) {
      sAcc.missingCostLineCount += 1;
    } else {
      sAcc.profitKnown = true;
      sAcc.profitSumCny += e.profitCny;
    }

    if (row.orderDateUs) {
      let dAcc = dailyMap.get(row.orderDateUs);
      if (!dAcc) {
        dAcc = {
          orders: new Set(),
          lineCount: 0,
          totalExpectedIncomeUsd: 0,
          validExpectedIncomeUsd: 0,
          afterSaleLineCount: 0,
        };
        dailyMap.set(row.orderDateUs, dAcc);
      }
      if (row.orderNumber) dAcc.orders.add(`${row.storeId}|${row.orderNumber}`);
      dAcc.lineCount += 1;
      dAcc.totalExpectedIncomeUsd += row.expectedIncomeUsd;
      if (e.hasAfterSale) dAcc.afterSaleLineCount += 1;
      else if (!e.isCancelled) dAcc.validExpectedIncomeUsd += row.expectedIncomeUsd;
    }
  }

  const byStore: StoreComparisonItem[] = [...storeAccMap.values()]
    .map((acc) => {
      const top3Usd = [...acc.productRevenue.values()]
        .sort((a, b) => b - a)
        .slice(0, 3)
        .reduce((sum, v) => sum + v, 0);
      return {
        storeId: acc.storeId,
        storeName: acc.storeName,
        orderCount: acc.orders.size,
        lineCount: acc.lineCount,
        validLineCount: acc.validLineCount,
        totalExpectedIncomeUsd: roundMoney(acc.totalExpectedIncomeUsd),
        validExpectedIncomeUsd: roundMoney(acc.validExpectedIncomeUsd),
        avgOrderValueUsd:
          acc.orders.size > 0 ? roundMoney(acc.totalExpectedIncomeUsd / acc.orders.size) : 0,
        afterSaleLineCount: acc.afterSaleLineCount,
        afterSaleRatePct: roundPct(acc.afterSaleLineCount, acc.lineCount),
        cancelRatePct: roundPct(acc.cancelledLineCount, acc.lineCount),
        signRatePct: roundPct(acc.signedLineCount, acc.lineCount),
        top3ConcentrationPct: roundPct(top3Usd, acc.validExpectedIncomeUsd),
        estimatedNetProfitCny: acc.profitKnown ? roundMoney(acc.profitSumCny) : null,
        missingCostLineCount: acc.missingCostLineCount,
      };
    })
    .sort((a, b) => b.validExpectedIncomeUsd - a.validExpectedIncomeUsd || a.storeName.localeCompare(b.storeName, "zh-CN", { numeric: true }));

  const dailyTrend: DailyTrendPoint[] = [...dailyMap.entries()]
    .map(([dateUs, acc]) => ({
      dateUs,
      orderCount: acc.orders.size,
      lineCount: acc.lineCount,
      totalExpectedIncomeUsd: roundMoney(acc.totalExpectedIncomeUsd),
      validExpectedIncomeUsd: roundMoney(acc.validExpectedIncomeUsd),
      afterSaleLineCount: acc.afterSaleLineCount,
    }))
    .sort((a, b) => a.dateUs.localeCompare(b.dateUs));

  // 5. Fulfillment mode, US states & overdue unsigned orders
  const modeMap = new Map<
    string,
    { lineCount: number; signedLineCount: number; afterSaleLineCount: number; deliveryDays: number[] }
  >();
  const stateMap = new Map<
    string,
    {
      lineCount: number;
      validExpectedIncomeUsd: number;
      afterSaleLineCount: number;
      deliveryDays: number[];
    }
  >();
  const allOverdueOrders: OverdueOrderItem[] = [];

  for (const e of enriched) {
    const { row, rawLine } = e.prepared;
    const mode = row.fulfillmentMode || "未识别";
    let mAcc = modeMap.get(mode);
    if (!mAcc) {
      mAcc = { lineCount: 0, signedLineCount: 0, afterSaleLineCount: 0, deliveryDays: [] };
      modeMap.set(mode, mAcc);
    }
    mAcc.lineCount += 1;
    if (e.isSigned) mAcc.signedLineCount += 1;
    if (e.hasAfterSale) mAcc.afterSaleLineCount += 1;
    if (e.deliveryDays !== null) mAcc.deliveryDays.push(e.deliveryDays);

    const state = rawLine.state.trim().toUpperCase();
    if (state) {
      let stAcc = stateMap.get(state);
      if (!stAcc) {
        stAcc = { lineCount: 0, validExpectedIncomeUsd: 0, afterSaleLineCount: 0, deliveryDays: [] };
        stateMap.set(state, stAcc);
      }
      stAcc.lineCount += 1;
      if (e.hasAfterSale) stAcc.afterSaleLineCount += 1;
      else if (!e.isCancelled) stAcc.validExpectedIncomeUsd += row.expectedIncomeUsd;
      if (e.deliveryDays !== null) stAcc.deliveryDays.push(e.deliveryDays);
    }

    if (!e.isCancelled && !e.isSigned && !e.hasAfterSale) {
      const createdMs = parseTimestampMs(row.orderCreatedAt);
      if (createdMs !== null) {
        const daysSinceOrder = Math.floor((nowMs - createdMs) / MS_PER_DAY);
        if (daysSinceOrder > thresholds.overdueUnsignedDays) {
          allOverdueOrders.push({
            lineId: row.lineId,
            storeId: row.storeId,
            storeName: row.storeName,
            orderNumber: row.orderNumber,
            productCode: row.productCode,
            orderStatus: row.orderStatus,
            orderDateUs: row.orderDateUs,
            fulfillmentMode: mode,
            daysSinceOrder,
            expectedIncomeUsd: row.expectedIncomeUsd,
            state: state || "—",
          });
        }
      }
    }
  }

  const byMode: FulfillmentModeItem[] = [...modeMap.entries()]
    .map(([fulfillmentMode, acc]) => ({
      fulfillmentMode,
      lineCount: acc.lineCount,
      signedLineCount: acc.signedLineCount,
      signRatePct: roundPct(acc.signedLineCount, acc.lineCount),
      afterSaleLineCount: acc.afterSaleLineCount,
      afterSaleRatePct: roundPct(acc.afterSaleLineCount, acc.lineCount),
      avgDeliveryDays: average(acc.deliveryDays),
    }))
    .sort((a, b) => b.lineCount - a.lineCount);

  const byState: FulfillmentStateItem[] = [...stateMap.entries()]
    .map(([state, acc]) => ({
      state,
      lineCount: acc.lineCount,
      validExpectedIncomeUsd: roundMoney(acc.validExpectedIncomeUsd),
      afterSaleLineCount: acc.afterSaleLineCount,
      afterSaleRatePct: roundPct(acc.afterSaleLineCount, acc.lineCount),
      avgDeliveryDays: average(acc.deliveryDays),
    }))
    .sort((a, b) => b.lineCount - a.lineCount || b.validExpectedIncomeUsd - a.validExpectedIncomeUsd)
    .slice(0, 15);

  allOverdueOrders.sort(
    (a, b) => b.daysSinceOrder - a.daysSinceOrder || b.expectedIncomeUsd - a.expectedIncomeUsd,
  );

  return {
    month: prepared.month,
    cutoffDateUs: prepared.cutoffDateUs,
    availableMonths: prepared.availableMonths,
    availableStores: prepared.stores,
    thresholds,
    totalStoresCount,
    overview,
    products,
    afterSales: {
      byReason,
      crossMonthLag: {
        sameMonthCount,
        nextMonthCount,
        twoMonthsLaterCount,
        avgDaysFromOrderToAfterSale: average(orderToAfterSaleDays),
        avgDaysFromSignToAfterSale: average(signToAfterSaleDays),
      },
    },
    stores: {
      byStore,
      dailyTrend,
    },
    fulfillment: {
      byMode,
      byState,
      overdueOrders: allOverdueOrders.slice(0, 100),
    },
    alerts: {
      pseudoBestSellers,
      expansionCandidates,
      overdueTotalCount: allOverdueOrders.length,
      missingCostProducts: missingCostProducts.slice(0, 20),
    },
  };
}
