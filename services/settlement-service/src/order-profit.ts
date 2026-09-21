import { forwarderCostCny } from "./forwarder-ledger.js";
import { isInvalidOfficialOrder } from "./official-orders.js";
import type { ForwarderReceiptRow, OfficialOrderLineRow } from "./settlement-store.js";
import type { SelectionPricing } from "./selection-pricing.js";

/**
 * 结算参数集中在这里，并随报表一起返回，避免报表数字看不出计价口径。
 * 汇率与选品评估使用的口径一致（人民币 / 美元）。
 */
export const settlementParameters = {
  exchangeRateCnyPerUsd: 7,
  /** 尾程运费按包裹计。台账「运费运补」列没有值时用这个缺省值补上。 */
  lastMileFreightCny: 21,
} as const;

export interface ReceivedOrderRow {
  receivedOn: string;
  receivedLabel: string;
  internalOrderId: string;
  ledgerOrderNumber: string;
  forwarderProductCode: string;
  orderNumber: string;
  /** 官方订单导出里的行序，供「按官方订单顺序」展示。 */
  officialRow: number;
  orderStatus: string;
  orderCreatedAt: string;
  requiredAt: string;
  productCode: string;
  productName: string;
  productId: string;
  /** 选品记录对应的采集商品；页面用它取商品图。 */
  sourceProductId: string;
  /** 选品记录 ID，页面用它触发采集。 */
  selectionId: string;
  spec: string;
  size: string;
  trackingNumber: string;
  packageCode: string;
  /** 货代台账「订单备注」记录的实收重量（kg）。 */
  weightKg: number;
  expectedIncomeUsd: number;
  incomeCny: number;
  /** 尾程运费，按包裹记在承担物流费的那一行，同一包裹后续行为 0。 */
  lastMileFreightCny: number;
  /** 尾程运费的取值来源，用于解释报表里的数字。 */
  lastMileFreightSource: LastMileFreightSource;
  intlFreightCny: number;
  lastMileCny: number;
  packingCny: number;
  forwarderCostCny: number;
  supplierPriceCny: number | null;
  shippingCostCny: number | null;
  totalCostCny: number | null;
  profitCny: number | null;
  priceSource: "selection" | "missing";
}

export interface UnreceivedOrderRow {
  orderNumber: string;
  officialRow: number;
  orderStatus: string;
  orderCreatedAt: string;
  requiredAt: string;
  productCode: string;
  productName: string;
  productId: string;
  sourceProductId: string;
  /** 选品记录 ID，页面用它触发采集。 */
  selectionId: string;
  spec: string;
  size: string;
  trackingNumber: string;
  packageCode: string;
  hasTrackingNumber: boolean;
  expectedIncomeUsd: number;
  reason: "tracking_created_without_receipt" | "not_shipped";
  state: string;
  city: string;
}

/**
 * 官方订单列表的一行：无论货代是否已签收都在同一张表里。已签收的行带上收货事实、
 * 货代支出与收益，未签收的行只给原因。
 */
/**
 * 尾程费用的三个来源，按可靠性排序：
 * 官方订单的履约服务费 → 货代台账的尾程费用列 → 服务级缺省值。
 */
export type LastMileFreightSource = "official_fulfillment_fee" | "forwarder_ledger" | "default";

export interface OfficialOrderRow {
  orderNumber: string;
  /** 官方订单导出里的行序，用于同一分钟内保持平台顺序。 */
  officialRow: number;
  orderStatus: string;
  orderCreatedAt: string;
  requiredAt: string;
  productCode: string;
  productName: string;
  productId: string;
  sourceProductId: string;
  selectionId: string;
  spec: string;
  size: string;
  trackingNumber: string;
  packageCode: string;
  expectedIncomeUsd: number;
  received: boolean;
  receivedOn: string;
  receivedLabel: string;
  internalOrderId: string;
  forwarderProductCode: string;
  weightKg: number;
  incomeCny: number | null;
  lastMileFreightCny: number | null;
  /** 尾程运费的取值来源，用于解释报表里的数字。 */
  lastMileFreightSource: LastMileFreightSource | null;
  intlFreightCny: number | null;
  lastMileCny: number | null;
  packingCny: number | null;
  forwarderCostCny: number | null;
  supplierPriceCny: number | null;
  shippingCostCny: number | null;
  totalCostCny: number | null;
  profitCny: number | null;
  priceSource: "selection" | "missing" | "none";
  pendingReason: "tracking_created_without_receipt" | "not_shipped" | null;
}

