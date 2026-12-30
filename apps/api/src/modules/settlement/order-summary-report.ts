import {
  formatChinaDateTime,
  formatUsPacificDateKey,
  formatUsPacificDateTime,
  formatUsPacificMonthKey,
  getCurrentUsPacificMonth,
  getUsPacificTMinusOneCutoff,
  parseTimestampMs,
  shiftMonthKey,
} from "./order-sync-schedule.js";
import type { SelectionPricing } from "./ports.js";
import type { OfficialOrderLineRow } from "./store.js";

export interface ReturnCaseWithItems {
  returnId: string;
  storeId: string;
  storeName: string;
  returnNumber: string;
  orderNumber: string;
  status: string;
  returnPackageStatus?: string;
  reason: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string;
  currency: string;
  refundAmount: number;
  carrier: string;
  trackingNumber: string;
  syncedAt: string;
  items: Array<{
    itemId: string;
    orderLineId: string;
    productId: string;
    productCode: string;
    productName: string;
    sku: string;
    spec: string;
    quantity: number;
  }>;
}

export interface OrderSummaryAfterSale {
  returnId: string;
  returnNumber: string;
  status: string;
  returnPackageStatus: string;
  afterSaleAt: string;
  afterSaleAtUs: string;
  afterSaleAtChina: string;
  afterSaleDateUs: string;
  reason: string;
  currency: string;
  refundAmount: number;
  carrier: string;
  trackingNumber: string;
}

export interface OrderSummaryRow {
  lineId: string;
  productImageUrl: string;
  sourceProductId: string;
  selectionId: string;
  storeId: string;
  storeName: string;
  orderNumber: string;
  orderStatus: string;
  productCode: string;
  productName: string;
  spec: string;
  orderCreatedAt: string;
  orderCreatedAtUs: string;
  orderCreatedAtChina: string;
  orderDateUs: string;
  fulfillmentMode: string;
  signedAt: string;
  signedAtUs: string;
  signedAtChina: string;
  expectedIncomeUsd: number;
  shippingSubsidyUsd: number | null;
  fulfillmentFeeUsd: number | null;
  netExpectedIncomeUsd: number;
  isSecondaryOrderLine: boolean;
  afterSales: OrderSummaryAfterSale[];
  afterSaleNumber: string;
  afterSaleAtUs: string;
  afterSaleAtChina: string;
  afterSaleReason: string;
  isUnshippedCancel: boolean;
  isExcludedFromValidIncome: boolean;
}

export interface OrderSummaryMetrics {
  totalExpectedIncomeUsd: number;
  totalShippingSubsidyUsd: number;
  totalFulfillmentFeeUsd: number;
  totalNetExpectedIncomeUsd: number;
  validExpectedIncomeUsd: number;
  validNetExpectedIncomeUsd: number;
  orderCount: number;
  lineCount: number;
  afterSaleLineCount: number;
}

export interface OrderSummaryFilter {
  month?: string;
  productCode?: string;
  orderNumber?: string;
  storeId?: string;
  orderDateFrom?: string;
  orderDateTo?: string;
  afterSaleDateFrom?: string;
  afterSaleDateTo?: string;
  page?: number;
  pageSize?: number;
}

export interface OrderSummaryReportResult {
  month: string;
  cutoffDateUs: string;
  cutoffIso: string;
  availableMonths: string[];
  stores: Array<{ storeId: string; storeName: string }>;
  summary: OrderSummaryMetrics;
  items: OrderSummaryRow[];
  total: number;
  page: number;
  pageSize: number;
}

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function formatFulfillmentModeDisplay(fulfillmentMode: string | undefined, stockMark: string): string {
  const mode = (fulfillmentMode ?? "").trim();
  if (mode && !/^\d+$/.test(mode)) return mode;
  if (mode === "1") return "平台物流";
  if (mode === "2") return "商家自发货";
  if (mode === "4") return "自送自提";
  if (mode === "21") return "上门查货";
  const fallback = stockMark.trim();
  if (!fallback || /^\d+$/.test(fallback)) return "";
  return fallback;
}

