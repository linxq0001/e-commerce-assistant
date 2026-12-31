import type {
  BrowserExecutionIdentity,
  FirstListingPad,
  FirstListingTarget,
  MediaUploadProgress,
} from "@commerce/contracts";

export type StorePlatform = "shein-us-marketplace";
export type BrowserProvider = "cloak" | "ziniao";

export interface StoreBrowserBinding {
  provider: BrowserProvider;
  externalStoreId: string;
  externalStoreName: string;
  verifiedAt?: string;
}

export interface BrowserChallenge {
  challengeId: string;
  kind: "local_file_upload";
  message: string;
  screenshotFilePath?: string;
  expiresAt: string;
}

export interface BrowserIdentityBinding {
  externalStoreId: string;
  platformStoreId: string;
  targetId: string;
  revisionId: string;
  productCode: string;
}

export type BrowserActionResult = (
  | { state: "verified"; verified: true; binding?: BrowserIdentityBinding }
  | { state: "mismatch"; verified: false; mismatches: string[] }
  | {
    state: "identity_mismatch";
    verified: false;
    reason: string;
    expectedIdentity?: Partial<BrowserExecutionIdentity>;
    observedIdentity?: Partial<BrowserExecutionIdentity>;
  }
  | { state: "connection_required"; verified: false; reason: string }
  | { state: "authorization_required"; verified: false; challenge: BrowserChallenge }
  | { state: "upload_busy"; verified: false; reason: string }
  | { state: "resource_timeout"; verified: false; reason: string }
  | { state: "progressed"; verified: false; reason: string }
  | { state: "result_unknown"; verified: false; reason: string }
  | {
    state: "platform_processing" | "published" | "rejected" | "not_found";
    verified: true;
    platformProductId?: string;
    reason?: string;
  }
) & {
  identity?: BrowserExecutionIdentity;
  mediaUpload?: MediaUploadProgress;
  firstListingPads?: FirstListingPad[];
  firstListingGalleries?: FirstListingTarget["galleries"];
};

export interface StorePlatformRuleSet {
  parserVersion: string;
  categories: Array<{
    id: string;
    label: string;
    path?: Array<{ id?: string; label: string }>;
  }>;
  title?: {
    mode: "legacy" | "structured";
    language: string;
    maxLength?: number;
  };
  fields: Array<{
    id: string;
    label?: string;
    labelEn?: string;
    control?:
      | "text"
      | "textarea"
      | "select"
      | "multi-select"
      | "ratio-list"
      | "radio"
      | "checkbox"
      | "number";
    required: boolean;
    requirement?: "required" | "recommended" | "optional";
    options?: string[];
    optionLabels?: Record<string, string>;
    conditions?: Array<{ fieldId: string; equals: string }>;
    constraints?: {
      minLength?: number;
      maxLength?: number;
      minimum?: number;
      maximum?: number;
      step?: number;
      pattern?: string;
      ratioTotal?: number;
      maximumSelections?: number;
    };
  }>;
  variantAxes?: Array<{
    id: string;
    label: string;
    labelEn?: string;
    role?: "main" | "other";
    requirement?: "required" | "recommended" | "optional";
    supportsImages?: boolean;
    options: Array<{
      id: string;
      label: string;
      labelEn?: string;
      groupId?: string;
      groupLabel?: string;
    }>;
  }>;
  variantAxisLimit?: number;
  media?: { minimumWidth?: number; minimumHeight?: number; maximumCount?: number };
}

export interface StoreCategoryCatalog {
  parserVersion: string;
  truncated?: boolean;
  nodeCount?: number;
  source?: string;
  categories: Array<{
    id: string;
    label: string;
    leaf?: boolean;
    path?: Array<{ id?: string; label: string }>;
  }>;
}

export interface PlatformPublicationObservation {
  state: "platform_processing" | "published" | "rejected" | "result_unknown" | "not_found";
  platformProductId?: string;
  reason?: string;
  identity?: BrowserExecutionIdentity;
  skcNames?: string[];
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

export interface OnlineProductSnapshot {
  spu: string;
  itemCode: string;
  productStatus: "online" | "reviewing" | "offline";
  sizes: string[];
  colors: Array<{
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
      warehouses?: Array<{ name: string; inventory: number }>;
    };
  }>;
}

export interface OnlineCatalogSku {
  skuCode: string;
  supplierSku: string;
  size: string;
  costPrice: number | null;
  currency: string;
  inventory: number | null;
  isRegularSize: boolean;
}

