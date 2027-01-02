import type {
  FirstListingAction,
  FirstListingObservation,
  FirstListingPad,
  FirstListingTarget,
  PublicationStep,
} from "@commerce/contracts";
import type {
  BrowserActionResult,
  Cn46BackfillPlan,
  MaintenanceSubmissionResult,
  OnlineCatalogSnapshot,
  OnlineProductList,
  OnlineProductSnapshot,
  OnlineSkcSnapshotList,
  PlatformPublicationObservation,
  SheinCategorySuggestion,
  StoreCategoryCatalog,
  StoreCommercePage,
  StoreCommerceQuery,
  StoreOrderLine,
  StorePlatformRuleSet,
  StoreReturnCase,
} from "../types.js";

export type SheinOpenApiEnvironment = "prod" | "test";

export interface SheinOpenApiConfig {
  env: SheinOpenApiEnvironment;
  baseUrl: string;
  authorizeBaseUrl: string;
  appId: string;
  appSecret: string;
  proxyUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  mediaBatchSize?: number;
  randomKey?: () => string;
}

export interface SheinOpenApiStoreCredentials {
  openKeyId: string;
  secretKey: string;
}

export interface SheinOpenApiSignature {
  timestamp: string;
  signature: string;
  randomKey: string;
}

export interface SheinOpenApiWarehouse {
  warehouseCode: string;
  warehouseName: string;
  saleCountryList: string[];
  warehouseType?: number;
}

export interface SheinDocumentStateItem {
  spuName: string;
  version?: string;
  skcList: Array<{
    skcName: string;
    documentSn?: string;
    documentState: number;
    failedReason: string[];
  }>;
}

export interface SheinDiscussRecord {
  discussSn: string;
  discussStatus: number;
  spuName: string;
  skcName: string;
  supplierCode: string;
  productTitle?: string;
  saleAttributeValue: string;
  skuCostPrices: Array<{
    skuCode: string;
    saleAttributeValues: string[];
    suggestCostPrice?: number;
    suggestCostCurrency?: string;
    latestCostPrice?: number;
  }>;
}

export interface SheinModifyShelfResult {
  successCount: number;
  failureCount: number;
  totalCount: number;
  failureResults: Array<{ code?: string; identity?: string; msg?: string }>;
}

export type SheinUploadPicImageType = 1 | 2 | 5 | 6 | 7;

export interface SheinUploadPicResult {
  imageUrl: string;
  width?: number;
  height?: number;
  size?: number;
  imageHexType?: string;
}

export interface SheinPublishQuota {
  isControlled: boolean;
  totalQuota: number | null;
  availableQuota: number | null;
  usedCount: number | null;
}

export interface SheinPublishFillInStandard {
  defaultLanguage?: string;
  currency?: string;
  supplierCodeInSpuDimension?: boolean;
  fillInStandardList: Array<{ fieldKey: string; show?: boolean; required?: boolean }>;
  pictureConfigList: Array<Record<string, unknown>>;
  raw: Record<string, unknown>;
}

export interface SheinPublishOrEditResult {
  spuName: string;
  version?: string;
  skcList: Array<{
    skcName: string;
    skuList: Array<{ skuCode: string; supplierSku: string }>;
  }>;
  raw: Record<string, unknown>;
}

export interface SheinOpenApiPublicationStepInput {
  reviewBatch?: { id: string; spus: string[] };
  mediaReceipts?: Record<string, string>;
  mediaBatchSize?: number;
  imageHashByKey?: Record<string, string>;
  inlineMedia?: Record<string, string>;
  hadCacheProgress?: boolean;
  storeId: string;
  platformStoreId: string;
  attemptId: string;
  step: PublicationStep;
  categoryId: string;
  content: unknown;
  submissionMode: "manual" | "automatic";
  revisionId: string;
  productCode: string;
  platformProductId?: string;
  submittedAt?: string;
}

export interface SheinPublicationMediaTask {
  restoreAfterPads?: boolean;
  colorValueId: string;
  imageType: SheinUploadPicImageType;
  imageSort: number;
  assetRef: string;
  sourceResourceId?: string;
}