function normalizeCode(value: string): string {
  return value.trim().toLowerCase();
}

export function isCancelledOrRefundedStatus(status: string): boolean {
  const lowered = status.trim().toLowerCase();
  return (
    status.includes("退款")
    || status.includes("取消")
    || status.includes("拒收")
    || lowered.includes("refund")
    || lowered.includes("cancel")
  );
}

export function isUnshippedCancelledOrderLine(
  line: Pick<OfficialOrderLineRow, "orderStatus" | "trackingNumber" | "signedAt">,
  hasAfterSale: boolean,
): boolean {
  const status = line.orderStatus.trim();
  if (!status) return false;
  if (status === "揽收前已取消") return true;
  return (
    isCancelledOrRefundedStatus(status)
    && !hasAfterSale
    && !line.trackingNumber.trim()
    && !(line.signedAt ?? "").trim()
  );
}

/**
 * 判断某售后单是否位于订单所在自然月及之后 2 个月的 3 个月关联窗口内。
 * 例：12 月产生的售后单，可对应 12 月、11 月、10 月的订单（即订单月 <= 售后月 <= 订单月+2）。
 */
function isReturnWithinThreeMonthWindow(orderMonth: string, returnMonth: string): boolean {
  if (!orderMonth || !returnMonth) return true;
  const maxReturnMonth = shiftMonthKey(orderMonth, 2);
  return returnMonth >= orderMonth && returnMonth <= maxReturnMonth;
}

function doesReturnMatchOrderLine(
  returnCase: ReturnCaseWithItems,
  line: OfficialOrderLineRow,
): "exact" | "order_only" | "no" {
  if (returnCase.items.length === 0) return "order_only";
  const lineProductId = normalizeCode(line.productId);
  const lineSku = normalizeCode(line.sheinSku);
  const lineCode = normalizeCode(line.productCode);
  const lineSpec = normalizeCode(line.spec);

  for (const item of returnCase.items) {
    const itemProductId = normalizeCode(item.productId);
    const itemSku = normalizeCode(item.sku);
    const itemCode = normalizeCode(item.productCode);
    const itemSpec = normalizeCode(item.spec);

    if (lineProductId && itemProductId && lineProductId === itemProductId) return "exact";
    if (lineSku && itemSku && lineSku === itemSku) return "exact";
    if (lineCode && itemCode && lineCode === itemCode) {
      if (!lineSpec || !itemSpec || lineSpec === itemSpec) return "exact";
    }
  }
  return "no";
}

const AFTER_SALE_REASON_ZH_MAP: Record<string, string> = {
  "size too small": "尺码偏小",
  "size runs small": "尺码偏小",
  "size too big": "尺码偏大",
  "size runs big": "尺码偏大",
  "size too large": "尺码偏大",
  "no longer needed": "不想要了",
  "don't need it anymore": "不想要了",
  "do not need it": "不想要了",
  "changed my mind": "不想要了",
  "product quality issues": "商品质量问题",
  "poor quality": "商品质量问题",
  "defective": "商品质量问题",
  "defective item": "商品质量问题",
  "product does not match the page description": "与页面描述不符",
  "not as described": "与页面描述不符",
  "item not as described": "与页面描述不符",
  "arrive too late so i don't need it": "物流太慢/到货太晚不想要了",
  "arrived too late so i don't need it": "物流太慢/到货太晚不想要了",
  "late delivery": "物流太慢/到货太晚不想要了",
  "shipping too slow": "物流太慢/到货太晚不想要了",
  "merchant shipped wrong item": "商家发错货",
  "received incomplete items (including missing accessories)": "少件/缺少配件",
  "missing item": "少件/缺少配件",
  "missing items": "少件/缺少配件",
  "whole order is wrong": "整单发错",
  "wrong product": "发错商品",
  "wrong item": "发错商品",
  "wrong size": "尺码发错",
  "wrong color": "颜色发错",
  "undelivered and returned": "未妥投退回",
  "damaged": "商品破损",
  "item arrived damaged": "商品破损",
  "product damaged": "商品破损",
  "package not received": "未收到包裹",
  "not received": "未收到包裹",
};