/**
 * 官方订单列表的一行：无论货代是否已签收都在同一张表里，签收的行带上收货事实、
 * 货代支出与收益，未签收的行只给原因。
 */
export interface OfficialOrderRow {
  orderNumber: string;
  /** 官方订单导出里的行序，用于同分钟内保持平台顺序。 */
  officialRow: number;
  orderStatus: string;
  orderCreatedAt: string;
  requiredAt: string;
  productCode: string;
  productName: string;
  productId: string;
  sourceProductId: string;
  spec: string;
  size: string;
  trackingNumber: string;
  packageCode: string;
  expectedIncomeUsd: number;
  received: boolean;
  receivedOn: string;
  receivedLabel: string;
  internalOrderId: string;
  forwarderProductCode: string;
  /** 货代台账「订单备注」记录的实收重量（kg）。 */
  weightKg: number;
  incomeCny: number | null;
  lastMileFreightCny: number | null;
  intlFreightCny: number | null;
  lastMileCny: number | null;
  packingCny: number | null;
  forwarderCostCny: number | null;
  supplierPriceCny: number | null;
  shippingCostCny: number | null;
  totalCostCny: number | null;
  profitCny: number | null;
  priceSource: "selection" | "missing" | "none";
  pendingReason: "tracking_created_without_receipt" | "not_shipped" | null;
}

export interface InvalidOrderRow {
  orderNumber: string;
  orderStatus: string;
  orderCreatedAt: string;
  productCode: string;
  productName: string;
  spec: string;
  size: string;
  expectedIncomeUsd: number;
  stockMark: string;
  state: string;
  city: string;
}

export interface OrderProfitSummary {
  officialOrderCount: number;
  officialLineCount: number;
  receivedOrderCount: number;
  receivedLineCount: number;
  packageCount: number;
  unreceivedOrderCount: number;
  invalidOrderCount: number;
  incomeCny: number;
  lastMileFreightCny: number;
  forwarderCostCny: number;
  productCostCny: number;
  profitCny: number;
  missingPriceLineCount: number;
}

export interface OrderProfitReport {
  parameters: { exchangeRateCnyPerUsd: number; lastMileFreightCny: number };
  summary: OrderProfitSummary;
  /** 全部有效官方订单，按下单时间倒序，与官方导出的排列一致。 */
  orders: OfficialOrderRow[];
  invalid: InvalidOrderRow[];
  byReceivedDay: Array<{
    receivedLabel: string;
    receivedOn: string;
    packageCount: number;
    lineCount: number;
    forwarderCostCny: number;
    profitCny: number;
  }>;
  byProductCode: Array<{
    productCode: string;
    lineCount: number;
    incomeCny: number;
    forwarderCostCny: number;
    productCostCny: number;
    profitCny: number;
  }>;
  imports: Array<{ importId: string; kind: string; fileName: string; rowCount: number; receivedLabel: string; importedAt: string }>;
}