export interface OnlineCatalogSkc {
  spu: string;
  skc: string;
  productCode: string;
  title: string;
  imageUrl: string;
  categoryId: string;
  color: string;
  shelfStatus: "online" | "offline";
  firstShelfTime: string | null;
  skus: OnlineCatalogSku[];
  minCostUsd: number | null;
  totalInventory: number;
  regularSizeCount: number;
  inStockRegularSizeCount: number;
  outOfStockSizes: string[];
}

export interface OnlineCatalogSnapshot {
  scannedAt: string;
  expectedSpuCount: number;
  scannedSpuCount: number;
  failedSpuCount: number;
  items: OnlineCatalogSkc[];
}

export interface OnlineSkcPricingSnapshot extends OnlineCatalogSkc {
  mainPriceUsd: number | null;
  ppPriceUsd: number | null;
  mainInventory: number;
  ppInventory: number;
  regularSizePricesUsd: number[];
}

export interface OnlineSkcSnapshotList {
  scannedAt: string;
  expectedSpuCount: number;
  scannedSpuCount: number;
  failedSpuCount: number;
  items: OnlineSkcPricingSnapshot[];
}

export interface StoreOrderLine {
  lineId: string;
  orderNumber: string;
  orderStatus: string;
  orderCreatedAt: string;
  updatedAt: string;
  requiredAt: string;
  productName: string;
  productCode: string;
  spec: string;
  sheinSku: string;
  skc: string;
  productId: string;
  trackingNumber: string;
  packageCode: string;
  currency: string;
  expectedIncome: number;
  consumptionTaxCny: number;
  fulfillmentServiceFeeCny: number;
  fulfillmentFeeUsd?: number | null;
  shippingSubsidyUsd?: number | null;
  stockMark: string;
  fulfillmentMode?: string;
  signedAt?: string;
  productImageUrl?: string;
  state: string;
  city: string;
}

export interface StoreReturnItem {
  itemId: string;
  orderLineId: string;
  productId: string;
  productCode: string;
  productName: string;
  sku: string;
  spec: string;
  quantity: number;
}

export interface StoreReturnCase {
  returnId: string;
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
  items: StoreReturnItem[];
}

export interface StoreCommerceQuery {
  from: string;
  to: string;
  cursor?: string;
}

export interface StoreCommercePage<T> {
  items: T[];
  nextCursor?: string;
}

export interface Cn46BackfillPlan {
  spu: string;
  itemCode: string;
  sourceSize: "CN32";
  targetSize: "CN46";
  colors: Array<{
    color: string;
    skc: string;
    price: string;
    package: PackageValue;
    warehouse: { name: string; inventory: 1 };
  }>;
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

export interface StoreMarketAnalysisQuery {
  category: "women_shoes" | "women_apparel" | "women_bags" | "women_brooches";
  site: "US";
  limit: number;
}

export interface SheinCategorySuggestion {
  categoryId: string;
  order?: number;
  vote?: number;
}

export interface NegotiationTicket {
  spu: string;
  id: string;
  skc: string;
  color: string;
  status?: "actionable" | "accepted" | "rejected";
  items: Array<{ skuId?: string; size: number | null; amountCents: number | null }>;
}

export function uniformFirstListingQuote(
  target: FirstListingTarget,
  tickets: NegotiationTicket[],
): number | undefined {
  const normalize = (value: string | undefined) =>
    value?.replace(/[\s\u00a0]+/g, "").replace(/色$/, "").toLowerCase() ?? "";
  const expected = target.skus.map(({ color, size }) => `${normalize(color)}:${size}`);
  const actual = tickets.flatMap((ticket) =>
    ticket.items.map(({ skuId, size, amountCents }) => ({
      key: `${normalize(ticket.color)}:${size}`,
      skuId,
      amountCents,
    })),
  );
  if (
    !target.skus.length
    || tickets.some(({ spu }) => spu !== target.spu)
    || new Set(tickets.map(({ skc }) => skc)).size !== tickets.length
    || new Set(tickets.map(({ id }) => id)).size !== tickets.length
    || target.skus.some(({ color, size }) => !normalize(color) || !Number.isInteger(size))
    || actual.length !== expected.length
    || new Set(expected).size !== expected.length
    || actual.some(({ skuId, amountCents }) => !skuId || amountCents === null || !Number.isSafeInteger(amountCents))
    || new Set(actual.map(({ skuId }) => skuId)).size !== actual.length
    || expected.some((key) => actual.filter((item) => item.key === key).length !== 1)
  ) {
    return undefined;
  }
  const amounts = [...new Set(actual.map(({ amountCents }) => amountCents))];
  return amounts.length === 1 ? (amounts[0] ?? undefined) : undefined;
}