function translateReasonSegment(segment: string): string {
  const trimmed = segment.trim();
  if (!trimmed) return "";
  if (/[\u4e00-\u9fff]/.test(trimmed)) return trimmed;
  const lowered = trimmed.toLowerCase();
  const exact = AFTER_SALE_REASON_ZH_MAP[lowered];
  if (exact) return exact;
  if (/size.*(small|tight)/.test(lowered)) return "尺码偏小";
  if (/size.*(big|large|loose)/.test(lowered)) return "尺码偏大";
  if (/quality|defect/.test(lowered)) return "商品质量问题";
  if (/not match.*description|not as described/.test(lowered)) return "与页面描述不符";
  if (/late|too slow/.test(lowered)) return "物流太慢/到货太晚不想要了";
  if (/no longer needed|don't need|changed my mind/.test(lowered)) return "不想要了";
  if (/incomplete|missing/.test(lowered)) return "少件/缺少配件";
  if (/whole order.*wrong/.test(lowered)) return "整单发错";
  if (/wrong.*(item|product)/.test(lowered)) return "发错商品";
  if (/wrong.*size/.test(lowered)) return "尺码发错";
  if (/wrong.*color/.test(lowered)) return "颜色发错";
  if (/undelivered.*return/.test(lowered)) return "未妥投退回";
  if (/damaged/.test(lowered)) return "商品破损";
  if (/not received/.test(lowered)) return "未收到包裹";
  return trimmed;
}

export function translateAfterSaleReasonToZh(reason: string): string {
  if (!reason) return "";
  const parts = reason
    .split(/[;；]/)
    .map(translateReasonSegment)
    .filter(Boolean);
  return [...new Set(parts)].join("；");
}

function toSummaryAfterSale(ret: ReturnCaseWithItems): OrderSummaryAfterSale {
  const afterSaleAt = ret.createdAt || ret.updatedAt || "";
  return {
    returnId: ret.returnId,
    returnNumber: ret.returnNumber || ret.returnId,
    status: ret.status,
    returnPackageStatus: ret.returnPackageStatus ?? "",
    afterSaleAt,
    afterSaleAtUs: formatUsPacificDateTime(afterSaleAt),
    afterSaleAtChina: formatChinaDateTime(afterSaleAt),
    afterSaleDateUs: formatUsPacificDateKey(afterSaleAt),
    reason: translateAfterSaleReasonToZh(ret.reason),
    currency: ret.currency || "USD",
    refundAmount: ret.refundAmount,
    carrier: ret.carrier ?? "",
    trackingNumber: ret.trackingNumber ?? "",
  };
}

export interface PreparedOrderSummaryRow {
  row: OrderSummaryRow;
  rawLine: OfficialOrderLineRow;
  selection: SelectionPricing | undefined;
}

export interface PreparedOrderSummaryData {
  month: string;
  cutoffDateUs: string;
  cutoffIso: string;
  availableMonths: string[];
  stores: Array<{ storeId: string; storeName: string }>;
  preparedRows: PreparedOrderSummaryRow[];
}

export function prepareOrderSummaryData(input: {
  officialLines: OfficialOrderLineRow[];
  returnCases: ReturnCaseWithItems[];
  selections: SelectionPricing[];
  knownStores?: Array<{ storeId: string; storeName: string }>;
  filter?: OrderSummaryFilter;
  now?: Date;
}): PreparedOrderSummaryData {
  const now = input.now ?? new Date();
  const currentMonth = getCurrentUsPacificMonth(now);
  const { dateKey: cutoffDateUs, cutoffIso } = getUsPacificTMinusOneCutoff(now);
  const requestedMonth = input.filter?.month?.trim();
  const targetMonth = requestedMonth && /^\d{4}-\d{2}$/.test(requestedMonth)
    ? requestedMonth
    : currentMonth;

  // 收集可用自然月列表（始终包含当月、前两个月及历史有订单的月份）
  const monthSet = new Set<string>([
    currentMonth,
    shiftMonthKey(currentMonth, -1),
    shiftMonthKey(currentMonth, -2),
    targetMonth,
  ]);
  const storeMap = new Map<string, string>();
  for (const store of input.knownStores ?? []) {
    if (store.storeId) storeMap.set(store.storeId, store.storeName || store.storeId);
  }

  for (const line of input.officialLines) {
    const lineMonth = formatUsPacificMonthKey(line.orderCreatedAt);
    if (lineMonth) monthSet.add(lineMonth);
    if (line.storeId && !storeMap.has(line.storeId)) {
      storeMap.set(line.storeId, line.storeName || line.storeId);
    }
  }

  const availableMonths = [...monthSet].sort((a, b) => b.localeCompare(a));
  const stores = [...storeMap.entries()]
    .map(([storeId, storeName]) => ({ storeId, storeName }))
    .sort((a, b) => a.storeName.localeCompare(b.storeName, "zh-CN", { numeric: true }));

  // 选品库按 productCode 建立索引，用于在 SHEIN 图片缺失时回退展示选品图
  const selectionByCode = new Map<string, SelectionPricing>();
  for (const sel of input.selections) {
    const key = normalizeCode(sel.productCode);
    if (key && !selectionByCode.has(key)) {
      selectionByCode.set(key, sel);
    }
  }

  // 售后单按 (storeId, orderNumber) 分组；同时建立仅按 orderNumber 的兜底索引
  const returnsByStoreOrder = new Map<string, ReturnCaseWithItems[]>();
  const returnsByOrderOnly = new Map<string, ReturnCaseWithItems[]>();
  for (const ret of input.returnCases) {
    const storeOrderKey = `${ret.storeId}|${ret.orderNumber}`;
    const byStore = returnsByStoreOrder.get(storeOrderKey);
    if (byStore) byStore.push(ret);
    else returnsByStoreOrder.set(storeOrderKey, [ret]);

    if (ret.orderNumber) {
      const byOrder = returnsByOrderOnly.get(ret.orderNumber);
      if (byOrder) byOrder.push(ret);
      else returnsByOrderOnly.set(ret.orderNumber, [ret]);
    }
  }

  // 筛选目标自然月内的订单行
  const monthLines = input.officialLines.filter(
    (line) => formatUsPacificMonthKey(line.orderCreatedAt) === targetMonth,
  );

  // 为每条订单行匹配售后单（覆盖订单月及之后 2 个月的 3 个月跨月关联窗口）
  const linesByOrderKey = new Map<string, OfficialOrderLineRow[]>();
  for (const line of monthLines) {
    const key = `${line.storeId}|${line.orderNumber}`;
    const list = linesByOrderKey.get(key);
    if (list) list.push(line);
    else linesByOrderKey.set(key, [line]);
  }

  const matchedReturnsByLineId = new Map<string, OrderSummaryAfterSale[]>();
  for (const [orderKey, orderLines] of linesByOrderKey.entries()) {
    const firstLine = orderLines[0]!;
    const candidates = (
      returnsByStoreOrder.get(orderKey)
      ?? (firstLine.storeId === "" ? returnsByOrderOnly.get(firstLine.orderNumber) : undefined)
      ?? []
    ).filter((ret) => {
      const returnMonth = formatUsPacificMonthKey(ret.createdAt || ret.updatedAt);
      return isReturnWithinThreeMonthWindow(targetMonth, returnMonth);
    });

    for (const ret of candidates) {
      const exactLines: OfficialOrderLineRow[] = [];
      for (const line of orderLines) {
        if (doesReturnMatchOrderLine(ret, line) === "exact") {
          exactLines.push(line);
        }
      }
      const targets = exactLines.length > 0 ? exactLines : orderLines;
      const summaryAfterSale = toSummaryAfterSale(ret);
      for (const target of targets) {
        const list = matchedReturnsByLineId.get(target.lineId);
        if (list) list.push(summaryAfterSale);
        else matchedReturnsByLineId.set(target.lineId, [summaryAfterSale]);
      }
    }
  }

  // 标记同单多件中的非首行，方便前端在订单级运补/同包履约费为 0 时展示友好说明
  const primaryLineIdByOrderKey = new Map<string, string>();
  for (const [orderKey, orderLines] of linesByOrderKey.entries()) {
    if (orderLines.length > 1) {
      const sorted = [...orderLines].sort(
        (a, b) => a.sourceRow - b.sourceRow || a.lineId.localeCompare(b.lineId),
      );
      primaryLineIdByOrderKey.set(orderKey, sorted[0]!.lineId);
    }
  }

  // 组装展示行
  let preparedRows: PreparedOrderSummaryRow[] = monthLines.map((line) => {
    const afterSales = (matchedReturnsByLineId.get(line.lineId) ?? []).sort((a, b) => {
      const timeA = parseTimestampMs(a.afterSaleAt) ?? 0;
      const timeB = parseTimestampMs(b.afterSaleAt) ?? 0;
      return timeB - timeA || b.returnNumber.localeCompare(a.returnNumber);
    });
    const selection = selectionByCode.get(normalizeCode(line.productCode));
    const orderCreatedAtUs = formatUsPacificDateTime(line.orderCreatedAt);
    const orderDateUs = formatUsPacificDateKey(line.orderCreatedAt);
    const signedAt = line.signedAt ?? "";
    const hasAfterSale = afterSales.length > 0;
    const isUnshippedCancel = isUnshippedCancelledOrderLine(line, hasAfterSale);
    const isExcluded = isCancelledOrRefundedStatus(line.orderStatus) || hasAfterSale;
    const expectedIncomeUsd = roundMoney(line.expectedIncomeUsd);
    const shippingSubsidyUsd =
      line.shippingSubsidyUsd === null || line.shippingSubsidyUsd === undefined
        ? null
        : roundMoney(line.shippingSubsidyUsd);
    const fulfillmentFeeUsd =
      line.fulfillmentFeeUsd === null || line.fulfillmentFeeUsd === undefined
        ? null
        : roundMoney(line.fulfillmentFeeUsd);
    const netExpectedIncomeUsd = roundMoney(
      expectedIncomeUsd + (shippingSubsidyUsd ?? 0) - (fulfillmentFeeUsd ?? 0),
    );
    const orderKey = `${line.storeId}|${line.orderNumber}`;
    const primaryLineId = primaryLineIdByOrderKey.get(orderKey);
    const isSecondaryOrderLine = Boolean(primaryLineId && primaryLineId !== line.lineId);

    const row: OrderSummaryRow = {
      lineId: line.lineId,
      productImageUrl: line.productImageUrl ?? "",
      sourceProductId: selection?.sourceProductId ?? "",
      selectionId: selection?.selectionId ?? "",
      storeId: line.storeId,
      storeName: line.storeName || line.storeId || "未分配店铺",
      orderNumber: line.orderNumber,
      orderStatus: line.orderStatus,
      productCode: line.productCode,
      productName: line.productName,
      spec: line.spec,
      orderCreatedAt: line.orderCreatedAt,
      orderCreatedAtUs,
      orderCreatedAtChina: formatChinaDateTime(line.orderCreatedAt),
      orderDateUs,
      fulfillmentMode: formatFulfillmentModeDisplay(line.fulfillmentMode, line.stockMark),
      signedAt,
      signedAtUs: signedAt ? formatUsPacificDateTime(signedAt) : "",
      signedAtChina: signedAt ? formatChinaDateTime(signedAt) : "",
      expectedIncomeUsd,
      shippingSubsidyUsd,
      fulfillmentFeeUsd,
      netExpectedIncomeUsd,
      isSecondaryOrderLine,
      afterSales,
      afterSaleNumber: afterSales.map((a) => a.returnNumber).join("\n"),
      afterSaleAtUs: afterSales.map((a) => a.afterSaleAtUs).filter(Boolean).join("\n"),
      afterSaleAtChina: afterSales.map((a) => a.afterSaleAtChina).filter(Boolean).join("\n"),
      afterSaleReason: afterSales.map((a) => a.reason || a.status).filter(Boolean).join("\n"),
      isUnshippedCancel,
      isExcludedFromValidIncome: isExcluded,
    };

    return { row, rawLine: line, selection };
  });

  // 应用筛选条件
  const filter = input.filter ?? {};
  const productCodeQuery = normalizeCode(filter.productCode ?? "");
  const orderNumberQueries = (filter.orderNumber ?? "")
    .split(/\r?\n/)
    .map((token) => normalizeCode(token))
    .filter(Boolean);
  const storeIdFilter = (filter.storeId ?? "").trim();
  const orderDateFrom = (filter.orderDateFrom ?? "").trim();
  const orderDateTo = (filter.orderDateTo ?? "").trim();
  const afterSaleDateFrom = (filter.afterSaleDateFrom ?? "").trim();
  const afterSaleDateTo = (filter.afterSaleDateTo ?? "").trim();

  if (productCodeQuery) {
    preparedRows = preparedRows.filter(({ row }) =>
      normalizeCode(row.productCode).includes(productCodeQuery),
    );
  }
  if (orderNumberQueries.length > 0) {
    preparedRows = preparedRows.filter(({ row }) => {
      const normalized = normalizeCode(row.orderNumber);
      return orderNumberQueries.some((q) => normalized.includes(q));
    });
  }
  if (storeIdFilter) {
    preparedRows = preparedRows.filter(({ row }) => row.storeId === storeIdFilter);
  }
  if (orderDateFrom) {
    preparedRows = preparedRows.filter(({ row }) => row.orderDateUs >= orderDateFrom);
  }
  if (orderDateTo) {
    preparedRows = preparedRows.filter(({ row }) => row.orderDateUs <= orderDateTo);
  }
  if (afterSaleDateFrom || afterSaleDateTo) {
    preparedRows = preparedRows.filter(({ row }) =>
      row.afterSales.some((item) => {
        if (!item.afterSaleDateUs) return false;
        if (afterSaleDateFrom && item.afterSaleDateUs < afterSaleDateFrom) return false;
        if (afterSaleDateTo && item.afterSaleDateUs > afterSaleDateTo) return false;
        return true;
      }),
    );
  }

  // 排序：美西日期倒序 -> 店铺名称正序（001 在 002 前）-> 订单创建时间倒序 -> 订单号 -> lineId
  preparedRows.sort((left, right) => {
    const a = left.row;
    const b = right.row;
    const byDay = b.orderDateUs.localeCompare(a.orderDateUs);
    if (byDay !== 0) return byDay;
    const byStore = a.storeName.localeCompare(b.storeName, "zh-CN", { numeric: true });
    if (byStore !== 0) return byStore;
    const timeA = parseTimestampMs(a.orderCreatedAt) ?? 0;
    const timeB = parseTimestampMs(b.orderCreatedAt) ?? 0;
    if (timeB !== timeA) return timeB - timeA;
    const byOrder = a.orderNumber.localeCompare(b.orderNumber);
    if (byOrder !== 0) return byOrder;
    const byPrimary = (a.isSecondaryOrderLine ? 1 : 0) - (b.isSecondaryOrderLine ? 1 : 0);
    if (byPrimary !== 0) return byPrimary;
    return a.lineId.localeCompare(b.lineId);
  });

  return {
    month: targetMonth,
    cutoffDateUs,
    cutoffIso,
    availableMonths,
    stores,
    preparedRows,
  };
}

export function buildOrderSummaryReport(input: {
  officialLines: OfficialOrderLineRow[];
  returnCases: ReturnCaseWithItems[];
  selections: SelectionPricing[];
  knownStores?: Array<{ storeId: string; storeName: string }>;
  filter?: OrderSummaryFilter;
  now?: Date;
}): OrderSummaryReportResult {
  const prepared = prepareOrderSummaryData(input);
  const rows = prepared.preparedRows.map((item) => item.row);
  const filter = input.filter ?? {};

  // 页眉动态汇总（针对当前筛选全量行）
  let totalExpectedIncomeUsd = 0;
  let totalShippingSubsidyUsd = 0;
  let totalFulfillmentFeeUsd = 0;
  let totalNetExpectedIncomeUsd = 0;
  let validExpectedIncomeUsd = 0;
  let validNetExpectedIncomeUsd = 0;
  let afterSaleLineCount = 0;
  const distinctOrders = new Set<string>();
  for (const row of rows) {
    if (!row.isUnshippedCancel) {
      totalExpectedIncomeUsd += row.expectedIncomeUsd;
      totalNetExpectedIncomeUsd += row.netExpectedIncomeUsd;
    }
    totalShippingSubsidyUsd += row.shippingSubsidyUsd ?? 0;
    totalFulfillmentFeeUsd += row.fulfillmentFeeUsd ?? 0;
    if (!row.isExcludedFromValidIncome) {
      validExpectedIncomeUsd += row.expectedIncomeUsd;
      validNetExpectedIncomeUsd += row.netExpectedIncomeUsd;
    }
    if (row.afterSales.length > 0) {
      afterSaleLineCount += 1;
    }
    if (row.orderNumber) {
      distinctOrders.add(`${row.storeId}|${row.orderNumber}`);
    }
  }

  const summary: OrderSummaryMetrics = {
    totalExpectedIncomeUsd: roundMoney(totalExpectedIncomeUsd),
    totalShippingSubsidyUsd: roundMoney(totalShippingSubsidyUsd),
    totalFulfillmentFeeUsd: roundMoney(totalFulfillmentFeeUsd),
    totalNetExpectedIncomeUsd: roundMoney(totalNetExpectedIncomeUsd),
    validExpectedIncomeUsd: roundMoney(validExpectedIncomeUsd),
    validNetExpectedIncomeUsd: roundMoney(validNetExpectedIncomeUsd),
    orderCount: distinctOrders.size,
    lineCount: rows.length,
    afterSaleLineCount,
  };

  // 分页
  const total = rows.length;
  const rawPageSize = Number(filter.pageSize);
  const pageSize = Number.isFinite(rawPageSize) && rawPageSize >= 1
    ? Math.min(Math.floor(rawPageSize), 500)
    : 50;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const rawPage = Number(filter.page);
  const page = Number.isFinite(rawPage) && rawPage >= 1
    ? Math.min(Math.floor(rawPage), totalPages)
    : 1;
  const start = (page - 1) * pageSize;
  const items = rows.slice(start, start + pageSize);

  return {
    month: prepared.month,
    cutoffDateUs: prepared.cutoffDateUs,
    cutoffIso: prepared.cutoffIso,
    availableMonths: prepared.availableMonths,
    stores: prepared.stores,
    summary,
    items,
    total,
    page,
    pageSize,
  };
}

function escapeCsvCell(value: string | number): string {
  const text = String(value ?? "");
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function serializeOrderSummaryCsv(rows: OrderSummaryRow[]): string {
  const headers = [
    "商品图片",
    "店铺",
    "订单号",
    "订单状态",
    "货号",
    "规格",
    "订单创建时间(美西)",
    "发货模式",
    "订单签收时间(美西)",
    "预计商品收入(USD)",
    "预计净收入(USD)",
    "售后单号",
    "售后时间(美西)",
    "售后原因",
  ];
  const lines = [headers.map(escapeCsvCell).join(",")];
  for (const row of rows) {
    lines.push(
      [
        row.productImageUrl,
        row.storeName,
        row.orderNumber,
        row.isUnshippedCancel ? "用户取消" : row.orderStatus,
        row.productCode,
        row.spec,
        row.orderCreatedAtUs,
        row.fulfillmentMode,
        row.signedAtUs,
        row.expectedIncomeUsd.toFixed(2),
        row.netExpectedIncomeUsd.toFixed(2),
        row.afterSales.map((item) => item.returnNumber).join(" / "),
        row.afterSales.map((item) => item.afterSaleAtUs).filter(Boolean).join(" / "),
        row.afterSales.map((item) => item.reason || item.status).filter(Boolean).join(" / "),
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}