export function buildOrderProfitReport(input: {
  officialLines: OfficialOrderLineRow[];
  receipts: ForwarderReceiptRow[];
  selections: SelectionPricing[];
  imports: OrderProfitReport["imports"];
}): OrderProfitReport {
  const rate = settlementParameters.exchangeRateCnyPerUsd;
  const priceByCode = new Map(input.selections.map((item) => [item.productCode, item]));

  const invalidLines = input.officialLines.filter(isInvalidOfficialOrder);
  const validLines = input.officialLines.filter((line) => !isInvalidOfficialOrder(line));
  const linesByOrder = groupBy(validLines, (line) => line.orderNumber);

  const receiptsByOrder = new Map<string, ForwarderReceiptRow[]>();
  const receiptsByTracking = new Map<string, ForwarderReceiptRow[]>();
  for (const receipt of input.receipts) {
    if (receipt.onlineOrderNumber) push(receiptsByOrder, receipt.onlineOrderNumber, receipt);
    if (receipt.trackingNumber) push(receiptsByTracking, receipt.trackingNumber, receipt);
  }

  const received: ReceivedOrderRow[] = [];
  const unreceived: UnreceivedOrderRow[] = [];
  for (const [orderNumber, lines] of linesByOrder) {
    const matched = matchReceipts(lines, receiptsByOrder, receiptsByTracking);
    if (matched.length === 0) {
      for (const line of lines) {
        const pricing = priceByCode.get(line.productCode);
        unreceived.push({
          orderNumber,
          officialRow: line.sourceRow,
          orderStatus: line.orderStatus,
          orderCreatedAt: line.orderCreatedAt,
          requiredAt: line.requiredAt,
          productCode: line.productCode,
          productName: line.productName,
          productId: line.productId,
          sourceProductId: pricing?.sourceProductId ?? "",
          selectionId: pricing?.selectionId ?? "",
          spec: line.spec,
          size: line.size,
          trackingNumber: line.trackingNumber,
          packageCode: line.packageCode,
          hasTrackingNumber: line.trackingNumber.length > 0,
          expectedIncomeUsd: line.expectedIncomeUsd,
          reason: line.trackingNumber ? "tracking_created_without_receipt" : "not_shipped",
          state: line.state,
          city: line.city,
        });
      }
      continue;
    }
    for (const [index, line] of lines.entries()) {
      const receipt = matched[index]!;
      const pricing = priceByCode.get(line.productCode);
      const incomeCny = round(line.expectedIncomeUsd * rate);
      const { amount: lastMileFreightCny, source: lastMileFreightSource } = resolveLastMileFreightCny(line, receipt);
      const cost = round(forwarderCostCny({
        intlFreightCny: receipt.intlFreightCny,
        // 台账「尾程面单」与「运费运补」是同一项：哪一列被当成尾程运费，就不再计入货代支出。
        lastMileCny: receipt.lastMileCny > 0 && receipt.lastMileFreightCny === 0 ? 0 : receipt.lastMileCny,
        packingCny: receipt.packingCny,
      }));
      const totalCostCny = pricing ? round(pricing.supplierPriceCny + pricing.shippingCostCny) : null;
      received.push({
        receivedOn: receipt.receivedOn,
        receivedLabel: receipt.receivedLabel,
        internalOrderId: receipt.internalOrderId,
        ledgerOrderNumber: receipt.onlineOrderNumber,
        forwarderProductCode: receipt.forwarderProductCode,
        orderNumber,
        officialRow: line.sourceRow,
        orderStatus: line.orderStatus,
        orderCreatedAt: line.orderCreatedAt,
        requiredAt: line.requiredAt,
        productCode: line.productCode,
        productName: line.productName,
        productId: line.productId,
        sourceProductId: pricing?.sourceProductId ?? "",
        selectionId: pricing?.selectionId ?? "",
        spec: line.spec,
        size: line.size,
        trackingNumber: line.trackingNumber || receipt.trackingNumber,
        packageCode: line.packageCode,
        weightKg: round(receipt.weightKg),
        expectedIncomeUsd: line.expectedIncomeUsd,
        incomeCny,
        lastMileFreightCny,
        lastMileFreightSource,
        intlFreightCny: round(receipt.intlFreightCny),
        lastMileCny: round(receipt.lastMileCny > 0 && receipt.lastMileFreightCny === 0 ? 0 : receipt.lastMileCny),
        packingCny: round(receipt.packingCny),
        forwarderCostCny: cost,
        supplierPriceCny: pricing ? round(pricing.supplierPriceCny) : null,
        shippingCostCny: pricing ? round(pricing.shippingCostCny) : null,
        totalCostCny,
        profitCny: totalCostCny === null
          ? null
          : round(incomeCny - cost - totalCostCny - lastMileFreightCny),
        priceSource: pricing ? "selection" : "missing",
      });
    }
  }
  received.sort(compareReceived);

  const invalid: InvalidOrderRow[] = invalidLines
    .map((line) => ({
      orderNumber: line.orderNumber,
      orderStatus: line.orderStatus,
      orderCreatedAt: line.orderCreatedAt,
      productCode: line.productCode,
      productName: line.productName,
      spec: line.spec,
      size: line.size,
      expectedIncomeUsd: line.expectedIncomeUsd,
      stockMark: line.stockMark,
      state: line.state,
      city: line.city,
    }))
    .sort((left, right) => left.orderNumber.localeCompare(right.orderNumber) || left.spec.localeCompare(right.spec));

  return {
    parameters: { exchangeRateCnyPerUsd: rate, lastMileFreightCny: settlementParameters.lastMileFreightCny },
    summary: summarize(received, unreceived, invalid, linesByOrder.size),
    orders: [...received.map(toOfficialOrderRow), ...unreceived.map(toOfficialOrderRow)].sort(compareOfficialOrder),
    invalid,
    byReceivedDay: summarizeByDay(received),
    byProductCode: summarizeByProductCode(received),
    imports: input.imports,
  };
}

