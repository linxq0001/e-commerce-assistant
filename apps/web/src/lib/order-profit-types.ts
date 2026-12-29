export interface OrderProfitParameters {
  exchangeRateCnyPerUsd: number;
  lastMileFreightCny: number;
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

/** 一行官方订单：无论货代是否已签收都在同一张表里。 */
export interface OfficialOrderRow {
  storeId: string;
  storeName: string;
  orderNumber: string;
  /** 官方订单导出里的行序，用于「按官方订单顺序」排序。 */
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
  expectedIncomeUsd: number;
  received: boolean;
  receivedOn: string;
  receivedLabel: string;
  forwarderCode: string;
  forwarderName: string;
  internalOrderId: string;
  forwarderProductCode: string;
  weightKg: number;
  incomeCny: number | null;
  lastMileFreightCny: number | null;
  /** 尾程运费的取值来源：官方履约服务费 / 货代台账 / 缺省值。 */
  lastMileFreightSource: "official_fulfillment_fee" | "forwarder_ledger" | "default" | null;
  intlFreightCny: number | null;
  lastMileCny: number | null;
  operationFeeCny: number | null;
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
  storeId: string;
  storeName: string;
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

export interface OrderProfitPagination {
  page: number;
  pageSize: number;
  totalCount: number;
  pageCount: number;
  receivedCount: number;
}

export interface OrderProfitReport {
  pricingUnavailable?: boolean;
  parameters: OrderProfitParameters;
  summary: OrderProfitSummary;
  /** 全部有效官方订单，按下单时间倒序（服务端分页时为当前页）。 */
  orders: OfficialOrderRow[];
  pagination?: OrderProfitPagination;
  invalid: InvalidOrderRow[];
  byReceivedDay: Array<{
    receivedLabel: string;
    receivedOn: string;
    forwarderNames: string[];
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
  imports: SettlementImportItem[];
}

export interface SettlementImportItem {
  importId: string;
  kind: string;
  fileName: string;
  rowCount: number;
  receivedLabel: string;
  storeId: string;
  storeName: string;
  forwarderCode: string;
  forwarderName: string;
  importedAt: string;
}
