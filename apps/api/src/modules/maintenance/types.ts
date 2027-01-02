export const defaultCn46StoreOrder = ["鞋05", "鞋04", "鞋03", "鞋02", "鞋01"] as const;

export interface MaintenanceStore {
  storeId: string;
  name: string;
  browserStoreName?: string;
  platform: string;
  browserProvider?: "cloak" | "ziniao";
  openApiReady?: boolean;
  connectionStatus?: string;
}

export interface OnlineProductSummary {
  spu: string;
  itemCode: string;
  title?: string;
}

export interface OnlineProductList {
  expectedCount: number;
  scannedAt: string;
  items: OnlineProductSummary[];
}

export interface PackageValue {
  weightGrams: number;
  dimensionsCm: { length: number; width: number; height: number };
  unit: "cm";
}

export interface WarehouseInventory {
  name: string;
  inventory: number;
}

export interface OnlineColorSnapshot {
  color: string;
  skc: string;
  status: "online" | "offline";
  sizePackages?: Array<{
    size: string;
    package?: Omit<Partial<PackageValue>, "dimensionsCm"> & {
      dimensionsCm?: Partial<PackageValue["dimensionsCm"]>;
    };
  }>;
  cn32?: {
    price?: string;
    package?: Omit<Partial<PackageValue>, "dimensionsCm"> & {
      dimensionsCm?: Partial<PackageValue["dimensionsCm"]>;
    };
    warehouses?: WarehouseInventory[];
  };
}

export interface OnlineProductSnapshot {
  spu: string;
  itemCode: string;
  productStatus: "online" | "reviewing" | "offline";
  sizes: string[];
  colors: OnlineColorSnapshot[];
}

export interface Cn46ColorPlan {
  color: string;
  skc: string;
  price: string;
  package: PackageValue;
  warehouse: { name: string; inventory: 1 };
}

export interface Cn46BackfillPlan {
  spu: string;
  itemCode: string;
  sourceSize: "CN32";
  targetSize: "CN46";
  colors: Cn46ColorPlan[];
}

export interface Cn46Verification {
  productStatus: "online" | "reviewing" | "offline";
  colors: Array<{
    color: string;
    skc?: string;
    price?: string;
    package?: Array<string | number | undefined>;
    warehouse?: { name: string; inventory?: string | number };
  }>;
}

export type MaintenanceSubmissionResult = (
  | { state: "succeeded" | "reviewing"; reason?: string }
  | { state: "failed" | "result_unknown"; reason: string }
) & { verification?: Cn46Verification };

export interface MaintenanceWarehouse {
  warehouseCode: string;
  warehouseName: string;
  saleCountryList: string[];
  warehouseType?: number;
}

export interface MaintenanceSupplyCost {
  skcName: string;
  skuCode: string;
  cost: number;
  currency: string;
}

export interface MaintenanceModifyShelfResult {
  successCount: number;
  failureCount: number;
  totalCount: number;
  failureResults: Array<{ code?: string; identity?: string; msg?: string }>;
}

export interface MaintenanceInventoryChangeInput {
  idempotencyKey: string;
  skuCode: string;
  warehouseCode: string;
  changeType: "OVERWRITE" | "ADD" | "SUB";
  changeQuantity: number;
  invType?: "VI" | "JI";
  changeReason?: string;
}

export interface MaintenanceStorePort {
  listStores(): Promise<MaintenanceStore[]>;
  listOnlineProducts(storeId: string): Promise<OnlineProductList>;
  readOnlineProduct(storeId: string, product: OnlineProductSummary): Promise<OnlineProductSnapshot>;
  submitCn46Backfill(storeId: string, plan: Cn46BackfillPlan): Promise<MaintenanceSubmissionResult>;
  listWarehouses?(storeId: string): Promise<MaintenanceWarehouse[]>;
  modifySkcShelf?(
    storeId: string,
    items: Array<{ skcName: string; shelfState: 1 | 2; siteList?: string[] }>,
  ): Promise<MaintenanceModifyShelfResult>;
  changeInventoryV2?(storeId: string, input: MaintenanceInventoryChangeInput): Promise<void>;
  updateCost?(
    storeId: string,
    input: { spuName: string; skuInfoList: MaintenanceSupplyCost[] },
  ): Promise<void>;
  updateSpuTitle?(
    storeId: string,
    input: { spuName: string; title: string; language?: string },
  ): Promise<{ status: "submitted" | "rejected"; reason?: string }>;
}