/**
 * 货代台账在一个包裹发多件时只把物流费记在第一行，且个别行的线上订单号是空的。
 * 因此先按订单号匹配，再用国际物流单号补齐，最后按行序配对。
 */
function matchReceipts(
  lines: OfficialOrderLineRow[],
  byOrder: Map<string, ForwarderReceiptRow[]>,
  byTracking: Map<string, ForwarderReceiptRow[]>,
): ForwarderReceiptRow[] {
  const collected = [...(byOrder.get(lines[0]!.orderNumber) ?? [])];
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
  collected.sort((left, right) =>
    left.receivedOn.localeCompare(right.receivedOn)
    || left.fileName.localeCompare(right.fileName)
    || left.sourceRow - right.sourceRow);
  return lines.map((_, index) => collected[Math.min(index, collected.length - 1)]!);
}

function summarize(
  received: ReceivedOrderRow[],
  unreceived: UnreceivedOrderRow[],
  invalid: InvalidOrderRow[],
  officialOrderCount: number,
): OrderProfitSummary {
  const profitable = received.filter((row) => row.profitCny !== null);
  return {
    officialOrderCount,
    officialLineCount: received.length + unreceived.length + invalid.length,
    receivedOrderCount: new Set(received.map((row) => row.orderNumber)).size,
    receivedLineCount: received.length,
    packageCount: new Set(received.map((row) => row.internalOrderId)).size,
    unreceivedOrderCount: new Set(unreceived.map((row) => row.orderNumber)).size,
    invalidOrderCount: new Set(invalid.map((row) => row.orderNumber)).size,
    incomeCny: round(sum(received, (row) => row.incomeCny)),
    lastMileFreightCny: round(sum(received, (row) => row.lastMileFreightCny)),
    forwarderCostCny: round(sum(received, (row) => row.forwarderCostCny)),
    productCostCny: round(sum(received, (row) => row.totalCostCny ?? 0)),
    profitCny: round(sum(profitable, (row) => row.profitCny ?? 0)),
    missingPriceLineCount: received.length - profitable.length,
  };
}

function summarizeByDay(received: ReceivedOrderRow[]): OrderProfitReport["byReceivedDay"] {
  return [...groupBy(received, (row) => row.receivedLabel).entries()]
    .map(([receivedLabel, rows]) => ({
      receivedLabel,
      receivedOn: rows[0]!.receivedOn,
      packageCount: new Set(rows.map((row) => row.internalOrderId)).size,
      lineCount: rows.length,
      forwarderCostCny: round(sum(rows, (row) => row.forwarderCostCny)),
      profitCny: round(sum(rows, (row) => row.profitCny ?? 0)),
    }))
    .sort((left, right) => left.receivedOn.localeCompare(right.receivedOn));
}

function summarizeByProductCode(received: ReceivedOrderRow[]): OrderProfitReport["byProductCode"] {
  return [...groupBy(received, (row) => row.productCode).entries()]
    .map(([productCode, rows]) => ({
      productCode,
      lineCount: rows.length,
      incomeCny: round(sum(rows, (row) => row.incomeCny)),
      forwarderCostCny: round(sum(rows, (row) => row.forwarderCostCny)),
      productCostCny: round(sum(rows, (row) => row.totalCostCny ?? 0)),
      profitCny: round(sum(rows, (row) => row.profitCny ?? 0)),
    }))
    .sort((left, right) => right.profitCny - left.profitCny);
}

function compareReceived(left: ReceivedOrderRow, right: ReceivedOrderRow): number {
  return left.officialRow - right.officialRow
    || left.orderNumber.localeCompare(right.orderNumber)
    || left.spec.localeCompare(right.spec);
}

