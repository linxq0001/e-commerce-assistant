export type BulkOperationType =
  | "shelf_change"
  | "update_inventory"
  | "update_title"
  | "update_price";

export type PriceEditMode = "fixed" | "delta_amount" | "delta_percent";
export type InventoryEditMode = "OVERWRITE" | "ADD" | "SUB";
export type InventorySizeScope = "all" | "regular" | "specific_sizes" | "out_of_stock";
export type TitleEditMode = "find_replace" | "affix" | "replace_all";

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

export interface OperationStoreOption {
  storeId: string;
  storeName: string;
  openApiReady: boolean;
  connectionStatus: string;
  onlineCount: number;
  offlineCount: number;
  totalCount: number;
  lastSyncedAt: string | null;
}

export interface OperationsWarehouseOption {
  warehouseCode: string;
  warehouseName: string;
  saleCountryList: string[];
}

export interface StoreWarehousesResult {
  storeId: string;
  warehouses: OperationsWarehouseOption[];
  error: string | null;
}

export interface BulkOperationItemView {
  itemId: string;
  jobId: string;
  storeId: string;
  storeName: string;
  spu: string;
  skc: string;
  productCode: string;
  title: string;
  status: "queued" | "running" | "succeeded" | "failed" | "skipped";
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  payload: Record<string, unknown>;
  errorCode: string | null;
  errorMessage: string | null;
  updatedAt: string;
}

export interface BulkOperationJobView {
  jobId: string;
  operationType: BulkOperationType;
  status: "queued" | "running" | "completed" | "partial_failed" | "failed";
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
  items?: BulkOperationItemView[];
}

export interface TitleEditConfig {
  mode: TitleEditMode;
  findText: string;
  replaceText: string;
  useRegex: boolean;
  caseSensitive: boolean;
  prefix: string;
  suffix: string;
  newTitle: string;
}

export interface InventoryEditConfig {
  mode: InventoryEditMode;
  quantity: number;
  scope: InventorySizeScope;
  specificSizesText: string;
  warehouseByStore: Record<string, string>;
}

export interface PriceEditConfig {
  mode: PriceEditMode;
  value: number;
}

export function selectionKey(product: Pick<OperationProductRecord, "storeId" | "skc">): string {
  return `${product.storeId}::${product.skc}`;
}

export function parseBatchCodeTokens(raw: string): string[] {
  const tokens = raw
    .split(/[\r\n,，;；\t ]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  return [...new Set(tokens)];
}

export function computeTargetPriceUsd(
  currentPrice: number | null,
  mode: PriceEditMode,
  value: number,
): number | null {
  if (!Number.isFinite(value)) return null;
  let next: number;
  if (mode === "fixed") {
    next = value;
  } else if (currentPrice === null || !Number.isFinite(currentPrice)) {
    return null;
  } else if (mode === "delta_amount") {
    next = currentPrice + value;
  } else {
    next = currentPrice * (1 + value / 100);
  }
  const rounded = Math.round(next * 100) / 100;
  return Number.isFinite(rounded) && rounded > 0 ? rounded : null;
}

export function computeTargetTitle(
  currentTitle: string,
  config: TitleEditConfig,
): { title: string; error?: string } {
  if (config.mode === "replace_all") {
    const next = config.newTitle.trim();
    return next ? { title: next } : { title: "", error: "目标标题不能为空" };
  }
  if (config.mode === "affix") {
    const next = `${config.prefix}${currentTitle}${config.suffix}`.replace(/\s+/g, " ").trim();
    return next ? { title: next } : { title: "", error: "拼接后标题为空" };
  }
  if (!config.findText) {
    return { title: currentTitle };
  }
  try {
    const flags = config.caseSensitive ? "g" : "gi";
    const pattern = config.useRegex
      ? new RegExp(config.findText, flags)
      : new RegExp(config.findText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
    const next = currentTitle.replace(pattern, config.replaceText).replace(/\s+/g, " ").trim();
    return next ? { title: next } : { title: "", error: "替换后标题为空" };
  } catch (error) {
    return {
      title: currentTitle,
      error: error instanceof Error ? `正则错误：${error.message}` : "正则语法错误",
    };
  }
}

export function normalizeSizeToken(size: string): string {
  return size.trim().replace(/\s+/g, "").toUpperCase();
}

export function parseSpecificSizes(raw: string): string[] {
  return parseBatchCodeTokens(raw).map(normalizeSizeToken).filter(Boolean);
}

export function filterTargetSkusForInventory(
  skus: OperationProductSku[],
  scope: InventorySizeScope,
  specificSizesText: string,
): OperationProductSku[] {
  const validSkus = skus.filter((sku) => Boolean(sku.skuCode));
  if (scope === "all") return validSkus;
  if (scope === "regular") return validSkus.filter((sku) => sku.isRegularSize);
  if (scope === "out_of_stock") {
    return validSkus.filter((sku) => sku.inventory === 0 || sku.inventory === null);
  }
  const wanted = new Set(parseSpecificSizes(specificSizesText));
  if (wanted.size === 0) return [];
  return validSkus.filter((sku) => wanted.has(normalizeSizeToken(sku.size)));
}

export function computeTargetSkuInventory(
  current: number | null,
  mode: InventoryEditMode,
  quantity: number,
): number {
  const qty = Math.max(0, Math.round(Number.isFinite(quantity) ? quantity : 0));
  const base = current !== null && Number.isFinite(current) ? Math.max(0, Math.round(current)) : 0;
  if (mode === "OVERWRITE") return qty;
  if (mode === "ADD") return base + qty;
  return Math.max(0, base - qty);
}

export function groupProductsBySpuForTitle(products: OperationProductRecord[]): Array<{
  key: string;
  primary: OperationProductRecord;
  skcCount: number;
  skcs: string[];
}> {
  const map = new Map<
    string,
    { key: string; primary: OperationProductRecord; skcs: string[] }
  >();
  for (const product of products) {
    const key = `${product.storeId}::${product.spu || product.skc}`;
    const existing = map.get(key);
    if (existing) {
      existing.skcs.push(product.skc);
    } else {
      map.set(key, { key, primary: product, skcs: [product.skc] });
    }
  }
  return [...map.values()].map((entry) => ({
    key: entry.key,
    primary: entry.primary,
    skcCount: entry.skcs.length,
    skcs: entry.skcs,
  }));
}

export function formatOperationTypeLabel(type: BulkOperationType): string {
  switch (type) {
    case "shelf_change":
      return "上下架商品";
    case "update_inventory":
      return "修改库存";
    case "update_title":
      return "修改标题";
    case "update_price":
      return "修改价格";
  }
}

export function formatJobStatusBadge(status: BulkOperationJobView["status"]): {
  label: string;
  className: string;
} {
  switch (status) {
    case "queued":
      return { label: "排队中", className: "bg-slate-100 text-slate-700" };
    case "running":
      return { label: "执行中", className: "bg-blue-100 text-blue-700" };
    case "completed":
      return { label: "全部成功", className: "bg-emerald-100 text-emerald-700" };
    case "partial_failed":
      return { label: "部分失败", className: "bg-amber-100 text-amber-800" };
    case "failed":
      return { label: "全部失败", className: "bg-rose-100 text-rose-700" };
  }
}

export function formatPriceUsd(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `$${value.toFixed(2)}`;
}
