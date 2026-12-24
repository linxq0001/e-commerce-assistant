import "server-only";
import { readServiceConnection, serviceFetch } from "@/lib/service-client";

const logisticsService = {
  urlEnv: "LOGISTICS_SERVICE_URL",
  tokenEnv: "LOGISTICS_SERVICE_TOKEN",
  defaultUrl: "http://127.0.0.1:4107",
} as const;

export type LogisticsSystem = "miaoshou" | "shopmell";

export interface LogisticsConnection {
  system: LogisticsSystem;
  status: "not_connected" | "connected" | "needs_login";
  lastVerifiedAt: string | null;
}

export interface LogisticsSyncItem {
  orderNo: string;
  purchaseOrderNo: string;
  carrier: string;
  tracking: string;
  quantity: number;
  planNo: string | null;
  status: string;
  detail: string | null;
}

export type LogisticsNodeKey =
  | "collect_miaoshou"
  | "sync_shopmell_orders"
  | "bind_shopmell_products"
  | "online_fulfill_shopmell"
  | "import_shopmell_inbound";

export type LogisticsNodeStatus = "pending" | "running" | "completed" | "failed" | "skipped";

export interface LogisticsSyncNode {
  nodeKey: LogisticsNodeKey;
  nodeOrder: number;
  title: string;
  status: LogisticsNodeStatus;
  processedCount: number;
  totalCount: number;
  summary: string | null;
  data: Record<string, unknown> | null;
  errorDetail: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
}

export type LogisticsInboundExportStatus = "generated" | "importing" | "imported" | "import_failed";

export type ShopmellWaybillSyncStatus =
  | "pending"
  | "not_needed"
  | "synced"
  | "not_editable"
  | "ambiguous"
  | "needs_login"
  | "failed";

export interface LogisticsInboundExportRow {
  orderNo: string;
  carrier: string;
  tracking: string;
  quantity: number;
  purchaseOrderNo?: string;
  logisticsUpdatedAt?: string;
  shopmellPlanNo?: string | null;
  shopmellSyncStatus?: ShopmellWaybillSyncStatus;
  shopmellSyncDetail?: string | null;
  shopmellSyncedAt?: string | null;
}

export interface LogisticsInboundExport {
  exportId: string;
  runId: string;
  fileName: string;
  rowCount: number;
  rows: LogisticsInboundExportRow[];
  importStatus: LogisticsInboundExportStatus;
  importDetail: string | null;
  createdAt: string;
  importedAt: string | null;
  logisticsRefreshedAt?: string | null;
}

export interface LogisticsRefreshRun {
  refreshId: string;
  trigger: "manual" | "scheduled";
  status: "queued" | "running" | "completed" | "completed_with_errors" | "needs_login" | "failed";
  checkedExportCount: number;
  checkedOrderCount: number;
  updatedOrderCount: number;
  shopmellUpdatedCount: number;
  errorCount: number;
  errorDetail: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
}

export type ShopmellBindItemStatus = "bound" | "already_bound" | "failed" | "skipped";

export interface ShopmellBindRunItem {
  itemKey: string;
  bindId: string;
  orderNo: string;
  orderSku: string;
  spu?: string | null;
  matchedSku0?: string | null;
  matchedSpsku?: string | null;
  status: ShopmellBindItemStatus;
  detail: string;
  updatedAt: string;
}

export interface ShopmellBindRun {
  bindId: string;
  trigger: "manual" | "export";
  exportId?: string | null;
  status: "queued" | "running" | "completed" | "completed_with_errors" | "needs_login" | "failed";
  totalItemCount: number;
  boundCount: number;
  alreadyBoundCount: number;
  failedCount: number;
  skippedCount: number;
  errorDetail: string | null;
  fulfillSummary?: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  items?: ShopmellBindRunItem[];
}

export interface LogisticsSyncRun {
  runId: string;
  trigger: "manual" | "scheduled";
  status: string;
  sourceCount: number;
  linkedCount: number;
  updatedCount: number;
  unchangedCount: number;
  pendingCount: number;
  errorCount: number;
  errorDetail: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  items: LogisticsSyncItem[];
  nodes?: LogisticsSyncNode[];
  inboundExport?: LogisticsInboundExport | null;
}

export function logisticsServiceConnection() {
  return readServiceConnection(logisticsService);
}

export async function logisticsServiceFetch(path: string, init?: RequestInit) {
  return serviceFetch(logisticsService, path, init);
}

