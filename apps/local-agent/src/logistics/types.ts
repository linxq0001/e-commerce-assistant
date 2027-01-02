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

export type ShopmellWaybillSyncStatus =
  | "pending"
  | "not_needed"
  | "synced"
  | "not_editable"
  | "ambiguous"
  | "needs_login"
  | "failed";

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
  status: Exclude<ShopmellWaybillSyncStatus, "pending" | "not_needed">;
  planNo?: string;
  detail?: string;
}

export type ShopmellBindItemStatus = "bound" | "already_bound" | "failed" | "skipped";

export interface ShopmellBindItemResult {
  orderNo: string;
  orderSku: string;
  spu?: string;
  matchedSku0?: string;
  matchedSpsku?: string;
  status: ShopmellBindItemStatus;
  detail: string;
}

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
  syncShopmellWaybills?(items: ShopmellWaybillUpdateInput[], onProgress?: (processed: number) => Promise<void>): Promise<ShopmellWaybillUpdateResult[]>;
}

export interface LogisticsProductCreationPayload {
  offer: {
    sourceProductId: string;
    archived: boolean;
    source: { platform: string; productId: string; canonicalUrl: string };
    title: { text: string };
    purchasePrice: { money: { currency: string; amount: string } } | null;
    package?: {
      weightGrams?: number;
      dimensionsCm?: { length: number; width: number; height: number };
    };
    resources: Array<{
      resourceId: string;
      resourceRef: string;
      kind: string;
      role: string | null;
      mimeType: string;
    }>;
    variants: {
      axes: Array<{ code: string; name?: string; values: Array<{ valueId: string; label: string }> }>;
      skus: Array<{
        enabled: boolean;
        selections: Array<{ axisCode: string; valueId: string }>;
        imageResourceIds: string[];
        package?: {
          weightGrams?: number;
          dimensionsCm?: { length: number; width: number; height: number };
        };
      }>;
    };
  };
  selection: {
    selectionId: string;
    productCode: string;
    sourceProductId: string | null;
    pricingQuoteUsd: number | null;
    supplierProductUrl: string;
    weightKg: number;
  } | null;
  selectionCandidates?: Array<{
    selectionId: string;
    decision: string;
    productCode: string;
    supplierProductUrl: string;
    supplierPriceCny: number;
    backupSupplierProductUrls: string[];
  }>;
  images: Array<{
    resourceId: string;
    name: string;
    mimeType: string;
    base64: string;
  }>;
}

export class LogisticsLoginRequiredError extends Error {
  constructor(
    readonly system: LogisticsSystem,
    message?: string,
  ) {
    super(message ?? `${systemLabel(system)}需要登录，请先点击「连接${systemLabel(system)}」完成登录。`);
    this.name = "LogisticsLoginRequiredError";
  }
}

export class LogisticsProfileInUseError extends Error {
  constructor(
    readonly system: LogisticsSystem,
    message?: string,
  ) {
    super(message ?? `${systemLabel(system)}浏览器会话正在被占用，请稍后重试。`);
    this.name = "LogisticsProfileInUseError";
  }
}

export function systemLabel(system: LogisticsSystem): string {
  return system === "miaoshou" ? "妙手" : "ShopMell";
}
