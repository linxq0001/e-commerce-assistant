import type { SheetRow } from "./xlsx.js";
import { readColumnNumber, readColumnText, readSheetTable, text, type SheetTable } from "./sheet-table.js";
import { SettlementRequestError } from "./settlement-errors.js";

export type ForwarderCode = "honglian" | "huanyu" | "lingjiexian" | "mingshisu";

export interface ForwarderReceipt {
  receiptId: string;
  forwarderCode: ForwarderCode;
  forwarderName: string;
  /** 台账内的行序，用于在同一个包裹多件时按原始顺序配对，不依赖编码排序。 */
  sourceRow: number;
  receivedOn: string;
  receivedLabel: string;
  internalOrderId: string;
  onlineOrderNumber: string;
  forwarderProductCode: string;
  trackingNumber: string;
  shopName: string;
  declaredPriceUsd: number;
  intlFreightCny: number;
  lastMileCny: number;
  operationFeeCny: number;
  packingCny: number;
  /**
   * 台账「运费运补」列。结算口径把它当作尾程运费的成本项，按包裹记在首行，
   * 同一包裹的后续行为 0。
   */
  lastMileFreightCny: number;
  /** 货代记录的实收重量（kg）。 */
  weightKg: number;
}

export interface ParsedForwarderLedger {
  forwarderCode: ForwarderCode;
  forwarderName: string;
  receivedLabel: string;
  receipts: ForwarderReceipt[];
}

/** 货代台账按日发送，兼容中文月日、点分月日与 ISO 日期文件名。 */
export function readReceivedLabel(fileName: string): string {
  const iso = /(?:^|\D)\d{4}-(\d{1,2})-(\d{1,2})(?!\d)/.exec(fileName);
  if (iso) return `${Number(iso[1])}月${Number(iso[2])}号`;
  const compact = /(?:^|\D)(\d{4})(\d{2})(\d{2})(?=\.[^.]+$)/.exec(fileName);
  if (compact) return `${Number(compact[2])}月${Number(compact[3])}号`;
  const matched = /(\d{1,2})月(\d{1,2})[号日]?/.exec(fileName)
    ?? /(?:^|\D)(\d{1,2})\.(\d{1,2})(?!\d)/.exec(fileName);
  return matched ? `${matched[1]}月${matched[2]}号` : "";
}

export function parseForwarderLedgerRows(
  rows: SheetRow[],
  fileName: string,
  fallbackYear?: number,
): ParsedForwarderLedger {
  if (isLingjiexianLedger(rows)) return parseLingjiexianLedgerRows(rows, fileName, fallbackYear);
  if (isHuanyuLedger(rows)) return parseHuanyuLedgerRows(rows, fileName, fallbackYear);
  if (isMingshisuLedger(rows)) return parseMingshisuLedgerRows(rows, fileName, fallbackYear);
  return parseHonglianLedgerRows(rows, fileName, fallbackYear);
}

function parseHonglianLedgerRows(
  rows: SheetRow[],
  fileName: string,
  fallbackYear?: number,
): ParsedForwarderLedger {
  const receivedLabel = readReceivedLabel(fileName);
  const table = readSheetTable(rows, ["内部订单号", "线上订单号"]);
  const receipts: ForwarderReceipt[] = [];
  for (const row of table.rows) {
    const internalOrderId = readColumnText(table, row, "内部订单号");
    if (!internalOrderId) continue;
    if (!/^\d+$/.test(internalOrderId)) continue;
    const onlineOrderNumber = readColumnText(table, row, "线上订单号");
    const trackingNumber = readColumnText(table, row, "国际物流单号");
    const forwarderProductCode = readColumnText(table, row, "商品编码");
    receipts.push({
      receiptId: [internalOrderId, forwarderProductCode || trackingNumber, receivedLabel || fileName].join("|"),
      forwarderCode: "honglian",
      forwarderName: "弘联",
      sourceRow: receipts.length,
      receivedOn: readReceivedOn(table, row, receivedLabel, fallbackYear),
      receivedLabel,
      internalOrderId,
      onlineOrderNumber,
      forwarderProductCode,
      trackingNumber,
      shopName: readColumnText(table, row, "店铺名称"),
      declaredPriceUsd: readColumnNumber(table, row, "商品单价"),
      intlFreightCny: readColumnNumber(table, row, "官方单国际物流费", "国际物流费"),
      lastMileCny: readColumnNumber(table, row, "尾程面单"),
      operationFeeCny: 0,
      packingCny: readColumnNumber(table, row, "国内代打包"),
      lastMileFreightCny: readColumnNumber(table, row, "运费运补"),
      weightKg: readColumnNumber(table, row, "订单备注"),
    });
  }
  return { forwarderCode: "honglian", forwarderName: "弘联", receivedLabel, receipts };
}