export async function loadLogisticsOverview(): Promise<{
  available: boolean;
  connections: LogisticsConnection[];
  runs: LogisticsSyncRun[];
  miaoshouSourceMode?: "openapi" | "browser";
}> {
  try {
    const [connectionResponse, runResponse, refreshResponse] = await Promise.all([
      logisticsServiceFetch("/v1/connections"),
      logisticsServiceFetch("/v1/sync-runs"),
      logisticsServiceFetch("/v1/refresh-runs").catch(() => undefined),
    ]);
    if (!connectionResponse.ok || !runResponse.ok) {
      return { available: false, connections: [], runs: [] };
    }
    const connectionBody = await connectionResponse.json() as { items: LogisticsConnection[] };
    const runBody = await runResponse.json() as { items: LogisticsSyncRun[] };
    const refreshBody = refreshResponse?.ok
      ? await refreshResponse.json() as { miaoshouSourceMode?: "openapi" | "browser" }
      : {};
    return {
      available: true,
      connections: connectionBody.items,
      runs: runBody.items,
      ...(refreshBody.miaoshouSourceMode ? { miaoshouSourceMode: refreshBody.miaoshouSourceMode } : {}),
    };
  } catch {
    return { available: false, connections: [], runs: [] };
  }
}

export async function loadLogisticsDashboard(inboundQuery = ""): Promise<{
  available: boolean;
  connections: LogisticsConnection[];
  runs: LogisticsSyncRun[];
  inboundExports?: LogisticsInboundExport[];
  inboundSearchResults?: LogisticsInboundExport[];
  inboundSearchError?: boolean;
  refreshRuns?: LogisticsRefreshRun[];
  bindRuns?: ShopmellBindRun[];
  nextRefreshAt?: string | null;
  miaoshouSourceMode?: "openapi" | "browser";
  shopmellHeadless?: boolean;
  error?: string;
}> {
  try {
    const [connectionResponse, runResponse, exportResponse, refreshResponse, bindResponse, settingsResponse, searchResponse] = await Promise.all([
      logisticsServiceFetch("/v1/connections"),
      logisticsServiceFetch("/v1/sync-runs"),
      logisticsServiceFetch("/v1/inbound-exports").catch(() => undefined),
      logisticsServiceFetch("/v1/refresh-runs").catch(() => undefined),
      logisticsServiceFetch("/v1/bind-runs").catch(() => undefined),
      logisticsServiceFetch("/v1/settings").catch(() => undefined),
      inboundQuery ? logisticsServiceFetch(`/v1/inbound-exports?${new URLSearchParams({ q: inboundQuery })}`).catch(() => undefined) : undefined,
    ]);
    if (!connectionResponse.ok || !runResponse.ok) {
      return { available: false, connections: [], runs: [], error: "采购物流服务暂时不可用。" };
    }
    const connectionBody = await connectionResponse.json() as { items: LogisticsConnection[] };
    const runBody = await runResponse.json() as { items: LogisticsSyncRun[] };
    const exportBody = exportResponse?.ok
      ? await exportResponse.json() as { items: LogisticsInboundExport[] }
      : { items: [] };
    const refreshBody = refreshResponse?.ok
      ? await refreshResponse.json() as {
        items?: LogisticsRefreshRun[];
        nextRefreshAt?: string | null;
        miaoshouSourceMode?: "openapi" | "browser";
      }
      : {};
    const bindBody = bindResponse?.ok
      ? await bindResponse.json() as { items?: ShopmellBindRun[] }
      : {};
    const settingsBody = settingsResponse?.ok
      ? await settingsResponse.json() as { shopmellHeadless?: boolean }
      : {};
    const inboundSearchResults = searchResponse?.ok
      ? (await searchResponse.json() as { items: LogisticsInboundExport[] }).items
      : undefined;
    return {
      available: true,
      connections: connectionBody.items,
      runs: runBody.items,
      inboundExports: exportBody.items,
      ...(inboundSearchResults ? { inboundSearchResults } : {}),
      ...(inboundQuery && !searchResponse?.ok ? { inboundSearchError: true } : {}),
      refreshRuns: refreshBody.items ?? [],
      bindRuns: bindBody.items ?? [],
      nextRefreshAt: refreshBody.nextRefreshAt ?? null,
      shopmellHeadless: settingsBody.shopmellHeadless ?? true,
      ...(refreshBody.miaoshouSourceMode ? { miaoshouSourceMode: refreshBody.miaoshouSourceMode } : {}),
    };
  } catch {
    return { available: false, connections: [], runs: [], error: "采购物流服务暂时不可用。" };
  }
}
