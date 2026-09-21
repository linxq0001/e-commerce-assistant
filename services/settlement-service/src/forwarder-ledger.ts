import type { SheetRow } from "./xlsx.js";
import { readColumnNumber, readColumnText, readSheetTable, type SheetTable } from "./sheet-table.js";
import { SettlementRequestError } from "./settlement-errors.js";

export interface ForwarderReceipt {
  receiptId: string;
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
  packingCny: number;
  /**
   * 台账「运费运补」列。结算口径把它当作尾程运费的成本项，按包裹记在首行，
   * 同一包裹的后续行为 0。
   */
  lastMileFreightCny: number;
  /** 台账「订单备注」列记的是这一件商品的实收重量（kg）。 */
  weightKg: number;
}

export interface ParsedForwarderLedger {
  receivedLabel: string;
  receipts: ForwarderReceipt[];
}

/** 货代台账按日发送，文件名形如 `9月6号林小姐96.6.xlsx`。 */
export function readReceivedLabel(fileName: string): string {
  const matched = /(\d{1,2})月(\d{1,2})号/.exec(fileName);
  return matched ? `${matched[1]}月${matched[2]}号` : "";
}

export function parseForwarderLedgerRows(rows: SheetRow[], fileName: string): ParsedForwarderLedger {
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
      sourceRow: receipts.length,
      receivedOn: readReceivedOn(table, row, receivedLabel),
      receivedLabel,
      internalOrderId,
      onlineOrderNumber,
      forwarderProductCode,
      trackingNumber,
      shopName: readColumnText(table, row, "店铺名称"),
      declaredPriceUsd: readColumnNumber(table, row, "商品单价"),
      intlFreightCny: readColumnNumber(table, row, "官方单国际物流费", "国际物流费"),
      lastMileCny: readColumnNumber(table, row, "尾程面单"),
      packingCny: readColumnNumber(table, row, "国内代打包"),
      lastMileFreightCny: readColumnNumber(table, row, "运费运补"),
      weightKg: readColumnNumber(table, row, "订单备注"),
    });
  }
  return { receivedLabel, receipts };
}

/**
 * 台账只写「几月几号」，年份取自同行的下单时间。缺少下单时间时退回月日文本，
 * 此时排序仍可用，只是不带年份。
 */
function readReceivedOn(table: SheetTable, row: SheetRow, receivedLabel: string): string {
  const matched = /(\d{1,2})月(\d{1,2})号/.exec(receivedLabel);
  if (!matched) return "";
  const createdYear = /^(\d{4})-/.exec(readColumnText(table, row, "下单时间"))?.[1];
  const month = matched[1]!.padStart(2, "0");
  const day = matched[2]!.padStart(2, "0");
  return createdYear ? `${createdYear}-${month}-${day}` : `${month}-${day}`;
}

export function forwarderCostCny(receipt: {
  intlFreightCny: number;
  lastMileCny: number;
  packingCny: number;
}): number {
  return receipt.intlFreightCny + receipt.lastMileCny + receipt.packingCny;
}

export function requireForwarderLedger(parsed: ParsedForwarderLedger): ParsedForwarderLedger {
  if (!parsed.receivedLabel) {
    throw new SettlementRequestError(
      "invalid_request",
      "Rename the ledger file to include the receiving date, for example 9月6号林小姐96.6.xlsx.",
      400,
    );
  }
  return parsed;
}