function parseHuanyuLedgerRows(
  rows: SheetRow[],
  fileName: string,
  fallbackYear?: number,
): ParsedForwarderLedger {
  const barcodeLedger = isHuanyuBarcodeLedger(rows);
  const table = readSheetTable(rows, [barcodeLedger ? "条码" : "客户单号", "计费", "操作费", "打包费"]);
  const tableReceivedOn = table.rows
    .map((row) => readDate(readColumnText(table, row, "时间")))
    .find(Boolean) ?? "";
  const receivedLabel = readReceivedLabel(fileName) || dateLabel(tableReceivedOn);
  const receipts: ForwarderReceipt[] = [];
  for (const row of table.rows) {
    const sourceTrackingNumber = readColumnText(table, row, "客户单号", "条码");
    if (!sourceTrackingNumber) continue;
    const trackingNumber = normalizeHuanyuTrackingNumber(sourceTrackingNumber);
    const receivedOn = readDate(readColumnText(table, row, "时间"))
      || readReceivedOn(table, row, receivedLabel, fallbackYear);
    const rowReceivedLabel = dateLabel(receivedOn) || receivedLabel;
    receipts.push({
      receiptId: ["huanyu", sourceTrackingNumber, rowReceivedLabel || fileName].join("|"),
      forwarderCode: "huanyu",
      forwarderName: "寰宇",
      sourceRow: receipts.length,
      receivedOn,
      receivedLabel: rowReceivedLabel,
      internalOrderId: sourceTrackingNumber,
      onlineOrderNumber: "",
      forwarderProductCode: "",
      trackingNumber,
      shopName: "",
      declaredPriceUsd: 0,
      intlFreightCny: readColumnNumber(table, row, "计费"),
      lastMileCny: 0,
      operationFeeCny: readColumnNumber(table, row, "操作费"),
      packingCny: readColumnNumber(table, row, "打包费"),
      lastMileFreightCny: 0,
      weightKg: readColumnNumber(table, row, "实重", "重量"),
    });
  }
  return { forwarderCode: "huanyu", forwarderName: "寰宇", receivedLabel, receipts };
}

/** USPS 条码前的 `420 + 5 位邮编` 只用于分拣，运单号从后续 9 开头部分起算。 */
function normalizeHuanyuTrackingNumber(value: string): string {
  return /^420\d{5}(9\d+)$/.exec(value)?.[1] ?? value;
}

function parseLingjiexianLedgerRows(
  rows: SheetRow[],
  fileName: string,
  fallbackYear?: number,
): ParsedForwarderLedger {
  const receivedLabel = readReceivedLabel(fileName);
  const table = readSheetTable(rows, ["订单号", "包裹号", "重量(g)", "价格", "入库时间"]);
  const receipts: ForwarderReceipt[] = [];
  for (const row of table.rows) {
    const onlineOrderNumber = readColumnText(table, row, "订单号");
    const packageNumber = readColumnText(table, row, "包裹号");
    if (!onlineOrderNumber && !packageNumber) continue;
    const receivedOn = readDate(readColumnText(table, row, "入库时间"))
      || readReceivedOn(table, row, receivedLabel, readYear(fileName) ?? fallbackYear);
    const trackingNumber = readColumnText(table, row, "转单号", "运单号");
    const internalOrderId = packageNumber || onlineOrderNumber;
    receipts.push({
      receiptId: ["lingjiexian", internalOrderId, receivedOn || receivedLabel || fileName].join("|"),
      forwarderCode: "lingjiexian",
      forwarderName: "零界限",
      sourceRow: receipts.length,
      receivedOn,
      receivedLabel: receivedOn ? dateLabel(receivedOn) : receivedLabel,
      internalOrderId,
      onlineOrderNumber,
      forwarderProductCode: "",
      trackingNumber,
      shopName: "",
      declaredPriceUsd: 0,
      intlFreightCny: readColumnNumber(table, row, "价格"),
      lastMileCny: 0,
      operationFeeCny: 0,
      packingCny: 0,
      lastMileFreightCny: 0,
      weightKg: readColumnNumber(table, row, "重量(g)") / 1_000,
    });
  }
  return { forwarderCode: "lingjiexian", forwarderName: "零界限", receivedLabel, receipts };
}