function toOfficialOrderRow(row: ReceivedOrderRow | UnreceivedOrderRow): OfficialOrderRow {
  const base = {
    orderNumber: row.orderNumber,
    officialRow: row.officialRow,
    orderStatus: row.orderStatus,
    orderCreatedAt: row.orderCreatedAt,
    requiredAt: row.requiredAt,
    productCode: row.productCode,
    productName: row.productName,
    productId: row.productId,
    sourceProductId: row.sourceProductId,
    selectionId: row.selectionId,
    spec: row.spec,
    size: row.size,
    trackingNumber: row.trackingNumber,
    packageCode: row.packageCode,
    expectedIncomeUsd: row.expectedIncomeUsd,
  };
  if ("receivedOn" in row) {
    return {
      ...base,
      received: true,
      receivedOn: row.receivedOn,
      receivedLabel: row.receivedLabel,
      internalOrderId: row.internalOrderId,
      forwarderProductCode: row.forwarderProductCode,
      weightKg: row.weightKg,
      incomeCny: row.incomeCny,
      lastMileFreightCny: row.lastMileFreightCny,
      lastMileFreightSource: row.lastMileFreightSource,
      intlFreightCny: row.intlFreightCny,
      lastMileCny: row.lastMileCny,
      packingCny: row.packingCny,
      forwarderCostCny: row.forwarderCostCny,
      supplierPriceCny: row.supplierPriceCny,
      shippingCostCny: row.shippingCostCny,
      totalCostCny: row.totalCostCny,
      profitCny: row.profitCny,
      priceSource: row.priceSource,
      pendingReason: null,
    };
  }
  return {
    ...base,
    received: false,
    receivedOn: "",
    receivedLabel: "",
    internalOrderId: "",
    forwarderProductCode: "",
    weightKg: 0,
    incomeCny: null,
    lastMileFreightCny: null,
    lastMileFreightSource: null,
    intlFreightCny: null,
    lastMileCny: null,
    packingCny: null,
    forwarderCostCny: null,
    supplierPriceCny: null,
    shippingCostCny: null,
    totalCostCny: null,
    profitCny: null,
    priceSource: "none",
    pendingReason: row.reason,
  };
}

/** 官方订单创建顺序：下单时间倒序，同一分钟内保持官方导出的行序。 */
function compareOfficialOrder(left: OfficialOrderRow, right: OfficialOrderRow): number {
  return right.orderCreatedAt.localeCompare(left.orderCreatedAt)
    || left.officialRow - right.officialRow
    || left.orderNumber.localeCompare(right.orderNumber)
    || left.spec.localeCompare(right.spec);
}

export function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * 台账「运费运补」和「尾程面单」是同一项费用，只是不同模板填在不同列；按包裹记在
 * 承担物流费的那一行。两列都空时按参数缺省值补，保证收益不会因为台账模板变化而虚高。
 */
function resolveLastMileFreightCny(
  line: { fulfillmentServiceFeeCny: number },
  receipt: { lastMileFreightCny: number; lastMileCny: number; intlFreightCny: number; packingCny: number },
): { amount: number; source: LastMileFreightSource } {
  // 官方订单把实际尾程费用填在「履约服务费」，有值就以它为准。
  if (line.fulfillmentServiceFeeCny > 0) {
    return { amount: round(line.fulfillmentServiceFeeCny), source: "official_fulfillment_fee" };
  }
  if (receipt.lastMileFreightCny > 0) return { amount: round(receipt.lastMileFreightCny), source: "forwarder_ledger" };
  if (receipt.lastMileCny > 0) return { amount: round(receipt.lastMileCny), source: "forwarder_ledger" };
  return {
    amount: receipt.intlFreightCny + receipt.packingCny > 0 ? round(settlementParameters.lastMileFreightCny) : 0,
    source: "default",
  };
}

function sum<T>(items: T[], select: (item: T) => number): number {
  return items.reduce((total, item) => total + select(item), 0);
}

function groupBy<T>(items: T[], select: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) push(groups, select(item), item);
  return groups;
}

function push<T>(groups: Map<string, T[]>, key: string, item: T): void {
  const existing = groups.get(key);
  if (existing) existing.push(item);
  else groups.set(key, [item]);
}
