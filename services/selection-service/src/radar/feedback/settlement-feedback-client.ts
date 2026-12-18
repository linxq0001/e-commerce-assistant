export interface SettlementOrderProfitRow {
  productCode: string;
  orderCount: number;
  revenueCny: number;
  netProfitCny: number;
  netMarginPct: number;
}

export interface SettlementReturnRow {
  productCode: string;
  returnCount: number;
  returnRatePct?: number;
}

export interface SettlementFeedbackClient {
  fetchOrderProfits(options?: { periodStart?: string; periodEnd?: string }): Promise<SettlementOrderProfitRow[]>;
  fetchReturns(options?: { periodStart?: string; periodEnd?: string }): Promise<SettlementReturnRow[]>;
}

export interface SettlementServiceConnection {
  baseUrl: string;
  token: string;
}

export function createSettlementFeedbackClient(
  connection: SettlementServiceConnection,
): SettlementFeedbackClient {
  const baseUrl = connection.baseUrl.replace(/\/$/, "");
  const headers = { authorization: `Bearer ${connection.token}` };

  return {
    async fetchOrderProfits(options = {}) {
      const qs = new URLSearchParams();
      if (options.periodStart) qs.set("startDate", options.periodStart);
      if (options.periodEnd) qs.set("endDate", options.periodEnd);
      const query = qs.toString() ? `?${qs.toString()}` : "";
      const response = await fetch(`${baseUrl}/v1/order-profits${query}`, { headers, cache: "no-store" });
      if (!response.ok) return [];
      const body = (await response.json()) as Record<string, unknown>;
      const rawItems = Array.isArray(body.items) ? body.items : (Array.isArray(body.orders) ? body.orders : []);

      // Aggregate by productCode / supplierSku
      const byCode = new Map<string, { orderCount: number; revenueCny: number; netProfitCny: number }>();
      for (const item of rawItems) {
        if (!item || typeof item !== "object") continue;
        const obj = item as Record<string, unknown>;
        const code = String(obj.productCode ?? obj.skuCode ?? obj.goodsSn ?? "").trim();
        if (!code) continue;
        const revenue = Number(obj.revenueCny ?? obj.settlementAmountCny ?? obj.orderRevenueCny ?? 0);
        const profit = Number(obj.netProfitCny ?? obj.profitCny ?? 0);
        const count = Number(obj.quantity ?? obj.orderCount ?? 1);
        const existing = byCode.get(code) ?? { orderCount: 0, revenueCny: 0, netProfitCny: 0 };
        existing.orderCount += Number.isFinite(count) ? count : 1;
        existing.revenueCny += Number.isFinite(revenue) ? revenue : 0;
        existing.netProfitCny += Number.isFinite(profit) ? profit : 0;
        byCode.set(code, existing);
      }

      return Array.from(byCode.entries()).map(([productCode, stats]) => ({
        productCode,
        orderCount: stats.orderCount,
        revenueCny: Number(stats.revenueCny.toFixed(2)),
        netProfitCny: Number(stats.netProfitCny.toFixed(2)),
        netMarginPct: stats.revenueCny > 0 ? Number(((stats.netProfitCny / stats.revenueCny) * 100).toFixed(2)) : 0,
      }));
    },

    async fetchReturns(options = {}) {
      const qs = new URLSearchParams();
      if (options.periodStart) qs.set("startDate", options.periodStart);
      if (options.periodEnd) qs.set("endDate", options.periodEnd);
      const query = qs.toString() ? `?${qs.toString()}` : "";
      const response = await fetch(`${baseUrl}/v1/returns${query}`, { headers, cache: "no-store" });
      if (!response.ok) return [];
      const body = (await response.json()) as Record<string, unknown>;
      const rawItems = Array.isArray(body.items) ? body.items : (Array.isArray(body.returns) ? body.returns : []);

      const byCode = new Map<string, number>();
      for (const item of rawItems) {
        if (!item || typeof item !== "object") continue;
        const obj = item as Record<string, unknown>;
        const code = String(obj.productCode ?? obj.skuCode ?? obj.goodsSn ?? "").trim();
        if (!code) continue;
        const qty = Number(obj.quantity ?? obj.returnCount ?? 1);
        byCode.set(code, (byCode.get(code) ?? 0) + (Number.isFinite(qty) ? qty : 1));
      }

      return Array.from(byCode.entries()).map(([productCode, returnCount]) => ({
        productCode,
        returnCount,
      }));
    },
  };
}