function parseMingshisuLedgerRows(
  rows: SheetRow[],
  fileName: string,
  fallbackYear?: number,
): ParsedForwarderLedger {
  const table = readSheetTable(rows, ["原单号", "转单号", "应收运费", "应收杂费", "费用说明"]);
  const tableReceivedOn = table.rows
    .map((row) => readDate(readColumnText(table, row, "收货日期")))
    .find(Boolean) ?? "";
  const receivedLabel = readReceivedLabel(fileName) || dateLabel(tableReceivedOn);
  const packingFees = new Map<string, number>();
  for (const row of table.rows) {
    if (!isMingshisuServiceRow(table, row)) continue;
    const internalOrderIds = readMingshisuServiceOrderIds(readColumnText(table, row, "费用说明"));
    if (internalOrderIds.length === 0) continue;
    const feePerOrder = readColumnNumber(table, row, "应收杂费") / internalOrderIds.length;
    for (const internalOrderId of internalOrderIds) {
      packingFees.set(internalOrderId, (packingFees.get(internalOrderId) ?? 0) + feePerOrder);
    }
  }

  const receipts: ForwarderReceipt[] = [];
  for (const row of table.rows) {
    const internalOrderId = readColumnText(table, row, "原单号");
    const trackingNumber = readColumnText(table, row, "转单号");
    if (!internalOrderId || !trackingNumber || isMingshisuServiceRow(table, row)) continue;
    const receivedOn = readDate(readColumnText(table, row, "收货日期"))
      || readReceivedOn(table, row, receivedLabel, fallbackYear);
    const rowReceivedLabel = dateLabel(receivedOn) || receivedLabel;
    receipts.push({
      receiptId: ["mingshisu", internalOrderId, trackingNumber, rowReceivedLabel || fileName].join("|"),
      forwarderCode: "mingshisu",
      forwarderName: "明仕速",
      sourceRow: receipts.length,
      receivedOn,
      receivedLabel: rowReceivedLabel,
      internalOrderId,
      onlineOrderNumber: "",
      forwarderProductCode: "",
      trackingNumber,
      shopName: "",
      declaredPriceUsd: 0,
      intlFreightCny: readColumnNumber(table, row, "应收运费"),
      lastMileCny: 0,
      operationFeeCny: readColumnNumber(table, row, "应收杂费"),
      packingCny: packingFees.get(internalOrderId) ?? 0,
      lastMileFreightCny: 0,
      weightKg: readColumnNumber(table, row, "计费重"),
    });
  }
  return { forwarderCode: "mingshisu", forwarderName: "明仕速", receivedLabel, receipts };
}

function isLingjiexianLedger(rows: SheetRow[]): boolean {
  return rows.slice(0, 5).some((row) => {
    const headers = row.map((cell) => text(cell));
    return ["订单号", "包裹号", "重量(g)", "价格", "入库时间"]
      .every((header) => headers.includes(header));
  });
}

function isHuanyuLedger(rows: SheetRow[]): boolean {
  return rows.slice(0, 5).some((row) => {
    const headers = row.map((cell) => text(cell));
    return headers.includes("客户单号") && headers.includes("合计金额");
  }) || isHuanyuBarcodeLedger(rows);
}

function isHuanyuBarcodeLedger(rows: SheetRow[]): boolean {
  return rows.slice(0, 5).some((row) => {
    const headers = row.map((cell) => text(cell));
    return ["时间", "条码", "重量", "计费", "操作费", "打包费"]
      .every((header) => headers.includes(header));
  });
}

function isMingshisuLedger(rows: SheetRow[]): boolean {
  return rows.slice(0, 5).some((row) => {
    const headers = row.map((cell) => text(cell));
    return ["原单号", "转单号", "应收运费", "应收杂费", "费用说明"]
      .every((header) => headers.includes(header));
  });
}

function isMingshisuServiceRow(table: SheetTable, row: SheetRow): boolean {
  return readColumnText(table, row, "运输方式") === "Y2增值服务-国内";
}

function readMingshisuServiceOrderIds(value: string): string[] {
  return [...value.matchAll(/MS\d+/g)].map((match) => match[0]);
}

function readDate(value: string): string {
  const matched = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:\D|$)/.exec(value);
  if (!matched) return "";
  const month = Number(matched[2]);
  const day = Number(matched[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return "";
  return `${matched[1]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function dateLabel(value: string): string {
  const matched = /^\d{4}-(\d{2})-(\d{2})$/.exec(value);
  return matched ? `${Number(matched[1])}月${Number(matched[2])}号` : "";
}

function readYear(fileName: string): number | undefined {
  const matched = /(?:^|\D)(\d{4})-\d{1,2}-\d{1,2}(?!\d)/.exec(fileName);
  return matched ? Number(matched[1]) : undefined;
}

/**
 * 台账只写月日时，年份优先取同行下单时间；没有该列的格式使用导入年份。
 */
function readReceivedOn(
  table: SheetTable,
  row: SheetRow,
  receivedLabel: string,
  fallbackYear?: number,
): string {
  const matched = /(\d{1,2})月(\d{1,2})号/.exec(receivedLabel);
  if (!matched) return "";
  const createdYear = /^(\d{4})-/.exec(readColumnText(table, row, "下单时间"))?.[1]
    ?? (fallbackYear ? String(fallbackYear) : undefined);
  const month = matched[1]!.padStart(2, "0");
  const day = matched[2]!.padStart(2, "0");
  return createdYear ? `${createdYear}-${month}-${day}` : `${month}-${day}`;
}

export function forwarderCostCny(receipt: {
  intlFreightCny: number;
  lastMileCny: number;
  operationFeeCny: number;
  packingCny: number;
}): number {
  return receipt.intlFreightCny + receipt.lastMileCny + receipt.operationFeeCny + receipt.packingCny;
}

export function requireForwarderLedger(parsed: ParsedForwarderLedger): ParsedForwarderLedger {
  if (!parsed.receivedLabel) {
    throw new SettlementRequestError(
      "invalid_request",
      "Rename the ledger file to include the receiving date, for example 9月6号林小姐96.6.xlsx or 林小姐9.28账单.xlsx.",
      400,
    );
  }
  return parsed;
}
