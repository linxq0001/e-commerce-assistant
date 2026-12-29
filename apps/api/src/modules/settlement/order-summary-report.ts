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
  afterSales: OrderSummaryAfterSale[];
  afterSaleNumber: string;
  afterSaleAtUs: string;
  afterSaleAtChina: string;
  afterSaleReason: string;
  isExcludedFromValidIncome: boolean;
}

export interface OrderSummaryMetrics {
  totalExpectedIncomeUsd: number;
  validExpectedIncomeUsd: number;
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

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function normalizeCode(value: string): string {
  return value.trim().toLowerCase();
}

function isCancelledOrRefundedStatus(status: string): boolean {
  const lowered = status.trim().toLowerCase();
  return (
    status.includes("退款")
    || status.includes("取消")
    || status.includes("拒收")
    || lowered.includes("refund")
    || lowered.includes("cancel")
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
    reason: ret.reason,
    currency: ret.currency || "USD",
    refundAmount: ret.refundAmount,
    carrier: ret.carrier ?? "",
    trackingNumber: ret.trackingNumber ?? "",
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

  // 组装展示行
  let rows: OrderSummaryRow[] = monthLines.map((line) => {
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
    const isExcluded = isCancelledOrRefundedStatus(line.orderStatus) || hasAfterSale;

    return {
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
      fulfillmentMode: line.fulfillmentMode || line.stockMark || "",
      signedAt,
      signedAtUs: signedAt ? formatUsPacificDateTime(signedAt) : "",
      signedAtChina: signedAt ? formatChinaDateTime(signedAt) : "",
      expectedIncomeUsd: roundMoney(line.expectedIncomeUsd),
      afterSales,
      afterSaleNumber: afterSales.map((a) => a.returnNumber).join("\n"),
      afterSaleAtUs: afterSales.map((a) => a.afterSaleAtUs).filter(Boolean).join("\n"),
      afterSaleAtChina: afterSales.map((a) => a.afterSaleAtChina).filter(Boolean).join("\n"),
      afterSaleReason: afterSales.map((a) => a.reason || a.status).filter(Boolean).join("\n"),
      isExcludedFromValidIncome: isExcluded,
    };
  });

  // 应用筛选条件
  const filter = input.filter ?? {};
  const productCodeQuery = normalizeCode(filter.productCode ?? "");
  const orderNumberQuery = normalizeCode(filter.orderNumber ?? "");
  const storeIdFilter = (filter.storeId ?? "").trim();
  const orderDateFrom = (filter.orderDateFrom ?? "").trim();
  const orderDateTo = (filter.orderDateTo ?? "").trim();
  const afterSaleDateFrom = (filter.afterSaleDateFrom ?? "").trim();
  const afterSaleDateTo = (filter.afterSaleDateTo ?? "").trim();

  if (productCodeQuery) {
    rows = rows.filter((row) => normalizeCode(row.productCode).includes(productCodeQuery));
  }
  if (orderNumberQuery) {
    rows = rows.filter((row) => normalizeCode(row.orderNumber).includes(orderNumberQuery));
  }
  if (storeIdFilter) {
    rows = rows.filter((row) => row.storeId === storeIdFilter);
  }
  if (orderDateFrom) {
    rows = rows.filter((row) => row.orderDateUs >= orderDateFrom);
  }
  if (orderDateTo) {
    rows = rows.filter((row) => row.orderDateUs <= orderDateTo);
  }
  if (afterSaleDateFrom || afterSaleDateTo) {
    rows = rows.filter((row) =>
      row.afterSales.some((item) => {
        if (!item.afterSaleDateUs) return false;
        if (afterSaleDateFrom && item.afterSaleDateUs < afterSaleDateFrom) return false;
        if (afterSaleDateTo && item.afterSaleDateUs > afterSaleDateTo) return false;
        return true;
      }),
    );
  }

  // 排序：美西日期倒序 -> 店铺名称正序（001 在 002 前）-> 订单创建时间倒序 -> 订单号 -> lineId
  rows.sort((a, b) => {
    const byDay = b.orderDateUs.localeCompare(a.orderDateUs);
    if (byDay !== 0) return byDay;
    const byStore = a.storeName.localeCompare(b.storeName, "zh-CN", { numeric: true });
    if (byStore !== 0) return byStore;
    const timeA = parseTimestampMs(a.orderCreatedAt) ?? 0;
    const timeB = parseTimestampMs(b.orderCreatedAt) ?? 0;
    if (timeB !== timeA) return timeB - timeA;
    const byOrder = a.orderNumber.localeCompare(b.orderNumber);
    if (byOrder !== 0) return byOrder;
    return a.lineId.localeCompare(b.lineId);
  });

  // 页眉动态汇总（针对当前筛选全量行）
  let totalExpectedIncomeUsd = 0;
  let validExpectedIncomeUsd = 0;
  let afterSaleLineCount = 0;
  const distinctOrders = new Set<string>();
  for (const row of rows) {
    totalExpectedIncomeUsd += row.expectedIncomeUsd;
    if (!row.isExcludedFromValidIncome) {
      validExpectedIncomeUsd += row.expectedIncomeUsd;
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
    validExpectedIncomeUsd: roundMoney(validExpectedIncomeUsd),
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
    month: targetMonth,
    cutoffDateUs,
    cutoffIso,
    availableMonths,
    stores,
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
        row.orderStatus,
        row.productCode,
        row.spec,
        row.orderCreatedAtUs,
        row.fulfillmentMode,
        row.signedAtUs,
        row.expectedIncomeUsd.toFixed(2),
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