export type BulkOperationType =
  | "shelf_change"
  | "update_inventory"
  | "update_title"
  | "update_price";

export type BulkOperationJobStatus =
  | "queued"
  | "running"
  | "completed"
  | "partial_failed"
  | "failed";

export type BulkOperationItemStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "skipped";

export interface OperationProductSku {
  skuCode: string;
  supplierSku: string;
  size: string;
  costPrice: number | null;
  currency: string;
  inventory: number | null;
  isRegularSize: boolean;
}

export interface OperationProductRecord {
  storeId: string;
  skc: string;
  storeName: string;
  spu: string;
  productCode: string;
  title: string;
  imageUrl: string;
  categoryId: string;
  color: string;
  shelfStatus: "online" | "offline";
  firstShelfTime: string | null;
  minCostUsd: number | null;
  totalInventory: number;
  regularSizeCount: number;
  inStockRegularSizeCount: number;
  outOfStockSizes: string[];
  skus: OperationProductSku[];
  syncedAt: string;
  updatedAt: string;
}

export interface OperationStoreStat {
  storeId: string;
  storeName: string;
  onlineCount: number;
  offlineCount: number;
  totalCount: number;
  lastSyncedAt: string | null;
}

export interface OperationCatalogQueryFilter {
  storeIds?: string[];
  shelfStatus?: "all" | "online" | "offline";
  q?: string;
  minPrice?: number;
  maxPrice?: number;
  minInventory?: number;
  maxInventory?: number;
  stockFilter?: "all" | "out_of_stock" | "has_stockout_size";
  page?: number;
  pageSize?: number;
}

export type OperationProductPatch =
  | {
      kind: "shelf_change";
      storeId: string;
      skc: string;
      shelfStatus: "online" | "offline";
    }
  | {
      kind: "update_title";
      storeId: string;
      spu: string;
      title: string;
    }
  | {
      kind: "update_price";
      storeId: string;
      skc: string;
      skuPrices: Array<{ skuCode: string; costPrice: number }>;
    }
  | {
      kind: "update_inventory";
      storeId: string;
      skc: string;
      skuInventories: Array<{ skuCode: string; inventory: number }>;
    };

export interface MaintenanceCatalogPort {
  queryProducts(filter: OperationCatalogQueryFilter): Promise<{
    items: OperationProductRecord[];
    total: number;
    page: number;
    pageSize: number;
    storeStats: OperationStoreStat[];
  }>;
  matchProductsByCodes(input: { storeIds?: string[]; tokens: string[] }): Promise<{
    items: OperationProductRecord[];
    matchedTokens: string[];
    unmatchedTokens: string[];
  }>;
  patchProductAfterOperation(patch: OperationProductPatch, now: Date): Promise<void>;
}

export interface BulkOperationItem {
  itemId: string;
  jobId: string;
  storeId: string;
  storeName: string;
  spu: string;
  skc: string;
  productCode: string;
  title: string;
  status: BulkOperationItemStatus;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  payload: Record<string, unknown>;
  errorCode: string | null;
  errorMessage: string | null;
  updatedAt: string;
}

export interface BulkOperationJob {
  jobId: string;
  operationType: BulkOperationType;
  status: BulkOperationJobStatus;
  parentJobId: string | null;
  storeIds: string[];
  summary: string;
  params: Record<string, unknown>;
  totalCount: number;
  succeededCount: number;
  failedCount: number;
  skippedCount: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
  items?: BulkOperationItem[];
}

export interface CreateBulkOperationJobInput {
  operationType: BulkOperationType;
  storeIds: string[];
  summary: string;
  params: Record<string, unknown>;
  parentJobId?: string | null;
  items: Array<{
    storeId: string;
    storeName: string;
    spu: string;
    skc: string;
    productCode: string;
    title: string;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
    payload: Record<string, unknown>;
  }>;
}
