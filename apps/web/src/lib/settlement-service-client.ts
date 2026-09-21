import "server-only";
import type { OrderProfitReport } from "@/lib/order-profit-types";

export type SettlementImportKind = "official-orders" | "forwarder-ledger";

export function settlementServiceConnection() {
  return {
    baseUrl: (process.env.SETTLEMENT_SERVICE_URL ?? "http://127.0.0.1:4105").replace(/\/$/, ""),
    token: process.env.SETTLEMENT_SERVICE_TOKEN ?? "",
  };
}

export async function settlementServiceFetch(path: string, init?: RequestInit) {
  const connection = settlementServiceConnection();
  return fetch(`${connection.baseUrl}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${connection.token}`,
      ...init?.headers,
    },
    cache: "no-store",
  });
}

export interface OrderProfitReportResult {
  available: boolean;
  report?: OrderProfitReport;
  error?: string;
}

export async function loadOrderProfitReport(): Promise<OrderProfitReportResult> {
  try {
    const response = await settlementServiceFetch("/v1/order-profits");
    if (!response.ok) {
      const detail = await readDetail(response);
      return { available: false, error: detail };
    }
    return { available: true, report: await response.json() as OrderProfitReport };
  } catch {
    return { available: false, error: "结算服务当前不可用，暂时无法读取订单收益。" };
  }
}

export async function importSettlementFile(
  kind: SettlementImportKind,
  fileName: string,
  bytes: Uint8Array,
): Promise<{ ok: boolean; detail: string }> {
  try {
    const response = await settlementServiceFetch(`/v1/imports/${kind}`, {
      method: "POST",
      headers: {
        "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "x-file-name": encodeURIComponent(fileName),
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

async function readDetail(response: Response): Promise<string> {
  const body = await response.json().catch(() => undefined) as { detail?: unknown } | undefined;
  if (typeof body?.detail === "string") return body.detail;
  return `结算服务返回 ${response.status}。`;
}