export type SupplyCost = { skcName: string; skuCode: string; cost: number; currency: string };

export interface FlattenedCategoryNode {
  id: string;
  label: string;
  leaf: boolean;
  productTypeId?: number;
  path: Array<{ id?: string; label: string }>;
}

export interface StagedOpenApiPublication {
  openKeyId: string;
  attemptId: string;
  categoryId: string;
  content: unknown;
  revisionId: string;
  productCode: string;
  uploadedUrls: Map<string, string>;
  firstListingPads: FirstListingPad[];
  firstListingGalleries: FirstListingTarget["galleries"];
}

export interface SheinOpenApiClient {
  readonly env: SheinOpenApiEnvironment;
  readonly baseUrl: string;
  readonly authorizeBaseUrl: string;
  buildAuthorizeUrl(input: { redirectUrl: string; state: string }): string;
  exchangeTempToken(tempToken: string): Promise<{
    openKeyId: string;
    secretKey: string;
    supplierId?: string;
    rawInfo: Record<string, unknown>;
  }>;
  getBusinessApi<T = unknown>(
    credentials: SheinOpenApiStoreCredentials,
    apiPath: string,
    extraHeaders?: Record<string, string>,
  ): Promise<T>;
  postBusinessApi<T = unknown>(
    credentials: SheinOpenApiStoreCredentials,
    apiPath: string,
    body?: Record<string, unknown>,
    extraHeaders?: Record<string, string>,
  ): Promise<T>;
  queryStoreInfo(credentials: SheinOpenApiStoreCredentials): Promise<Record<string, unknown>>;
  queryPublishQuota(
    credentials: SheinOpenApiStoreCredentials,
    input?: { brandCode?: string },
  ): Promise<SheinPublishQuota>;
  listWarehouses(credentials: SheinOpenApiStoreCredentials): Promise<SheinOpenApiWarehouse[]>;
  readCategories(credentials: SheinOpenApiStoreCredentials): Promise<StoreCategoryCatalog>;
  suggestCategories(
    credentials: SheinOpenApiStoreCredentials,
    input: { url?: string; imagePath?: string; imageBase64?: string; imageFileName?: string; productInfo?: string },
  ): Promise<SheinCategorySuggestion[]>;
  readRules(
    credentials: SheinOpenApiStoreCredentials,
    input: { categoryId: string; scope?: "publication" | "catalog"; categoryLabel?: string },
  ): Promise<StorePlatformRuleSet>;
  listOnlineProducts(credentials: SheinOpenApiStoreCredentials): Promise<OnlineProductList>;
  readOnlineProduct(
    credentials: SheinOpenApiStoreCredentials,
    input: { spu: string; itemCode: string },
  ): Promise<OnlineProductSnapshot>;
  readOnlineProductCatalog(
    credentials: SheinOpenApiStoreCredentials,
    storeCode?: string,
  ): Promise<OnlineCatalogSnapshot>;
  readOnlineSkcSnapshots?(
    credentials: SheinOpenApiStoreCredentials,
  ): Promise<OnlineSkcSnapshotList>;
  submitCn46Backfill(
    credentials: SheinOpenApiStoreCredentials,
    plan: Cn46BackfillPlan,
  ): Promise<MaintenanceSubmissionResult>;
  readOrders(
    credentials: SheinOpenApiStoreCredentials,
    query: StoreCommerceQuery,
  ): Promise<StoreCommercePage<StoreOrderLine>>;
  readReturns(
    credentials: SheinOpenApiStoreCredentials,
    query: StoreCommerceQuery,
  ): Promise<StoreCommercePage<StoreReturnCase>>;
  queryDocumentState(
    credentials: SheinOpenApiStoreCredentials,
    spuList: Array<string | { spuName: string; version?: string }>,
  ): Promise<SheinDocumentStateItem[]>;
  syncPublicationStatus(
    credentials: SheinOpenApiStoreCredentials,
    input: { platformProductId?: string; storeSkus: string[]; title: string; submittedAt?: string },
  ): Promise<PlatformPublicationObservation>;
  queryDiscussList(
    credentials: SheinOpenApiStoreCredentials,
    input?: {
      discussStatus?: 1 | 2 | 3 | 4 | 5 | 6;
      pageNum?: number;
      pageSize?: number;
      startTime?: string;
      endTime?: string;
    },
  ): Promise<{ count: number; items: SheinDiscussRecord[] }>;
  processDiscuss(
    credentials: SheinOpenApiStoreCredentials,
    confirmInfos: Array<{ discussSn: string; discussAuditType: "1" | "2" }>,
  ): Promise<{ successCount: number; failCount: number }>;
  updateCost(
    credentials: SheinOpenApiStoreCredentials,
    input: { spuName: string; skuInfoList: SupplyCost[] },
  ): Promise<void>;
  changeInventoryV2(
    credentials: SheinOpenApiStoreCredentials,
    input: {
      idempotencyKey: string;
      skuCode: string;
      warehouseCode: string;
      changeType: "OVERWRITE" | "ADD" | "SUB";
      changeQuantity: number;
      invType?: "VI" | "JI";
      changeReason?: string;
    },
  ): Promise<void>;
  modifySkcShelf(
    credentials: SheinOpenApiStoreCredentials,
    items: Array<{ skcName: string; shelfState: 1 | 2; siteList?: string[] }>,
  ): Promise<SheinModifyShelfResult>;
  updateSpuTitle(
    credentials: SheinOpenApiStoreCredentials,
    input: { spuName: string; title: string; language?: string },
  ): Promise<{ status: "submitted" | "rejected"; reason?: string }>;
  observeFirstListing(
    credentials: SheinOpenApiStoreCredentials,
    target: FirstListingTarget,
  ): Promise<FirstListingObservation | null>;
  applyFirstListing(
    credentials: SheinOpenApiStoreCredentials,
    target: FirstListingTarget,
    action: FirstListingAction,
    quoteCents?: number,
  ): Promise<"submitted" | "not_applied" | "unknown">;
  uploadPic(
    credentials: SheinOpenApiStoreCredentials,
    input: { filePath?: string; fileBuffer?: Buffer; imageType: SheinUploadPicImageType; fileName?: string },
  ): Promise<SheinUploadPicResult>;
  transformPic(
    credentials: SheinOpenApiStoreCredentials,
    input: { originalUrl: string; imageType: SheinUploadPicImageType },
  ): Promise<{ imageUrl: string }>;
  queryPublishFillInStandard(
    credentials: SheinOpenApiStoreCredentials,
    input?: { categoryId?: string | number; spuName?: string },
  ): Promise<SheinPublishFillInStandard>;
  publishOrEdit(
    credentials: SheinOpenApiStoreCredentials,
    payload: Record<string, unknown>,
  ): Promise<SheinPublishOrEditResult>;
  runPublicationStep(
    credentials: SheinOpenApiStoreCredentials,
    input: SheinOpenApiPublicationStepInput,
  ): Promise<BrowserActionResult>;
  stagePublicationForm(
    credentials: SheinOpenApiStoreCredentials,
    input: {
      storeId: string;
      platformStoreId: string;
      attemptId: string;
      categoryId: string;
      content: unknown;
      revisionId?: string;
      productCode?: string;
    },
  ): Promise<BrowserActionResult>;
  submitStagedPublication(
    credentials: SheinOpenApiStoreCredentials,
    input: { attemptId: string },
  ): Promise<PlatformPublicationObservation>;
  hasStagedPublication(attemptId: string): boolean;
}

export const SHEIN_OPENAPI_PROD_BASE_URL = "https://openapi.sheincorp.com";
export const SHEIN_OPENAPI_TEST_BASE_URL = "https://openapi-test01.sheincorp.cn";
export const SHEIN_OPENAPI_PROD_AUTHORIZE_BASE_URL = "https://openapi-sem.sheincorp.com";
export const SHEIN_OPENAPI_TEST_AUTHORIZE_BASE_URL = "https://openapi-sem-test01.dotfashion.cn";
