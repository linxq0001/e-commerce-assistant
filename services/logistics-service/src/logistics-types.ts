export const logisticsSystems = ["miaoshou", "shopmell"] as const;
export type LogisticsSystem = (typeof logisticsSystems)[number];

export const logisticsNodeKeys = [
  "collect_miaoshou",
  "sync_shopmell_orders",
  "bind_shopmell_products",
  "online_fulfill_shopmell",
  "import_shopmell_inbound",
] as const;
export type LogisticsNodeKey = (typeof logisticsNodeKeys)[number];
export type LogisticsNodeStatus = "pending" | "running" | "completed" | "failed" | "skipped";

export type MiaoshouSourceMode = "openapi" | "browser" | "auto";

export interface LogisticsAutomationProgress {
  processed: number;
  total?: number;
  summary?: string;
}

export interface ProcurementLogistics {
  orderNo: string;
  purchaseNos: string[];
  quantity: number;
  carrier: string;
  tracking: string;
}

export interface ProcurementLogisticsTarget {
  orderNo: string;
  purchaseOrderNo?: string;
}

export interface ProcurementLogisticsClient {
  readonly mode: "openapi" | "browser";
  collectPendingInbound(
    onProgress?: (progress: LogisticsAutomationProgress) => Promise<void> | void,
  ): Promise<ProcurementLogistics[]>;
  queryByOrders(
    targets: ProcurementLogisticsTarget[],
  ): Promise<Map<string, ProcurementLogistics>>;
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
  previousTracking?: string;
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

export type LogisticsRefreshRunStatus =
  | "queued"
  | "running"
  | "completed"
  | "completed_with_errors"
  | "needs_login"
  | "failed";

export type LogisticsRefreshRun = {
  refreshId: string;
  trigger: "manual" | "scheduled";
  status: LogisticsRefreshRunStatus;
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
};

export interface ShopmellWaybillUpdateInput {
  orderNo: string;
  purchaseOrderNo?: string;
  previousTracking?: string;
  planNo?: string | null;
  carrier: string;
  tracking: string;
}

export interface ShopmellWaybillUpdateResult {
  orderNo: string;
  status: Exclude<ShopmellWaybillSyncStatus, "pending" | "not_needed" | "not_editable">;
  planNo?: string;
  detail?: string;
}

export type ShopmellBindItemStatus = "bound" | "already_bound" | "failed" | "skipped";

export type ShopmellBindRunStatus =
  | "queued"
  | "running"
  | "completed"
  | "completed_with_errors"
  | "needs_login"
  | "failed";

export interface ShopmellBindItemResult {
  orderNo: string;
  orderSku: string;
  spu?: string;
  matchedSku0?: string;
  matchedSpsku?: string;
  status: ShopmellBindItemStatus;
  detail: string;
}

export type ShopmellBindRunItem = {
  itemKey: string;
  bindId: string;
  orderNo: string;
  orderSku: string;
  spu?: string;
  matchedSku0?: string;
  matchedSpsku?: string;
  status: ShopmellBindItemStatus;
  detail: string;
  updatedAt: string;
};

export type ShopmellBindRun = {
  bindId: string;
  trigger: "manual" | "export";
  exportId?: string | null;
  status: ShopmellBindRunStatus;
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
};

export interface ShopmellBindMetrics {
  orderSearches: number;
  orderSearchMs: number;
  productSearchMs: number;
  productCreateMs?: number;
  matchMs: number;
  confirmMs: number;
}

export interface ShopmellBindProgress {
  processed: number;
  total?: number;
  summary?: string;
}

export interface ShopmellOrderSyncResult {
  detail: string;
  selectedStoreCount?: number;
  dateRangeLabel?: string;
}

export interface ShopmellOnlineFulfillResult {
  fulfilledOrderNos: string[];
  alreadyFulfilledOrderNos: string[];
  failedItems: Array<{ orderNo: string; detail: string }>;
  detail: string;
}

export interface ShopmellOrdersSession {
  syncOrders(options?: {
    dateRangeLabel?: string;
  }): Promise<ShopmellOrderSyncResult>;
  bindOrderProducts(options?: {
    orderNos?: string[];
    onProgress?: (progress: ShopmellBindProgress) => Promise<void> | void;
    onMetrics?: (metrics: ShopmellBindMetrics) => void;
    historicalColorSlugs?: ReadonlyMap<string, string>;
  }): Promise<ShopmellBindItemResult[]>;
  onlineFulfillOrders?(options: {
    orderNos: string[];
  }): Promise<ShopmellOnlineFulfillResult>;
  importInboundExcel(
    filePath: string,
    options?: {
      storageWarehouse?: string;
      packingWarehouse?: string;
    },
  ): Promise<{ detail: string }>;
}

export interface LogisticsAutomation {
  connect(system: LogisticsSystem, visible: boolean): Promise<"connected" | "needs_login">;
  collectMiaoshou(
    onProgress?: (progress: LogisticsAutomationProgress) => Promise<void> | void,
  ): Promise<ProcurementLogistics[]>;
  syncShopmellOrders?(options?: {
    dateRangeLabel?: string;
  }): Promise<ShopmellOrderSyncResult>;
  importShopmellInboundExcel?(
    filePath: string,
    options?: {
      storageWarehouse?: string;
      packingWarehouse?: string;
    },
  ): Promise<{ detail: string }>;
  bindShopmellOrderProducts?(options?: {
    orderNos?: string[];
    onProgress?: (progress: ShopmellBindProgress) => Promise<void> | void;
    onMetrics?: (metrics: ShopmellBindMetrics) => void;
    historicalColorSlugs?: ReadonlyMap<string, string>;
  }): Promise<ShopmellBindItemResult[]>;
  onlineFulfillShopmellOrders?(options: {
    orderNos: string[];
  }): Promise<ShopmellOnlineFulfillResult>;
  runShopmellOrdersSession?<T>(
    work: (session: ShopmellOrdersSession) => Promise<T>,
  ): Promise<T>;
  syncShopmellWaybills?(items: ShopmellWaybillUpdateInput[]): Promise<ShopmellWaybillUpdateResult[]>;
}
