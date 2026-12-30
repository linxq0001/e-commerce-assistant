import {
  readColumnNumber,
  readColumnText,
  readSheetTable,
  text,
  type SheetTable,
} from "./sheet-table.js";
import type { SheetRow } from "./xlsx.js";

export interface OfficialOrderLine {
  lineId: string;
  sourceRow: number;
  orderNumber: string;
  orderStatus: string;
  orderCreatedAt: string;
  requiredAt: string;
  productName: string;
  productCode: string;
  spec: string;
  size: string;
  sheinSku: string;
  skc: string;
  productId: string;
  trackingNumber: string;
  packageCode: string;
  currency: string;
  expectedIncomeUsd: number;
  consumptionTaxCny: number;
  fulfillmentServiceFeeCny: number;
  fulfillmentFeeUsd?: number | null;
  shippingSubsidyUsd?: number | null;
  stockMark: string;
  fulfillmentMode?: string;
  signedAt?: string;
  productImageUrl?: string;
  state: string;
  city: string;
}

export const invalidOrderStatus = "用户已退款";

export function parseOfficialOrderRows(rows: SheetRow[]): OfficialOrderLine[] {
  const table = readSheetTable(rows, ["订单号", "商品名称", "货号"]);
  const lines: OfficialOrderLine[] = [];
  const usedLineIds = new Set<string>();
  for (const [rowIndex, row] of table.rows.entries()) {
    const orderNumber = readColumnText(table, row, "订单号");
    if (!orderNumber) continue;
    const productCode = readColumnText(table, row, "货号");
    const spec = readColumnText(table, row, "规格");
    const productId = readColumnText(table, row, "商品ID");
    const sheinSku = readColumnText(table, row, "SHEIN-SKU");
    let lineId = `${orderNumber}|${productId}|${sheinSku}|${spec}`;
    if (usedLineIds.has(lineId)) {
      let suffix = 2;
      while (usedLineIds.has(`${lineId}#${suffix}`)) suffix += 1;
      lineId = `${lineId}#${suffix}`;
    }
    usedLineIds.add(lineId);
    lines.push({
      lineId,
      sourceRow: rowIndex,
      orderNumber,
      orderStatus: readColumnText(table, row, "订单状态"),
      orderCreatedAt: readColumnText(table, row, "订单创建时间"),
      requiredAt: readColumnText(table, row, "要求揽收时间", "要求发货时间"),
      productName: readColumnText(table, row, "商品名称"),
      productCode,
      spec,
      size: readSize(spec),
      sheinSku,
      skc: readColumnText(table, row, "SKC"),
      productId,
      trackingNumber: readColumnText(table, row, "运单号"),
      packageCode: readColumnText(table, row, "卖家包裹"),
      currency: readColumnText(table, row, "供货价币种", "卖家币种"),
      expectedIncomeUsd: readColumnNumber(table, row, "预计商品收入"),
      consumptionTaxCny: readColumnNumber(table, row, "消费税"),
      fulfillmentServiceFeeCny: readColumnNumber(table, row, "履约服务费"),
      fulfillmentFeeUsd: null,
      shippingSubsidyUsd: null,
      stockMark: readColumnText(table, row, "库存标识"),
      fulfillmentMode: readColumnText(table, row, "发货模式"),
      signedAt: readColumnText(table, row, "订单签收时间", "签收时间"),
      productImageUrl: readColumnText(table, row, "商品图片"),
      state: readColumnText(table, row, "省份"),
      city: readColumnText(table, row, "城市"),
    });
  }
  return lines;
}

export function readSize(spec: string): string {
  const separator = spec.lastIndexOf("-");
  return separator === -1 ? "" : spec.slice(separator + 1).trim();
}

export function isInvalidOfficialOrder(line: { orderStatus: string }): boolean {
  return line.orderStatus === invalidOrderStatus;
}

export function countDataRows(table: SheetTable): number {
  return table.rows.filter((row) => text(row[0]).length > 0).length;
}
