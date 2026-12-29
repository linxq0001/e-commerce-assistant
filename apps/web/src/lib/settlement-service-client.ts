import "server-only";
import { readServiceConnection, serviceFetch } from "@/lib/service-client";
import type { OrderProfitReport } from "@/lib/order-profit-types";

export type SettlementImportKind = "official-orders" | "forwarder-ledger";

const settlementService = {
  apiPrefix: "/api/settlement",
} as const;

export function settlementServiceConnection() {
  return readServiceConnection(settlementService);
}

export async function settlementServiceFetch(path: string, init?: RequestInit) {
  return serviceFetch(settlementService, path, init);
}

export interface OrderProfitReportResult {
  available: boolean;
  report?: OrderProfitReport;
  error?: string;
}

export interface OrderProfitSummaryResult {
  available: boolean;
  report?: Pick<OrderProfitReport, "summary" | "parameters" | "pricingUnavailable">;
  error?: string;
}

export interface OrderSyncStatus {
  storeId: string;
  storeName: string;
  status: string;
  lastSuccessAt: string | null;
  nextSyncAt: string;
  lastError: string | null;
  updatedAt: string;
}

export interface OrderSyncRun {
  runId: string;
  storeId: string;
  storeName: string;
  trigger: string;
  status: string;
  orderCount: number;
  returnCount: number;
  errorDetail: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface ReturnCase {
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
    itemId: string; productCode: string; productName: string; sku: string; spec: string; quantity: number;
  }>;
}

export type OrderProfitView = "overview" | "official-orders" | "receipts" | "invalid";

export async function loadOrderProfitReport({
  allowMissingPricing = false,
  view,
  page,
  pageSize,
  q,
  receipt,
  sort,
}: {
  allowMissingPricing?: boolean;
  view?: OrderProfitView;
  page?: number;
  pageSize?: number;
  q?: string;
  receipt?: "all" | "received" | "pending";
  sort?: "newest" | "oldest";
} = {}): Promise<OrderProfitReportResult> {
  try {
    const params = new URLSearchParams();
    if (allowMissingPricing) params.set("allowMissingPricing", "true");
    if (view) params.set("view", view);
    if (page !== undefined) params.set("page", String(page));
    if (pageSize !== undefined) params.set("pageSize", String(pageSize));
    if (q) params.set("q", q);
    if (receipt) params.set("receipt", receipt);
    if (sort) params.set("sort", sort);
    const query = params.toString();
    const response = await settlementServiceFetch(query ? `/v1/order-profits?${query}` : "/v1/order-profits");
    if (!response.ok) {
      const detail = await readDetail(response);
      return { available: false, error: detail };
    }
    return { available: true, report: await response.json() as OrderProfitReport };
  } catch {
    return { available: false, error: "结算服务当前不可用，暂时无法读取订单收益。" };
  }
}

export async function loadSettlementImports(): Promise<{
  available: boolean;
  items: OrderProfitReport["imports"];
  error?: string;
}> {
  try {
    const response = await settlementServiceFetch("/v1/imports");
    if (!response.ok) {
      return { available: false, items: [], error: await readDetail(response) };
    }
    const body = await response.json() as { items?: OrderProfitReport["imports"] };
    return { available: true, items: body.items ?? [] };
  } catch {
    return { available: false, items: [], error: "结算服务当前不可用，暂时无法读取导入记录。" };
  }
}

export async function loadOrderProfitSummary(): Promise<OrderProfitSummaryResult> {
  try {
    const response = await settlementServiceFetch("/v1/order-profits?allowMissingPricing=true&view=summary");
    if (!response.ok) {
      const detail = await readDetail(response);
      return { available: false, error: detail };
    }
    return {
      available: true,
      report: await response.json() as Pick<OrderProfitReport, "summary" | "parameters" | "pricingUnavailable">,
    };
  } catch {
    return { available: false, error: "结算服务当前不可用，暂时无法读取订单收益。" };
  }
}

export async function importSettlementFile(
  kind: SettlementImportKind,
  fileName: string,
  bytes: Uint8Array,
  store?: { storeId: string; storeName: string },
): Promise<{ ok: boolean; detail: string }> {
  try {
    const response = await settlementServiceFetch(`/v1/imports/${kind}`, {
      method: "POST",
      headers: {
        "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "x-file-name": encodeURIComponent(fileName),
        ...(store ? {
          "x-store-id": encodeURIComponent(store.storeId),
          "x-store-name": encodeURIComponent(store.storeName),
        } : {}),
      },
      body: new Uint8Array(bytes),
    });
    if (!response.ok) return { ok: false, detail: await readDetail(response) };
    const body = await response.json() as { idempotent?: boolean; item?: { rowCount?: number } };
    const rows = body.item?.rowCount ?? 0;
    return {
      ok: true,
      detail: body.idempotent
        ? `${fileName}：这份文件之前已经导入过，没有重复记录。`
        : `${fileName}：已导入 ${rows} 行。`,
    };
  } catch {
    return { ok: false, detail: `${fileName}：结算服务暂时不可用。` };
  }
}

export async function loadOrderSyncData(): Promise<{
  available: boolean; statuses: OrderSyncStatus[]; runs: OrderSyncRun[]; error?: string;
}> {
  try {
    const [statuses, runs] = await Promise.all([
      settlementServiceFetch("/v1/order-sync-statuses"),
      settlementServiceFetch("/v1/order-sync-runs"),
    ]);
    if (!statuses.ok || !runs.ok) {
      return { available: false, statuses: [], runs: [], error: "暂时无法读取订单同步状态。" };
    }
    const statusBody = await statuses.json() as { items?: OrderSyncStatus[] };
    const runBody = await runs.json() as { items?: OrderSyncRun[] };
    return { available: true, statuses: statusBody.items ?? [], runs: runBody.items ?? [] };
  } catch {
    return { available: false, statuses: [], runs: [], error: "结算服务当前不可用。" };
  }
}

export async function loadReturns(storeId?: string): Promise<{
  available: boolean; items: ReturnCase[]; error?: string;
}> {
  try {
    const query = storeId ? `?storeId=${encodeURIComponent(storeId)}` : "";
    const response = await settlementServiceFetch(`/v1/returns${query}`);
    if (!response.ok) return { available: false, items: [], error: await readDetail(response) };
    const body = await response.json() as { items?: ReturnCase[] };
    return { available: true, items: body.items ?? [] };
  } catch {
    return { available: false, items: [], error: "结算服务当前不可用。" };
  }
}

export async function triggerOrderSync(storeId: string): Promise<{ ok: boolean; detail: string }> {
  try {
    const response = await settlementServiceFetch("/v1/order-sync-runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeId }),
    });
    if (!response.ok) return { ok: false, detail: await readDetail(response) };
    const body = await response.json() as { reused?: boolean };
    return { ok: true, detail: body.reused ? "该店铺已有同步任务正在进行。" : "订单与售后退货同步已开始。" };
  } catch {
    return { ok: false, detail: "结算服务当前不可用。" };
  }
}

async function readDetail(response: Response): Promise<string> {
  const body = await response.json().catch(() => undefined) as { detail?: unknown } | undefined;
  if (typeof body?.detail === "string") return body.detail;
  return `结算服务返回 ${response.status}。`;
}
