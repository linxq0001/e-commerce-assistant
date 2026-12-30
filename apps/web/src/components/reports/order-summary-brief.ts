import type {
  OrderSummaryStoreOption,
  OrderSummarySyncMeta,
} from "./order-summary-shared";

export interface AnalyticsThresholdState {
  pseudoBestSellerMinLines: number;
  pseudoBestSellerAfterSaleRatePct: number;
  overdueUnsignedDays: number;
  expansionMinValidLines: number;
  expansionMaxAfterSaleRatePct: number;
}

export const DEFAULT_ANALYTICS_THRESHOLDS: AnalyticsThresholdState = {
  pseudoBestSellerMinLines: 5,
  pseudoBestSellerAfterSaleRatePct: 20,
  overdueUnsignedDays: 15,
  expansionMinValidLines: 5,
  expansionMaxAfterSaleRatePct: 10,
};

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
  freightReconciliation: "full_ledger" | "partial_ledger" | "unreconciled";
  estimatedNetProfitCny: number | null;
  profitMarginPct: number | null;
  missingCostLineCount: number;
  topReason: string;
  tags: Array<"star" | "pseudo_bestseller" | "negative_profit" | "expandable">;
  specs: ProductSpecDiagnosisItem[];
}

export interface AfterSaleReasonItem {
  reason: string;
  category: "size" | "quality" | "logistics" | "preference" | "other";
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

export interface OrderSummaryAnalyticsResponse {
  month: string;
  cutoffDateUs: string;
  availableMonths?: string[];
  availableStores?: OrderSummaryStoreOption[];
  syncMeta?: OrderSummarySyncMeta;
  thresholds: AnalyticsThresholdState;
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

function fmtUsd(value: number): string {
  return `$${value.toFixed(2)}`;
}

function fmtCny(value: number | null): string {
  if (value === null) return "缺成本";
  return `¥${value.toFixed(2)}`;
}

export function formatOrderSummaryMarkdownBrief(
  analytics: OrderSummaryAnalyticsResponse,
  monthLabel: string,
): string {
  const { overview, products, afterSales, alerts } = analytics;
  const { profit } = overview;
  const lines: string[] = [];

  lines.push(`# ${monthLabel} 订单运营复盘简报`);
  lines.push(`> 统计截止日（美西 T-1）：${analytics.cutoffDateUs || "—"} | 汇率：${profit.exchangeRateCnyPerUsd}`);
  lines.push("");

  lines.push("## 一、核心经营指标");
  lines.push(
    `- **订单数 / 商品明细行**：${overview.orderCount} 单 / ${overview.lineCount} 行（有效 ${overview.validLineCount} 行，售后 ${overview.afterSaleLineCount} 行，取消 ${overview.cancelledLineCount} 行）`,
  );
  lines.push(
    `- **总预估收入 / 有效预估收入**：${fmtUsd(overview.totalExpectedIncomeUsd)} / ${fmtUsd(overview.validExpectedIncomeUsd)}（客单价 ${fmtUsd(overview.avgOrderValueUsd)}）`,
  );
  lines.push(
    `- **售后损失 / 取消损失**：${fmtUsd(overview.afterSaleLossUsd)} / ${fmtUsd(overview.cancelledLossUsd)}`,
  );
  lines.push(
    `- **售后率 / 取消率 / 签收率**：${overview.afterSaleRatePct}% / ${overview.cancelRatePct}% / ${overview.signRatePct}%`,
  );
  lines.push("");

  lines.push("## 二、毛利与成本拆解（CNY）");
  lines.push(`- **有效营收**：${fmtCny(profit.validRevenueCny)}`);
  lines.push(`- **货品采购+国内运费**：${fmtCny(profit.productCostCny)}`);
  lines.push(`- **货代头程费（已对账台账）**：${fmtCny(profit.forwarderCostCny)}`);
  lines.push(`- **订单履约/尾程费**：${fmtCny(profit.lastMileFreightCny)}`);
  lines.push(`- **已发货售后沉没成本**：${fmtCny(profit.sunkAfterSaleCostCny)}`);
  lines.push(
    `- **预估净利 / 净利率**：${fmtCny(profit.estimatedNetProfitCny)}${profit.profitMarginPct !== null ? ` (${profit.profitMarginPct}%)` : ""}`,
  );
  lines.push(
    `- **对账健康度**：完整实付 ${profit.ledgerMatchedLineCount} 行 | 未对账头程 ${profit.unreconciledFreightLineCount} 行 | 缺选品成本 ${profit.missingCostLineCount} 行`,
  );
  lines.push("");

  lines.push("## 三、Top 5 有效收入商品");
  const topProducts = products.slice(0, 5);
  if (topProducts.length === 0) {
    lines.push("- 暂无数据");
  } else {
    topProducts.forEach((p, idx) => {
      lines.push(
        `${idx + 1}. \`${p.productCode}\`：有效 ${p.validLineCount}/${p.totalLineCount} 行，有效收入 ${fmtUsd(p.validExpectedIncomeUsd)}，售后率 ${p.afterSaleRatePct}%，预估净利 ${fmtCny(p.estimatedNetProfitCny)}`,
      );
    });
  }
  lines.push("");

  lines.push("## 四、伪爆款 / 负毛利预警");
  if (alerts.pseudoBestSellers.length === 0) {
    lines.push("- 当前阈值下无伪爆款或负毛利预警商品");
  } else {
    alerts.pseudoBestSellers.slice(0, 8).forEach((item) => {
      lines.push(
        `- \`${item.productCode}\`：${item.totalLineCount} 行 / 售后 ${item.afterSaleLineCount} 行（${item.afterSaleRatePct}%），预估净利 ${fmtCny(item.estimatedNetProfitCny)}${item.topReason ? `，主因「${item.topReason}」` : ""} → 建议：${item.suggestedAction}`,
      );
    });
  }
  lines.push("");

  lines.push("## 五、退货归因 Top 5");
  if (afterSales.byReason.length === 0) {
    lines.push("- 当前筛选范围内无退货记录");
  } else {
    afterSales.byReason.slice(0, 5).forEach((r, idx) => {
      lines.push(
        `${idx + 1}. **${r.reason}**（${r.categoryLabel}）：${r.lineCount} 行（${r.sharePct}%），损失 ${fmtUsd(r.lossUsd)} → ${r.suggestedAction}`,
      );
    });
  }
  lines.push("");

  lines.push("## 六、超期未签收提醒");
  lines.push(
    `- 超过 **${analytics.thresholds.overdueUnsignedDays}** 天仍未签收的非取消订单共 **${alerts.overdueTotalCount}** 行。`,
  );
  lines.push("");

  lines.push("## 七、跨店扩品建议");
  if (alerts.expansionCandidates.length === 0) {
    lines.push("- 当前阈值下暂无可复制的跨店扩品候选");
  } else {
    alerts.expansionCandidates.slice(0, 8).forEach((item) => {
      lines.push(
        `- \`${item.productCode}\`：有效 ${item.validLineCount} 行（售后率 ${item.afterSaleRatePct}%），已在 [${item.activeStoreNames.join("、")}] 出单 → 建议复制到 [${item.missingStoreNames.join("、")}]`,
      );
    });
  }

  return lines.join("\n");
}
