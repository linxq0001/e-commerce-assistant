import { validPadGroups } from "@commerce/publishing-contracts";
import { prepareUploadImage } from "./shein-upload-image.js";
import { createHash, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import type {
  BrowserExecutionIdentity,
  FirstListingAction,
  FirstListingObservation,
  FirstListingPad,
  FirstListingTarget,
  PublicationStep,
} from "@commerce/publishing-contracts";
import type {
  BrowserActionResult,
  Cn46BackfillPlan,
  MaintenanceSubmissionResult,
  OnlineProductList,
  OnlineProductSnapshot,
  OnlineProductSummary,
  PlatformPublicationObservation,
  StoreCategoryCatalog,
  StoreCommercePage,
  StoreCommerceQuery,
  StoreOrderLine,
  StorePlatformRuleSet,
  StoreReturnCase,
} from "./store-browser.js";
import { uniformFirstListingQuote, type NegotiationTicket } from "./shein-first-listing.js";
import { isSupportedPublicationCategory, normalizeCategoryCatalog, normalizeSheinRuleSet } from "./shein-rules.js";
import { maintenanceSourceMismatches } from "./cn46-source.js";
import { StoreRequestError } from "./stores.js";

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

type SupplyCost = { skcName: string; skuCode: string; cost: number; currency: string };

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
  submitCn46Backfill(credentials: SheinOpenApiStoreCredentials, plan: Cn46BackfillPlan): Promise<MaintenanceSubmissionResult>;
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
    input?: { discussStatus?: 1 | 2 | 3 | 4 | 5 | 6; pageNum?: number; pageSize?: number; startTime?: string; endTime?: string },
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

const SHEIN_AES_IV = Buffer.from("space-station-default-iv", "utf8").subarray(0, 16);
const SHEIN_ORDER_PAGE_SIZE = 30;
const SHEIN_AFTERSALES_DETAIL_BATCH_SIZE = 10;
const SHEIN_MAX_WINDOW_MS = 48 * 60 * 60 * 1_000 - 1_000; // 47h 59m 59s, strictly <= 48h
const SHEIN_EMPTY_SLICE_FAST_FORWARD_LIMIT = 5;
const SHEIN_CURSOR_PREFIX = "shein-openapi-v1:";
const UTC_PLUS_8_OFFSET_MS = 8 * 60 * 60 * 1_000;

const ORDER_STATUS_LABELS: Record<string, string> = {
  "1": "待处理",
  "2": "待发货",
  "3": "待SHEIN发货",
  "4": "已发货",
  "5": "已签收",
  "6": "已退款",
  "7": "待揽收",
  "8": "已报损",
  "9": "已拒收",
};

const AFTERSALES_STATUS_LABELS: Record<string, string> = {
  "1": "待处理",
  "2": "待审核",
  "3": "待买家选择",
  "4": "待买家退货",
  "5": "待交接",
  "6": "已妥投",
  "7": "退货异常待审核",
  "8": "SHEIN仓中转",
  "9": "同意退款",
  "10": "争议处理中",
  "11": "已关闭",
  "12": "已完成",
  "13": "已取消",
  "14": "待补发",
  "15": "待卖家上传面单",
  "16": "待买家反馈",
};

const RETURN_PACKAGE_STATUS_LABELS: Record<string, string> = {
  "0": "未寄出",
  "1": "待揽收",
  "2": "运输中",
  "3": "派送中",
  "4": "已妥投",
  "5": "已签收",
  "6": "退回中",
  "8": "运输中",
};

export function createSheinOpenApiConfigFromEnv(
  envSource: Record<string, string | undefined> = process.env,
): SheinOpenApiConfig | undefined {
  const appId = envSource.SHEIN_OPENAPI_APP_ID?.trim();
  const appSecret = envSource.SHEIN_OPENAPI_APP_SECRET?.trim();
  if (!appId || !appSecret) return undefined;

  const env: SheinOpenApiEnvironment = envSource.SHEIN_OPENAPI_ENV?.trim().toLowerCase() === "test"
    ? "test"
    : "prod";
  const baseUrl = (envSource.SHEIN_OPENAPI_BASE_URL?.trim()
    || (env === "test" ? SHEIN_OPENAPI_TEST_BASE_URL : SHEIN_OPENAPI_PROD_BASE_URL))
    .replace(/\/+$/, "");
  const authorizeBaseUrl = (envSource.SHEIN_OPENAPI_AUTHORIZE_BASE_URL?.trim()
    || (env === "test" ? SHEIN_OPENAPI_TEST_AUTHORIZE_BASE_URL : SHEIN_OPENAPI_PROD_AUTHORIZE_BASE_URL))
    .replace(/\/+$/, "");
  const proxyUrl = envSource.SHEIN_OPENAPI_PROXY_URL?.trim() || undefined;

  return {
    env,
    baseUrl,
    authorizeBaseUrl,
    appId,
    appSecret,
    ...(proxyUrl ? { proxyUrl } : {}),
  };
}

/**
 * SHEIN OpenAPI 签名算法：
 * 1. value = `${id}&${timestamp}&${apiPath}`（不含 query string）
 * 2. key = `${secret}${randomKey}`（randomKey 为 5 位随机字符）
 * 3. hashValue = HMAC-SHA256(value, key).hex()
 * 4. signature = randomKey + Base64(utf8(hashValue))
 */
export function signSheinOpenApiRequest(input: {
  id: string;
  secret: string;
  apiPath: string;
  timestamp?: string;
  randomKey?: string;
}): SheinOpenApiSignature {
  const timestamp = input.timestamp ?? String(Date.now());
  const randomKey = input.randomKey ?? randomBytes(3).toString("hex").slice(0, 5);
  const pathWithoutQuery = normalizeApiPath(input.apiPath);
  const signString = `${input.id}&${timestamp}&${pathWithoutQuery}`;
  const hmacKey = `${input.secret}${randomKey}`;
  const hashHex = createHmac("sha256", hmacKey).update(signString, "utf8").digest("hex");
  const base64Hash = Buffer.from(hashHex, "utf8").toString("base64");
  return {
    timestamp,
    randomKey,
    signature: `${randomKey}${base64Hash}`,
  };
}

/**
 * 解密 `/open-api/auth/get-by-token` 返回的加密 `secretKey`。
 * 算法：AES-128-CBC / PKCS7，密钥取 APP_SECRET 前 16 字节，IV 取 `space-station-default-iv` 前 16 字节。
 */
export function decryptSheinSecretKey(encryptedSecretKey: string, appSecret: string): string {
  const keyBuffer = Buffer.alloc(16, 0);
  Buffer.from(appSecret, "utf8").copy(keyBuffer, 0, 0, 16);
  const decipher = createDecipheriv("aes-128-cbc", keyBuffer, SHEIN_AES_IV);
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encryptedSecretKey.trim(), "base64")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

export function buildSheinAuthorizeUrl(input: {
  authorizeBaseUrl?: string;
  appId: string;
  redirectUrl: string;
  state: string;
}): string {
  const base = (input.authorizeBaseUrl ?? SHEIN_OPENAPI_PROD_AUTHORIZE_BASE_URL).replace(/\/+$/, "");
  const encodedRedirect = Buffer.from(input.redirectUrl, "utf8").toString("base64");
  return `${base}/#/empower?appid=${encodeURIComponent(input.appId)}&redirectUrl=${encodeURIComponent(encodedRedirect)}&state=${encodeURIComponent(input.state)}`;
}

export function formatSheinUtc8DateTime(epochMs: number): string {
  const shifted = new Date(epochMs + UTC_PLUS_8_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  const hours = String(shifted.getUTCHours()).padStart(2, "0");
  const minutes = String(shifted.getUTCMinutes()).padStart(2, "0");
  const seconds = String(shifted.getUTCSeconds()).padStart(2, "0");
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

export function splitSheinOrderWindows(
  fromIso: string,
  toIso: string,
): Array<{ startTime: string; endTime: string }> {
  const fromMs = Date.parse(fromIso);
  const toMs = Date.parse(toIso);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs > toMs) return [];

  const startMs = Math.floor(fromMs / 1_000) * 1_000;
  const endMs = Math.max(startMs + 1_000, Math.floor(toMs / 1_000) * 1_000);

  const slices: Array<{ startTime: string; endTime: string }> = [];
  let cursorMs = startMs;
  while (cursorMs < endMs) {
    const sliceEndMs = Math.min(endMs, cursorMs + SHEIN_MAX_WINDOW_MS);
    slices.push({
      startTime: formatSheinUtc8DateTime(cursorMs),
      endTime: formatSheinUtc8DateTime(sliceEndMs),
    });
    if (sliceEndMs >= endMs) break;
    cursorMs = sliceEndMs + 1_000;
    if (cursorMs >= endMs) {
      slices.push({
        startTime: formatSheinUtc8DateTime(endMs - 1_000),
        endTime: formatSheinUtc8DateTime(endMs),
      });
      break;
    }
  }
  return slices;
}

export function createSheinOpenApiClient(config: SheinOpenApiConfig): SheinOpenApiClient {
  const baseUrl = config.baseUrl.replace(/\/+$/, "");
  const authorizeBaseUrl = config.authorizeBaseUrl.replace(/\/+$/, "");
  const timeoutMs = config.timeoutMs ?? 15_000;
  const now = config.now ?? (() => Date.now());
  const randomKey = config.randomKey;

  let cachedProxyDispatcher: unknown | undefined;
  const categoryTreeCache = new Map<string, {
    expiresAt: number;
    catalog: StoreCategoryCatalog;
    byId: Map<string, FlattenedCategoryNode>;
  }>();
  const attributeTemplateCache = new Map<string, {
    expiresAt: number;
    optionsByAttrId: Map<number, Set<string>>;
  }>();

  async function resolveDispatcher(): Promise<unknown | undefined> {
    if (!config.proxyUrl || config.fetchImpl) return undefined;
    if (cachedProxyDispatcher) return cachedProxyDispatcher;
    try {
      const undiciModuleName = "undici";
      const undici = await import(undiciModuleName) as { ProxyAgent?: new (uri: string) => unknown };
      if (!undici.ProxyAgent) return undefined;
      cachedProxyDispatcher = new undici.ProxyAgent(config.proxyUrl);
      return cachedProxyDispatcher;
    } catch {
      throw new StoreRequestError(
        "shein_openapi_proxy_unavailable",
        "SHEIN_OPENAPI_PROXY_URL is configured, but undici ProxyAgent is not available in this runtime.",
        409,
      );
    }
  }

  async function requestJsonEnvelope<T>(
    method: "GET" | "POST",
    apiPath: string,
    headers: Record<string, string>,
    body?: Record<string, unknown>,
  ): Promise<{ info: T; msg: string; traceId: string; code: string }> {
    const normalizedPath = normalizeApiPath(apiPath);
    const fetchFn = config.fetchImpl ?? fetch;
    const dispatcher = await resolveDispatcher();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      const init: RequestInit & { dispatcher?: unknown } = {
        method,
        headers: {
          ...(method === "POST" ? { "Content-Type": "application/json;charset=UTF-8" } : {}),
          ...headers,
        },
        ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
        signal: controller.signal,
        ...(dispatcher ? { dispatcher } : {}),
      };
      response = await fetchFn(`${baseUrl}${normalizedPath}`, init);
    } catch (error) {
      throw new StoreRequestError(
        "shein_openapi_network_error",
        error instanceof Error ? error.message : "SHEIN OpenAPI request failed.",
        409,
        { apiPath: normalizedPath },
      );
    } finally {
      clearTimeout(timer);
    }

    const rawText = await response.text();
    let payload: Record<string, unknown>;
    try {
      payload = rawText ? JSON.parse(rawText) as Record<string, unknown> : {};
    } catch {
      throw new StoreRequestError(
        "shein_openapi_invalid_response",
        `SHEIN OpenAPI returned non-JSON response (HTTP ${response.status}).`,
        409,
        { apiPath: normalizedPath, status: response.status },
      );
    }

    if (!response.ok) {
      throw new StoreRequestError(
        "shein_openapi_http_error",
        clean(payload.msg) || `SHEIN OpenAPI HTTP ${response.status}`,
        409,
        {
          apiPath: normalizedPath,
          status: response.status,
          sheinCode: clean(payload.code),
          traceId: clean(payload.traceId),
        },
      );
    }

    const code = clean(payload.code);
    if (code !== "0") {
      throw new StoreRequestError(
        "shein_openapi_rejected",
        clean(payload.msg) || `SHEIN OpenAPI rejected request with code ${code || "unknown"}.`,
        409,
        {
          apiPath: normalizedPath,
          sheinCode: code,
          traceId: clean(payload.traceId),
        },
      );
    }

    if (normalizedPath === "/open-api/goods/product/publishOrEdit") {
      const info = asRecord(payload.info);
      if (!clean(info.spu_name ?? info.spuName)) {
        const shape = (value: unknown) => value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
        const traceId = clean(payload.traceId);
        console.warn("SHEIN publishOrEdit missing SPU", {
          traceId: /^[a-zA-Z0-9_-]{1,128}$/.test(traceId) ? traceId : null,
          code,
          infoType: shape(payload.info),
          fields: ["spu_name", "spuName", "version", "skc_list", "skcList", "data", "errorList", "error_list"]
            .filter((key) => Object.hasOwn(info, key)),
          dataType: shape(info.data),
        });
      }
    }
    return {
      info: payload.info as T,
      msg: clean(payload.msg),
      traceId: clean(payload.traceId),
      code,
    };
  }

  async function requestJson<T>(
    method: "GET" | "POST",
    apiPath: string,
    headers: Record<string, string>,
    body?: Record<string, unknown>,
  ): Promise<T> {
    return (await requestJsonEnvelope<T>(method, apiPath, headers, body)).info;
  }

  async function getBusinessApi<T = unknown>(
    credentials: SheinOpenApiStoreCredentials,
    apiPath: string,
    extraHeaders: Record<string, string> = {},
  ): Promise<T> {
    const signed = signSheinOpenApiRequest({
      id: credentials.openKeyId,
      secret: credentials.secretKey,
      apiPath,
      timestamp: String(now()),
      ...(randomKey ? { randomKey: randomKey() } : {}),
    });
    return await requestJson<T>(
      "GET",
      apiPath,
      {
        "x-lt-openKeyId": credentials.openKeyId,
        "x-lt-timestamp": signed.timestamp,
        "x-lt-signature": signed.signature,
        ...extraHeaders,
      },
    );
  }

  const stagedPublications = new Map<string, StagedOpenApiPublication>();

  async function postBusinessApiEnvelope<T = unknown>(
    credentials: SheinOpenApiStoreCredentials,
    apiPath: string,
    body: Record<string, unknown> = {},
    extraHeaders: Record<string, string> = {},
  ): Promise<{ info: T; msg: string; traceId: string; code: string }> {
    const signed = signSheinOpenApiRequest({
      id: credentials.openKeyId,
      secret: credentials.secretKey,
      apiPath,
      timestamp: String(now()),
      ...(randomKey ? { randomKey: randomKey() } : {}),
    });
    return await requestJsonEnvelope<T>(
      "POST",
      apiPath,
      {
        "x-lt-openKeyId": credentials.openKeyId,
        "x-lt-timestamp": signed.timestamp,
        "x-lt-signature": signed.signature,
        ...extraHeaders,
      },
      body,
    );
  }

  async function postBusinessApi<T = unknown>(
    credentials: SheinOpenApiStoreCredentials,
    apiPath: string,
    body: Record<string, unknown> = {},
    extraHeaders: Record<string, string> = {},
  ): Promise<T> {
    return (await postBusinessApiEnvelope<T>(credentials, apiPath, body, extraHeaders)).info;
  }

  async function postMultipartBusinessApi<T = unknown>(
    credentials: SheinOpenApiStoreCredentials,
    apiPath: string,
    formData: FormData,
    extraHeaders: Record<string, string> = {},
  ): Promise<T> {
    const normalizedPath = normalizeApiPath(apiPath);
    const signed = signSheinOpenApiRequest({
      id: credentials.openKeyId,
      secret: credentials.secretKey,
      apiPath: normalizedPath,
      timestamp: String(now()),
      ...(randomKey ? { randomKey: randomKey() } : {}),
    });
    const fetchFn = config.fetchImpl ?? fetch;
    const dispatcher = await resolveDispatcher();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(timeoutMs, 30_000));
    let response: Response;
    try {
      const init: RequestInit & { dispatcher?: unknown } = {
        method: "POST",
        headers: {
          "x-lt-openKeyId": credentials.openKeyId,
          "x-lt-timestamp": signed.timestamp,
          "x-lt-signature": signed.signature,
          ...extraHeaders,
        },
        body: formData,
        signal: controller.signal,
        ...(dispatcher ? { dispatcher } : {}),
      };
      response = await fetchFn(`${baseUrl}${normalizedPath}`, init);
    } catch (error) {
      throw new StoreRequestError(
        "shein_openapi_network_error",
        error instanceof Error ? error.message : "SHEIN OpenAPI multipart upload failed.",
        409,
        { apiPath: normalizedPath },
      );
    } finally {
      clearTimeout(timer);
    }

    const rawText = await response.text();
    let payload: Record<string, unknown>;
    try {
      payload = rawText ? JSON.parse(rawText) as Record<string, unknown> : {};
    } catch {
      throw new StoreRequestError(
        "shein_openapi_invalid_response",
        `SHEIN OpenAPI returned non-JSON response (HTTP ${response.status}).`,
        409,
        { apiPath: normalizedPath, status: response.status },
      );
    }

    if (!response.ok) {
      throw new StoreRequestError(
        "shein_openapi_http_error",
        clean(payload.msg) || `SHEIN OpenAPI HTTP ${response.status}`,
        409,
        {
          apiPath: normalizedPath,
          status: response.status,
          sheinCode: clean(payload.code),
          traceId: clean(payload.traceId),
        },
      );
    }

    const code = clean(payload.code);
    if (code !== "0") {
      throw new StoreRequestError(
        "shein_openapi_rejected",
        clean(payload.msg) || `SHEIN OpenAPI rejected request with code ${code || "unknown"}.`,
        409,
        {
          apiPath: normalizedPath,
          sheinCode: code,
          traceId: clean(payload.traceId),
        },
      );
    }

    return payload.info as T;
  }

  async function uploadPic(
    credentials: SheinOpenApiStoreCredentials,
    input: { filePath?: string; fileBuffer?: Buffer; imageType: SheinUploadPicImageType; fileName?: string },
    prepare = false,
  ): Promise<SheinUploadPicResult> {
    const filePath = clean(input.filePath);
    if (!input.fileBuffer && !filePath) {
      throw new StoreRequestError("invalid_request", "Image filePath is required.", 400);
    }
    const original = input.fileBuffer ?? await readFile(filePath);
    const image = prepare ? await prepareUploadImage(original, input.imageType) : undefined;
    const fileBuffer = image?.data ?? original;
    const resolvedName = image
      ? `product.${image.extension}`
      : clean(input.fileName) || (filePath ? basename(filePath) : "") || "image.jpg";
    const formData = new FormData();
    formData.append("image_type", String(input.imageType));
    formData.append("file", new Blob([new Uint8Array(fileBuffer)], { type: inferImageMimeType(resolvedName) }), resolvedName);
    const info = await postMultipartBusinessApi<Record<string, unknown>>(
      credentials,
      "/open-api/goods/upload-pic",
      formData,
      { language: "zh-cn" },
    );
    const imageUrl = clean(info?.image_url ?? info?.imageUrl);
    if (!imageUrl) {
      throw new StoreRequestError(
        "shein_openapi_invalid_response",
        "SHEIN upload-pic response is missing image_url.",
        409,
      );
    }
    const width = finiteNumber(info?.width);
    const height = finiteNumber(info?.height);
    const size = finiteNumber(info?.size);
    const imageHexType = clean(info?.image_hex_type ?? info?.imageHexType) || undefined;
    return {
      imageUrl,
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(size !== undefined ? { size } : {}),
      ...(imageHexType ? { imageHexType } : {}),
    };
  }

  async function transformPic(
    credentials: SheinOpenApiStoreCredentials,
    input: { originalUrl: string; imageType: SheinUploadPicImageType },
  ): Promise<{ imageUrl: string }> {
    const originalUrl = clean(input.originalUrl);
    if (!originalUrl) {
      throw new StoreRequestError("invalid_request", "originalUrl is required.", 400);
    }
    const info = await postBusinessApi<Record<string, unknown>>(
      credentials,
      "/open-api/goods/transform-pic",
      {
        image_type: input.imageType,
        original_url: originalUrl,
      },
      { language: "zh-cn" },
    );
    const imageUrl = clean(info?.transformed ?? info?.image_url ?? info?.imageUrl);
    if (!imageUrl) {
      throw new StoreRequestError(
        "shein_openapi_invalid_response",
        "SHEIN transform-pic response is missing transformed URL.",
        409,
      );
    }
    return { imageUrl };
  }

  async function queryPublishFillInStandard(
    credentials: SheinOpenApiStoreCredentials,
    input: { categoryId?: string | number; spuName?: string } = {},
  ): Promise<SheinPublishFillInStandard> {
    const body: Record<string, unknown> = {};
    if (input.categoryId !== undefined && clean(input.categoryId)) {
      const numeric = finiteNumber(input.categoryId);
      body.category_id = numeric !== undefined ? numeric : clean(input.categoryId);
    }
    if (input.spuName && clean(input.spuName)) {
      body.spu_name = clean(input.spuName);
    }
    const info = await postBusinessApi<Record<string, unknown>>(
      credentials,
      "/open-api/goods/query-publish-fill-in-standard",
      body,
      { language: "zh-cn" },
    );
    const raw = asRecord(info);
    const rawStandards = Array.isArray(raw.fill_in_standard_list)
      ? raw.fill_in_standard_list
      : Array.isArray(raw.fillInStandardList)
        ? raw.fillInStandardList
        : [];
    const fillInStandardList = rawStandards.map(asRecord).flatMap((item) => {
      const fieldKey = clean(item.field_key ?? item.fieldKey);
      if (!fieldKey) return [];
      return [{
        fieldKey,
        ...(typeof item.show === "boolean" ? { show: item.show } : {}),
        ...(typeof item.required === "boolean" ? { required: item.required } : {}),
      }];
    });
    const rawPics = Array.isArray(raw.picture_config_list)
      ? raw.picture_config_list
      : Array.isArray(raw.pictureConfigList)
        ? raw.pictureConfigList
        : [];
    const defaultLanguage = clean(raw.default_language ?? raw.defaultLanguage) || undefined;
    const currency = clean(raw.currency) || undefined;
    const supplierCodeInSpuDimension = typeof raw.supplier_code_in_spu_dimension === "boolean"
      ? raw.supplier_code_in_spu_dimension
      : typeof raw.supplierCodeInSpuDimension === "boolean"
        ? raw.supplierCodeInSpuDimension
        : undefined;
    return {
      ...(defaultLanguage ? { defaultLanguage } : {}),
      ...(currency ? { currency } : {}),
      ...(supplierCodeInSpuDimension !== undefined ? { supplierCodeInSpuDimension } : {}),
      fillInStandardList,
      pictureConfigList: rawPics.map(asRecord),
      raw,
    };
  }

  async function publishOrEdit(
    credentials: SheinOpenApiStoreCredentials,
    payload: Record<string, unknown>,
  ): Promise<SheinPublishOrEditResult> {
    const { info, msg: topMsg, traceId } = await postBusinessApiEnvelope<Record<string, unknown>>(
      credentials,
      "/open-api/goods/product/publishOrEdit",
      payload,
      { language: "zh-cn" },
    );
    const raw = asRecord(info);
    const spuName = clean(raw.spu_name ?? raw.spuName);
    if (!spuName) {
      const data = asRecord(raw.data);
      const extractErrors = (value: unknown): string[] => {
        if (typeof value === "string") return clean(value) ? [clean(value)] : [];
        if (Array.isArray(value)) return value.flatMap(extractErrors);
        const entry = asRecord(value);
        if (!Object.keys(entry).length) return [];
        const text = clean(
          entry.errorMsg ?? entry.error_msg ?? entry.failedReason ?? entry.failed_reason ??
          entry.fail_reason ?? entry.failReason ?? entry.message ?? entry.msg ?? entry.reason,
        );
        const skcMap = asRecord(entry.skc_error_message_map ?? entry.skcErrorMessageMap);
        const collected = [
          ...(text ? [text] : []),
          ...extractErrors(entry.messages),
          ...Object.values(skcMap).flatMap(extractErrors),
        ];
        const prefix = clean(entry.form_name ?? entry.formName);
        if (!prefix) return collected;
        return collected.map((item) => (item.startsWith(`${prefix}:`) ? item : `${prefix}: ${item}`));
      };
      const cleanedTopMsg = clean(topMsg);
      const details = [...new Set([
        ...extractErrors(raw.errorList ?? raw.error_list),
        ...extractErrors(raw.pre_valid_result ?? raw.preValidResult),
        ...extractErrors(raw.field_valid_result ?? raw.fieldValidResult),
        ...extractErrors(raw.errors),
        ...extractErrors(raw.errorMsg ?? raw.error_msg ?? raw.failedReason ?? raw.failed_reason),
        ...extractErrors(raw.fail_reason ?? raw.failReason ?? raw.message ?? raw.msg ?? raw.reason),
        ...extractErrors(data.errorList ?? data.error_list),
        ...extractErrors(data.pre_valid_result ?? data.preValidResult),
        ...extractErrors(data.field_valid_result ?? data.fieldValidResult),
        ...extractErrors(data.errors),
        ...extractErrors(data.errorMsg ?? data.error_msg ?? data.failedReason ?? data.failed_reason),
        ...extractErrors(data.fail_reason ?? data.failReason ?? data.message ?? data.msg ?? data.reason),
        ...(cleanedTopMsg && !/^(ok|success)$/i.test(cleanedTopMsg) ? [cleanedTopMsg] : []),
      ])];
      const hasBusinessErrors = details.length > 0;
      if (!hasBusinessErrors) {
        const sanitizeForDiagnostics = (value: unknown, depth = 0): unknown => {
          if (value === null || value === undefined || typeof value !== "object") return value;
          if (depth >= 5) return Array.isArray(value) ? `[Array(${value.length})]` : "[Object]";
          if (Array.isArray(value)) return value.slice(0, 5).map((item) => sanitizeForDiagnostics(item, depth + 1));
          const out: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            if (/secret|token|key|password|auth/i.test(k)) continue;
            out[k] = sanitizeForDiagnostics(v, depth + 1);
          }
          return out;
        };
        const tracePart = /^[a-zA-Z0-9_-]{1,128}$/.test(traceId) ? `traceId=${traceId}` : "";
        const infoType = info === null ? "null" : Array.isArray(info) ? "array" : typeof info;
        const snippet = info !== null && info !== undefined
          ? `info=${JSON.stringify(sanitizeForDiagnostics(info)).slice(0, 400)}`
          : "";
        details.push(...[tracePart, `infoType=${infoType}`, snippet].filter(Boolean));
      }
      throw new StoreRequestError(
        hasBusinessErrors ? "shein_openapi_rejected" : "shein_openapi_invalid_response",
        details.length
          ? `SHEIN publishOrEdit response is missing spu_name. (${details.join("; ")})`
          : "SHEIN publishOrEdit response is missing spu_name.",
        409,
      );
    }
    const version = clean(raw.version) || undefined;
    const rawSkcs = Array.isArray(raw.skc_list ?? raw.skcList)
      ? (raw.skc_list ?? raw.skcList) as unknown[]
      : [];
    const skcList = rawSkcs.map(asRecord).map((skc) => {
      const rawSkus = Array.isArray(skc.sku_list ?? skc.skuList)
        ? (skc.sku_list ?? skc.skuList) as unknown[]
        : [];
      return {
        skcName: clean(skc.skc_name ?? skc.skcName),
        skuList: rawSkus.map(asRecord).map((sku) => ({
          skuCode: clean(sku.sku_code ?? sku.skuCode),
          supplierSku: clean(sku.supplier_sku ?? sku.supplierSku),
        })),
      };
    });
    return {
      spuName,
      ...(version ? { version } : {}),
      skcList,
      raw,
    };
  }

  async function uploadPublicationMedia(
    credentials: SheinOpenApiStoreCredentials,
    staged: StagedOpenApiPublication,
    batchSize = 0,
    imageHashByKey?: Record<string, string>,
    inlineMedia?: Record<string, string>,
    hadCacheProgress = false,
  ): Promise<{ mismatches: string[]; firstListingPads: FirstListingPad[]; firstListingGalleries: FirstListingTarget["galleries"] }> {
    const tasks = collectPublicationMediaTasks(staged.content);
    if (!tasks.length) {
      return {
        mismatches: ["At least one local product image is required."],
        firstListingPads: [],
        firstListingGalleries: [],
      };
    }
    const prepare = batchSize > 0;
    const inFlightByHash = new Map<string, Promise<string>>();
    const uploadSingleTask = async (task: (typeof tasks)[number]): Promise<string> => {
      for (let retry = 0; ; retry++) {
        try {
          const inlineBase64 = inlineMedia?.[task.assetRef];
          return /^https?:\/\//i.test(task.assetRef)
            ? isSheinHostedImageUrl(task.assetRef) ? task.assetRef
              : (await transformPic(credentials, { originalUrl: task.assetRef, imageType: task.imageType })).imageUrl
            : (await uploadPic(credentials, {
                filePath: task.assetRef,
                ...(inlineBase64 ? { fileBuffer: Buffer.from(inlineBase64, "base64") } : {}),
                imageType: task.imageType,
              }, prepare)).imageUrl;
        } catch (error) {
          const status = error instanceof StoreRequestError ? Number(error.details.status) : 0;
          const rateLimited = error instanceof StoreRequestError && error.code === "shein_openapi_rejected"
            && /限流|频繁|rate\s*limit|too\s*many|qps|frequency|busy/i.test(error.message);
          const transient = error instanceof StoreRequestError && (error.code === "shein_openapi_network_error"
            || status === 408 || status === 429 || status >= 500 || rateLimited);
          if (!transient || retry >= 3) throw error;
          await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** retry));
        }
      }
    };
    const uploadTask = async (task: (typeof tasks)[number]) => {
      const cacheKey = mediaUploadKey(task);
      if (staged.uploadedUrls.has(cacheKey)) return;
      const hashKey = imageHashByKey?.[cacheKey];
      if (hashKey) {
        let pending = inFlightByHash.get(hashKey);
        if (!pending) {
          pending = uploadSingleTask(task);
          inFlightByHash.set(hashKey, pending);
        }
        try {
          const url = await pending;
          staged.uploadedUrls.set(cacheKey, url);
        } catch (error) {
          inFlightByHash.delete(hashKey);
          throw error;
        }
        return;
      }
      const url = await uploadSingleTask(task);
      staged.uploadedUrls.set(cacheKey, url);
    };
    const isTaskAvailable = (task: (typeof tasks)[number]) =>
      inlineMedia === undefined
      || /^https?:\/\//i.test(task.assetRef)
      || Boolean(inlineMedia[task.assetRef])
      || existsSync(task.assetRef);
    if (batchSize > 1) {
      const pendingByKey = new Map<string, (typeof tasks)[number]>();
      const selectedHashes = new Set<string>();
      for (const task of tasks) {
        const key = mediaUploadKey(task);
        if (staged.uploadedUrls.has(key) || pendingByKey.has(key) || !isTaskAvailable(task)) continue;
        const hashKey = imageHashByKey?.[key];
        if (hashKey && selectedHashes.has(hashKey)) {
          pendingByKey.set(key, task);
          continue;
        }
        if (selectedHashes.size >= batchSize || (!hashKey && pendingByKey.size >= batchSize)) continue;
        pendingByKey.set(key, task);
        if (hashKey) selectedHashes.add(hashKey);
        if (!imageHashByKey && pendingByKey.size >= batchSize) break;
      }
      if (pendingByKey.size > 0) {
        await Promise.all([...pendingByKey.values()].map(uploadTask));
      } else if (!hadCacheProgress) {
        const firstMissing = tasks.find((task) => !staged.uploadedUrls.has(mediaUploadKey(task)));
        if (firstMissing) await uploadTask(firstMissing);
      }
    } else {
      let uploadedAny = false;
      for (const task of tasks) {
        const cacheKey = mediaUploadKey(task);
        if (staged.uploadedUrls.has(cacheKey) || !isTaskAvailable(task)) continue;
        await uploadTask(task);
        uploadedAny = true;
        if (batchSize === 1) break;
      }
      if (!uploadedAny && !hadCacheProgress) {
        const firstMissing = tasks.find((task) => !staged.uploadedUrls.has(mediaUploadKey(task)));
        if (firstMissing) await uploadTask(firstMissing);
      }
    }
    const receipts = computeFirstListingMediaReceipts(staged.content, staged.uploadedUrls);
    staged.firstListingPads = receipts.firstListingPads;
    staged.firstListingGalleries = receipts.firstListingGalleries;
    return {
      mismatches: [],
      firstListingPads: receipts.firstListingPads,
      firstListingGalleries: receipts.firstListingGalleries,
    };
  }

  async function executeStagedSubmission(
    credentials: SheinOpenApiStoreCredentials,
    staged: StagedOpenApiPublication,
  ): Promise<PlatformPublicationObservation> {
    const { byId } = await loadCategoryTree(credentials, false);
    const node = byId.get(staged.categoryId);
    if (!node || node.productTypeId === undefined) {
      return {
        state: "result_unknown",
        reason: `Category ${staged.categoryId} was not found in SHEIN OpenAPI category tree or has no product_type_id.`,
      };
    }
    const [warehouses, attributeOptionsById] = await Promise.all([
      listWarehouses(credentials).catch(() => [] as SheinOpenApiWarehouse[]),
      loadAttributeOptionMap(credentials, node.productTypeId).catch(() => undefined),
    ]);
    const defaults = asRecord(asRecord(staged.content).defaults);
    const desiredWarehouse = clean(defaults.warehouse) || "零界限-美东JFK";
    const matches = warehouses.filter((wh) => wh.warehouseCode === desiredWarehouse || wh.warehouseName === desiredWarehouse);
    if (matches.length !== 1) {
      return { state: "result_unknown", reason: "无法唯一确认目标仓库，未提交商品。" };
    }
    const built = buildSheinPublishPayload({
      categoryId: staged.categoryId,
      productTypeId: node.productTypeId,
      content: staged.content,
      uploadedUrls: staged.uploadedUrls,
      warehouseCode: matches[0]!.warehouseCode,
      ...(attributeOptionsById ? { attributeOptionsById } : {}),
      ...(staged.productCode ? { productCodeFallback: staged.productCode } : {}),
    });
    if (built.mismatches.length || !built.payload) {
      return {
        state: "result_unknown",
        reason: `SHEIN publish payload is incomplete: ${built.mismatches.join(", ")}`,
      };
    }
    if (stagedPublications.get(staged.attemptId) !== staged) {
      return { state: "result_unknown", reason: "该提交已发出或准备状态已失效，请同步平台状态。" };
    }
    stagedPublications.delete(staged.attemptId);
    const published = await publishOrEdit(credentials, built.payload);
    return {
      state: "platform_processing",
      platformProductId: published.spuName,
    };
  }

  async function loadCategoryTree(credentials: SheinOpenApiStoreCredentials, forceRefresh = false) {
    const cached = categoryTreeCache.get(credentials.openKeyId);
    if (!forceRefresh && cached && cached.expiresAt > now()) {
      return cached;
    }
    let info: { data?: unknown[] } | undefined;
    for (let retry = 0; ; retry++) {
      try {
        info = await postBusinessApi<{ data?: unknown[] }>(
          credentials,
          "/open-api/goods/query-category-tree",
          {},
          { language: "zh-cn" },
        );
        break;
      } catch (error) {
        const status = error instanceof StoreRequestError ? Number(error.details.status) : 0;
        const transient = error instanceof StoreRequestError
          && (error.code === "shein_openapi_network_error" || status === 408 || status === 429 || status >= 500);
        if (!transient || retry >= 2) throw error;
        await new Promise((resolve) => setTimeout(resolve, 200 * 2 ** retry));
      }
    }
    const { catalog, byId } = flattenSheinCategoryTree(info?.data);
    if (!catalog.categories.length) {
      throw new StoreRequestError(
        "platform_category_catalog_unrecognized",
        "SHEIN OpenAPI returned an empty category tree.",
        409,
      );
    }
    const entry = {
      expiresAt: now() + 10 * 60 * 1_000,
      catalog,
      byId,
    };
    categoryTreeCache.set(credentials.openKeyId, entry);
    return entry;
  }

  async function loadAttributeOptionMap(
    credentials: SheinOpenApiStoreCredentials,
    productTypeId: number,
  ): Promise<Map<number, Set<string>> | undefined> {
    const cacheKey = `${credentials.openKeyId}:${productTypeId}`;
    const cached = attributeTemplateCache.get(cacheKey);
    if (cached && cached.expiresAt > now()) {
      return cached.optionsByAttrId;
    }
    const info = await postBusinessApi<{ data?: unknown[] }>(
      credentials,
      "/open-api/goods/query-attribute-template",
      { product_type_id_list: [productTypeId] },
      { language: "zh-cn" },
    );
    const group = Array.isArray(info?.data) ? asRecord(info.data[0]) : asRecord(info?.data);
    const infos = Array.isArray(group.attribute_infos) ? group.attribute_infos.map(asRecord) : [];
    if (!infos.length) return undefined;
    const optionsByAttrId = new Map<number, Set<string>>();
    for (const item of infos) {
      const attrId = finiteNumber(item.attribute_id);
      if (attrId === undefined) continue;
      const values = Array.isArray(item.attribute_value_info_list)
        ? item.attribute_value_info_list.map(asRecord)
        : [];
      const optionIds = new Set(
        values.map((val) => clean(val.attribute_value_id)).filter(Boolean),
      );
      optionsByAttrId.set(attrId, optionIds);
    }
    attributeTemplateCache.set(cacheKey, {
      expiresAt: now() + 10 * 60 * 1_000,
      optionsByAttrId,
    });
    return optionsByAttrId;
  }

  async function listWarehouses(credentials: SheinOpenApiStoreCredentials): Promise<SheinOpenApiWarehouse[]> {
    const info = await getBusinessApi<{ list?: unknown[] }>(
      credentials,
      "/open-api/msc/warehouse/list",
    );
    const rows = Array.isArray(info?.list) ? info.list : [];
    return rows.flatMap((entry) => {
      const row = asRecord(entry);
      const warehouseCode = clean(row.warehouseCode);
      const warehouseName = clean(row.warehouseName);
      if (!warehouseCode || !warehouseName) return [];
      const saleCountryList = Array.isArray(row.saleCountryList)
        ? row.saleCountryList.map(clean).filter(Boolean)
        : [];
      const warehouseType = finiteNumber(row.warehouseType);
      return [{
        warehouseCode,
        warehouseName,
        saleCountryList,
        ...(warehouseType !== undefined ? { warehouseType } : {}),
      }];
    });
  }

  async function readFirstListingStock(credentials: SheinOpenApiStoreCredentials, skuCodes: string[]) {
    const stockBySku = new Map<string, Array<{ warehouseCode: string; inventory: number }>>();
    let empty = skuCodes.length > 0;
    for (let offset = 0; offset < skuCodes.length; offset += 50) {
      const info = await postBusinessApi<unknown>(credentials, "/open-api/stock/stock-query", {
        invType: "VI", skuCodeList: skuCodes.slice(offset, offset + 50),
      });
      if (!Array.isArray(info) || info.length !== 0) empty = false;
      collectStockBySku(info, stockBySku);
    }
    return { stockBySku, empty };
  }

  async function readMaintenanceSource(credentials: SheinOpenApiStoreCredentials, input: { spu: string; itemCode: string }) {
    const [spuInfo, warehouses] = await Promise.all([
      postBusinessApi<Record<string, unknown>>(
        credentials,
        "/open-api/goods/spu-info",
        { spuName: input.spu, languageList: ["zh-cn", "en"] },
        { language: "zh-cn" },
      ),
      listWarehouses(credentials).catch(() => [] as SheinOpenApiWarehouse[]),
    ]);
    const skuCodes = collectSpuSkuCodes(spuInfo);
    const stockBySku = new Map<string, Array<{ warehouseCode: string; inventory: number }>>();
    for (let offset = 0; offset < skuCodes.length; offset += 50) {
      const chunk = skuCodes.slice(offset, offset + 50);
      const stockInfo = await postBusinessApi<unknown>(
        credentials,
        "/open-api/stock/stock-query",
        { warehouseType: 2, skuCodeList: chunk },
      ).catch(() => []);
      collectStockBySku(stockInfo, stockBySku);
    }
    const snapshot = mapSheinSpuInfoToSnapshot(spuInfo, {
      spu: input.spu,
      itemCode: input.itemCode,
      warehouses,
      stockBySku,
    });
    return { snapshot, spuInfo, warehouses };
  }

  async function recolorPermission(credentials: SheinOpenApiStoreCredentials, spu: string) {
    const permission = await postBusinessApi<{ editable?: boolean; reason?: string }>(
      credentials, "/open-api/goods/product/check-edit-permission", { spuName: spu }, { language: "CN" },
    ).catch(() => null);
    if (permission?.editable === true) return undefined;
    return clean(permission?.reason) || "尚未确认 SHEIN 允许编辑该商品，暂不复色。";
  }

  async function partialEdit(
    credentials: SheinOpenApiStoreCredentials, spu: string, groups: Array<{ skc_name: string }>,
  ): Promise<"submitted" | "not_applied" | "unknown"> {
    const docs = await postBusinessApi<{ data?: unknown[] }>(
      credentials, "/open-api/goods/query-document-state", { spuList: [{ spuName: spu }] }, { language: "zh-cn" },
    );
    const rows = parseSheinDocumentStateRows(docs?.data).filter((row) => row.spuName === spu);
    const states = rows[0]?.skcList ?? [];
    if (rows.length !== 1 || states.some((row) => row.documentState !== 2)
      || !groups.every((group) => states.some((row) => row.skcName === group.skc_name))) return "not_applied";
    try {
      const result = await postBusinessApi<Record<string, unknown>>(
        credentials, "/open-api/goods/product/partialEdit",
        { spu_name: spu, skc_list: groups }, { language: "zh-cn" },
      );
      return clean(result?.spu_name ?? result?.spuName) === spu ? "submitted" : "unknown";
    } catch {
      // 写入后断线只允许后续回读确认，不能再提交一次。
      return "unknown";
    }
  }

  // 只在同一授权的一轮扫描内共享读结果。写前和写后回读均绕开缓存。
  type Scan = { id: string; tickets?: SheinDiscussRecord[]; docs?: SheinDocumentStateItem[] };
  const scans = new Map<string, Scan>();
  function scanFor(credentials: SheinOpenApiStoreCredentials, id: string) {
    const previous = scans.get(credentials.openKeyId);
    if (previous?.id === id) return previous;
    const scan: Scan = { id };
    scans.set(credentials.openKeyId, scan);
    return scan;
  }

  const changeInventoryV2: SheinOpenApiClient["changeInventoryV2"] = async (credentials, input) => {
    const info = await postBusinessApi<{ failedList?: Array<{ reason?: string }> }>(
      credentials, "/open-api/stock/change-inventory/v2",
      { updateSkuInventoryQuantityRequests: [{
        ...input, idempotencyKey: input.idempotencyKey.slice(0, 32), invType: input.invType ?? "VI",
      }] },
    );
    if (info?.failedList?.length) {
      throw new StoreRequestError("first_listing_stock_rejected", info.failedList[0]?.reason || "平台拒绝库存更新。", 409);
    }
  };

  async function updateCost(credentials: SheinOpenApiStoreCredentials, input: { spuName: string; skuInfoList: SupplyCost[] }) {
    const groups = new Map<string, SupplyCost[]>();
    for (const sku of input.skuInfoList) {
      if (!sku.skcName || !sku.skuCode) throw new StoreRequestError("invalid_request", "改价缺少平台 SKC 或 SKU 编码。", 409);
      const group = groups.get(sku.skcName) ?? [];
      group.push(sku);
      groups.set(sku.skcName, group);
    }
    // 每个 SKC 最多 20 个 SKU。同一 SKC 分批时，每批分别确认。
    for (const [skcName, skus] of groups) {
      for (let offset = 0; offset < skus.length; offset += 20) {
        await postBusinessApi<unknown>(credentials, "/open-api/goods/update-cost", {
          spu_name: input.spuName,
          skc_info_list: [{
            skc_name: skcName,
            sku_info_list: skus.slice(offset, offset + 20).map(sku => ({
              sku_code: sku.skuCode, cost: sku.cost, currency: sku.currency,
            })),
          }],
        }, { language: "zh-cn" });
      }
    }
  }

  async function readTickets(credentials: SheinOpenApiStoreCredentials, scanId?: string) {
    const scan = scanId ? scanFor(credentials, scanId) : undefined;
    if (scan?.tickets) return scan.tickets;
    const seen = new Map<string, SheinDiscussRecord>();
    // 同一秒创建的议价单可能跨页重叠。按平台总数翻页，再用错开的页边界补查缺口。
    let total = 0;
    const overlaps: number[] = [];
    async function readPage(pageNum: number, pageSize: number) {
      const info = await postBusinessApi<{ data?: unknown[]; count?: number }>(credentials,
        "/open-api/goods/discuss/query-discuss-list", { pageNum, pageSize }, { language: "CN" });
      if (!Array.isArray(info?.data)) throw new Error("议价单分页数据不可用");
      const page = parseSheinDiscussRows(info.data);
      if (page.length !== info.data.length) throw new Error("议价单缺少身份信息");
      const before = seen.size;
      for (const row of page) {
        const previous = seen.get(row.discussSn);
        if (previous && JSON.stringify(previous) !== JSON.stringify(row)) throw new Error("分页期间议价单已变化");
        seen.set(row.discussSn, row);
      }
      if (pageSize === 200 && page.length && seen.size === before) throw new Error("议价单分页重复");
      if (pageSize === 200 && seen.size < before + page.length) overlaps.push(pageNum);
      return { count: finiteNumber(info.count), length: page.length };
    }
    for (let pageNum = 1; ; pageNum++) {
      const page = await readPage(pageNum, 200);
      total = page.count ?? 0;
      if (page.count === undefined ? page.length < 200 : pageNum * 200 >= total) break;
      if (!page.length) throw new Error("议价单分页提前结束");
    }
    for (const pageNum of overlaps) {
      if (seen.size >= total) break;
      // 将原页边界放在补查页中间，避免相同时间戳在边界两侧抖动。
      const pageSize = 200 - Math.ceil(100 / pageNum);
      await readPage(pageNum, pageSize);
    }
    if (seen.size < total) throw new Error("议价单分页不完整");
    const records = [...seen.values()];
    if (scan) scan.tickets = records;
    return records;
  }

  return {
    env: config.env,
    baseUrl,
    authorizeBaseUrl,
    buildAuthorizeUrl: ({ redirectUrl, state }) => buildSheinAuthorizeUrl({
      authorizeBaseUrl,
      appId: config.appId,
      redirectUrl,
      state,
    }),
    exchangeTempToken: async (tempToken) => {
      const token = tempToken.trim();
      if (!token) {
        throw new StoreRequestError("invalid_request", "tempToken is required.", 400);
      }
      const apiPath = "/open-api/auth/get-by-token";
      const signed = signSheinOpenApiRequest({
        id: config.appId,
        secret: config.appSecret,
        apiPath,
        timestamp: String(now()),
        ...(randomKey ? { randomKey: randomKey() } : {}),
      });
      const info = await requestJson<Record<string, unknown>>(
        "POST",
        apiPath,
        {
          "x-lt-appid": config.appId,
          "x-lt-timestamp": signed.timestamp,
          "x-lt-signature": signed.signature,
        },
        { tempToken: token },
      );
      const openKeyId = clean(info?.openKeyId);
      const encryptedSecretKey = clean(info?.secretKey);
      if (!openKeyId || !encryptedSecretKey) {
        throw new StoreRequestError(
          "shein_openapi_invalid_response",
          "SHEIN get-by-token response is missing openKeyId or secretKey.",
          409,
        );
      }
      let secretKey: string;
      try {
        secretKey = decryptSheinSecretKey(encryptedSecretKey, config.appSecret);
      } catch {
        throw new StoreRequestError(
          "shein_openapi_decrypt_failed",
          "Failed to decrypt SHEIN store secretKey with SHEIN_OPENAPI_APP_SECRET.",
          409,
        );
      }
      const supplierId = clean(info?.supplierId) || undefined;
      return {
        openKeyId,
        secretKey,
        ...(supplierId ? { supplierId } : {}),
        rawInfo: info ?? {},
      };
    },
    getBusinessApi,
    postBusinessApi,
    queryStoreInfo: async (credentials) => {
      const info = await postBusinessApi<Record<string, unknown>>(
        credentials,
        "/open-api/openapi-business-backend/query-store-info",
        {},
      );
      return info ?? {};
    },
    queryPublishQuota: async (credentials, input) => {
      const brandCode = clean(input?.brandCode);
      const info = await postBusinessApi<Record<string, unknown>>(
        credentials,
        "/open-api/goods-publish-quotas/detail",
        brandCode ? { brand_code: brandCode } : {},
      );
      return {
        isControlled: Boolean(info?.isControlled),
        totalQuota: finiteNumber(info?.totalQuota) ?? null,
        availableQuota: finiteNumber(info?.availableQuota) ?? null,
        usedCount: finiteNumber(info?.usedCount) ?? null,
      };
    },
    listWarehouses,
    readCategories: async (credentials) => {
      const { catalog } = await loadCategoryTree(credentials, true);
      return catalog;
    },
    suggestCategories: async (credentials, input) => {
      const productInfo = sanitizeSheinProductInfo(input.productInfo);
      let imageUrl = clean(input.url);
      if (imageUrl && !/^https?:\/\//i.test(imageUrl)) {
        imageUrl = "";
      }
      const imageBase64 = clean(input.imageBase64);
      const imagePath = clean(input.imagePath);
      if (!imageUrl && (imageBase64 || imagePath)) {
        try {
          const uploaded = await uploadPic(credentials, {
            ...(imagePath ? { filePath: imagePath } : {}),
            ...(imageBase64 ? { fileBuffer: Buffer.from(imageBase64, "base64") } : {}),
            ...(clean(input.imageFileName) ? { fileName: clean(input.imageFileName) } : {}),
            imageType: 1,
          });
          imageUrl = uploaded.imageUrl;
        } catch (error) {
          if (!productInfo) throw error;
        }
      }
      if (!imageUrl && !productInfo) {
        throw new StoreRequestError(
          "invalid_request",
          "Provide url, imagePath, or productInfo for SHEIN category suggestion.",
          400,
        );
      }
      const body: Record<string, unknown> = {
        ...(imageUrl ? { url: imageUrl } : {}),
        ...(productInfo ? { productInfo } : {}),
      };
      const info = await postBusinessApi<{ data?: unknown[] }>(
        credentials,
        "/open-api/goods/image-category-suggestion",
        body,
        { language: "zh-cn" },
      );
      return parseSheinCategorySuggestionRows(info?.data);
    },
    readRules: async (credentials, input) => {
      const categoryId = clean(input.categoryId);
      const scope = input.scope ?? "publication";
      const { byId } = await loadCategoryTree(credentials, false);
      const node = byId.get(categoryId);
      if (!node || node.productTypeId === undefined) {
        throw new StoreRequestError(
          "platform_rules_unrecognized",
          `Category ${categoryId} was not found in the SHEIN OpenAPI category tree or has no product_type_id.`,
          409,
        );
      }
      const resolvedLabel = input.categoryLabel?.trim() || node.path.map((segment) => segment.label).join(" > ") || node.label;
      if (scope === "publication" && !isSupportedPublicationCategory(categoryId, resolvedLabel)) {
        throw new StoreRequestError(
          "unsupported_publication_scope",
          "SHEIN US publication currently supports women shoes and women apparel only.",
          409,
        );
      }
      const templateInfo = await postBusinessApi<{ data?: unknown[] }>(
        credentials,
        "/open-api/goods/query-attribute-template",
        { product_type_id_list: [node.productTypeId] },
        { language: "zh-cn" },
      );
      const rules = mapSheinAttributeTemplateToRuleSet(templateInfo?.data, {
        categoryId,
        categoryLabel: resolvedLabel,
        path: node.path,
        scope,
      });
      if (!rules.fields.length) {
        throw new StoreRequestError(
          "platform_rules_unrecognized",
          `SHEIN OpenAPI returned no attribute fields for category ${categoryId} (product_type_id=${node.productTypeId}).`,
          409,
        );
      }
      return rules;
    },
    listOnlineProducts: async (credentials) => {
      const bySpu = new Map<string, OnlineProductSummary>();
      let expectedCount: number | undefined;
      const pageSize = 10;
      for (let pageNum = 1; pageNum <= 1000; pageNum += 1) {
        const info = await postBusinessApi<{
          meta?: { count?: number };
          data?: unknown[];
        }>(credentials, "/open-api/goods/searchProduct", {
          pageNum,
          pageSize,
          skcShelfStatus: 1,
        });
        const count = Number(info?.meta?.count);
        if (Number.isFinite(count) && count >= 0) expectedCount = count;
        const rows = Array.isArray(info?.data) ? info.data : [];
        for (const item of mapSheinSearchProductRows(rows)) {
          bySpu.set(item.spu, item);
        }
        if (expectedCount !== undefined && bySpu.size >= expectedCount) break;
        if (rows.length < pageSize) break;
      }
      const items = [...bySpu.values()];
      return {
        expectedCount: expectedCount ?? items.length,
        scannedAt: new Date(now()).toISOString(),
        items,
      };
    },
    readOnlineProduct: async (credentials, input) => (await readMaintenanceSource(credentials, input)).snapshot,
    submitCn46Backfill: async (credentials, plan) => {
      const { snapshot, spuInfo, warehouses } = await readMaintenanceSource(credentials, plan);
      const mismatches = maintenanceSourceMismatches(snapshot, plan);
      if (mismatches.length) return { state: "failed", reason: mismatches.join("、") };
      const productType = Number(spuInfo.productTypeId);
      if (!Number.isSafeInteger(productType) || productType <= 0 || spuInfo.onWayDocument === true
        || new Set(plan.colors.map((color) => color.skc)).size !== plan.colors.length) {
        return { state: "failed", reason: "无法确认商品类型、审核状态或 SKC。" };
      }
      const [standard, template] = await Promise.all([
        queryPublishFillInStandard(credentials, { spuName: plan.spu }),
        postBusinessApi<{ data: unknown[] }>(credentials, "/open-api/goods/query-attribute-template",
          { product_type_id_list: [productType] }, { language: "zh-cn" }),
      ]);
      const groups = cn46SkuGroups(plan, spuInfo, warehouses, standard.currency, asRecord(template?.data?.[0]).attribute_infos);
      if (!groups) return { state: "failed", reason: "无法唯一确认 CN46 尺码、供货币种或库存仓，未提交。" };
      const outcome = await partialEdit(credentials, plan.spu, groups);
      if (outcome === "submitted") return { state: "reviewing", reason: "SHEIN 已接收 CN46 新增申请，等待审核。" };
      if (outcome === "unknown") return { state: "result_unknown", reason: "未确认 CN46 编辑回执，请只读复核。" };
      return { state: "failed", reason: "未确认原 SKC 已通过审核，未提交。" };
    },
    readOrders: async (credentials, query) => {
      const slices = splitSheinOrderWindows(query.from, query.to);
      if (!slices.length) return { items: [] };

      let { sliceIndex, page } = parseCursor(query.cursor);
      let fastForwarded = 0;

      while (sliceIndex < slices.length) {
        const slice = slices[sliceIndex]!;
        const listInfo = await postBusinessApi<{
          count?: number;
          orderList?: Array<{
            orderNo?: string;
            orderStatus?: string | number;
            orderCreateTime?: string;
            orderUpdateTime?: string;
          }>;
        }>(credentials, "/open-api/order/order-list", {
          queryType: 1,
          startTime: slice.startTime,
          endTime: slice.endTime,
          page,
          pageSize: SHEIN_ORDER_PAGE_SIZE,
        });

        const orderList = Array.isArray(listInfo?.orderList) ? listInfo.orderList : [];
        const total = Number(listInfo?.count);
        const hasMoreInSlice = Number.isFinite(total)
          ? page * SHEIN_ORDER_PAGE_SIZE < total
          : orderList.length === SHEIN_ORDER_PAGE_SIZE;

        const nextCursor = hasMoreInSlice
          ? encodeCursor(sliceIndex, page + 1)
          : sliceIndex + 1 < slices.length
            ? encodeCursor(sliceIndex + 1, 1)
            : undefined;

        const orderNos = orderList
          .map((item) => clean(item?.orderNo))
          .filter(Boolean);

        if (!orderNos.length) {
          if (!hasMoreInSlice && sliceIndex + 1 < slices.length && fastForwarded < SHEIN_EMPTY_SLICE_FAST_FORWARD_LIMIT) {
            sliceIndex += 1;
            page = 1;
            fastForwarded += 1;
            continue;
          }
          return {
            items: [],
            ...(nextCursor ? { nextCursor } : {}),
          };
        }

        const details = await postBusinessApi<unknown>(
          credentials,
          "/open-api/order/order-detail",
          { orderNoList: orderNos },
        );
        const detailList = Array.isArray(details) ? details : [];
        const items = detailList.flatMap((detail) => mapOrderDetailToLines(detail, query.from, query.to));
        return {
          items,
          ...(nextCursor ? { nextCursor } : {}),
        };
      }

      return { items: [] };
    },
    readReturns: async (credentials, query) => {
      const slices = splitSheinOrderWindows(query.from, query.to);
      if (!slices.length) return { items: [] };

      let { sliceIndex, page } = parseCursor(query.cursor);
      let fastForwarded = 0;

      while (sliceIndex < slices.length) {
        const slice = slices[sliceIndex]!;
        const listInfo = await postBusinessApi<{
          count?: number;
          list?: Array<{
            aftersalesOrderNo?: string;
            aftersalesOrderSubStatus?: string | number;
            requestTime?: string;
            updateTime?: string;
          }>;
        }>(credentials, "/open-api/after-sales-order/list", {
          queryType: 1,
          startTime: slice.startTime,
          endTime: slice.endTime,
          page,
          pageSize: SHEIN_ORDER_PAGE_SIZE,
        });

        const listEntries = Array.isArray(listInfo?.list) ? listInfo.list : [];
        const total = Number(listInfo?.count);
        const hasMoreInSlice = Number.isFinite(total)
          ? page * SHEIN_ORDER_PAGE_SIZE < total
          : listEntries.length === SHEIN_ORDER_PAGE_SIZE;

        const nextCursor = hasMoreInSlice
          ? encodeCursor(sliceIndex, page + 1)
          : sliceIndex + 1 < slices.length
            ? encodeCursor(sliceIndex + 1, 1)
            : undefined;

        const updateTimeByNo = new Map<string, string>();
        const aftersalesOrderNos: string[] = [];
        for (const entry of listEntries) {
          const no = clean(entry?.aftersalesOrderNo);
          if (!no) continue;
          aftersalesOrderNos.push(no);
          const updated = clean(entry?.updateTime);
          if (updated) updateTimeByNo.set(no, updated);
        }

        if (!aftersalesOrderNos.length) {
          if (!hasMoreInSlice && sliceIndex + 1 < slices.length && fastForwarded < SHEIN_EMPTY_SLICE_FAST_FORWARD_LIMIT) {
            sliceIndex += 1;
            page = 1;
            fastForwarded += 1;
            continue;
          }
          return {
            items: [],
            ...(nextCursor ? { nextCursor } : {}),
          };
        }

        const detailList: unknown[] = [];
        for (let offset = 0; offset < aftersalesOrderNos.length; offset += SHEIN_AFTERSALES_DETAIL_BATCH_SIZE) {
          const chunk = aftersalesOrderNos.slice(offset, offset + SHEIN_AFTERSALES_DETAIL_BATCH_SIZE);
          const details = await postBusinessApi<unknown>(
            credentials,
            "/open-api/after-sales-order/details",
            { aftersalesOrderNos: chunk },
          );
          if (Array.isArray(details)) detailList.push(...details);
        }
        const items = detailList.flatMap((detail) => {
          const no = clean(asRecord(detail).aftersalesOrderNo);
          const mapped = mapAfterSalesDetailToReturnCase(detail, {
            fromIso: query.from,
            toIso: query.to,
            ...(updateTimeByNo.has(no) ? { listUpdateTime: updateTimeByNo.get(no)! } : {}),
          });
          return mapped ? [mapped] : [];
        });
        return {
          items,
          ...(nextCursor ? { nextCursor } : {}),
        };
      }

      return { items: [] };
    },
    queryDocumentState: async (credentials, spuList) => {
      const normalized = spuList.map((entry) => typeof entry === "string"
        ? { spuName: clean(entry) }
        : { spuName: clean(entry.spuName), ...(entry.version ? { version: clean(entry.version) } : {}) })
        .filter((entry) => Boolean(entry.spuName));
      if (!normalized.length) return [];
      const results: SheinDocumentStateItem[] = [];
      for (let offset = 0; offset < normalized.length; offset += 10) {
        const chunk = normalized.slice(offset, offset + 10);
        const info = await postBusinessApi<{ data?: unknown[] }>(
          credentials,
          "/open-api/goods/query-document-state",
          { spuList: chunk },
          { language: "zh-cn" },
        );
        results.push(...parseSheinDocumentStateRows(info?.data));
      }
      return results;
    },
    syncPublicationStatus: async (credentials, input) => {
      let spu = clean(input.platformProductId);
      if (!spu) {
        spu = await findSpuByProductHints(credentials, postBusinessApi, {
          storeSkus: input.storeSkus,
          title: input.title,
        });
      }
      if (!spu) {
        return { state: "not_found" };
      }
      const docStates = await postBusinessApi<{ data?: unknown[] }>(
        credentials,
        "/open-api/goods/query-document-state",
        { spuList: [{ spuName: spu }] },
        { language: "zh-cn" },
      ).then((info) => parseSheinDocumentStateRows(info?.data)).catch(() => [] as SheinDocumentStateItem[]);
      const matched = docStates.find((item) => item.spuName === spu);
      if (matched && matched.skcList.length > 0) {
        return mapSheinDocumentStateToObservation(matched);
      }
      try {
        const spuInfo = await postBusinessApi<Record<string, unknown>>(
          credentials,
          "/open-api/goods/spu-info",
          { spuName: spu, languageList: ["zh-cn", "en"] },
          { language: "zh-cn" },
        );
        const skcList = Array.isArray(spuInfo?.skcInfoList) ? spuInfo.skcInfoList.map(asRecord) : [];
        const anyOnline = skcList.some((skc) => {
          const shelfList = Array.isArray(skc.shelfStatusInfoList) ? skc.shelfStatusInfoList.map(asRecord) : [];
          return shelfList.some((entry) => Number(entry.shelfStatus) === 1);
        });
        return {
          state: anyOnline ? "published" : "platform_processing",
          platformProductId: spu,
        };
      } catch {
        return {
          state: "not_found",
          ...(input.platformProductId ? { platformProductId: spu } : {}),
        };
      }
    },
    queryDiscussList: async (credentials, input = {}) => {
      const body: Record<string, unknown> = {
        pageNum: input.pageNum ?? 1,
        pageSize: Math.min(200, Math.max(1, input.pageSize ?? 200)),
        ...(input.discussStatus !== undefined ? { discussStatus: input.discussStatus } : {}),
        ...(input.startTime ? { startTime: input.startTime } : {}),
        ...(input.endTime ? { endTime: input.endTime } : {}),
      };
      const info = await postBusinessApi<{ count?: number; data?: unknown[] }>(
        credentials,
        "/open-api/goods/discuss/query-discuss-list",
        body,
        { language: "CN" },
      );
      const items = parseSheinDiscussRows(info?.data);
      const count = finiteNumber(info?.count) ?? items.length;
      return { count, items };
    },
    processDiscuss: async (credentials, confirmInfos) => {
      if (!confirmInfos.length) return { successCount: 0, failCount: 0 };
      const info = await postBusinessApi<{ successCount?: number; failCount?: number }>(
        credentials,
        "/open-api/goods/discuss/process-discuss",
        { confirmInfos },
        { language: "CN" },
      );
      return {
        successCount: finiteNumber(info?.successCount) ?? 0,
        failCount: finiteNumber(info?.failCount) ?? 0,
      };
    },
    updateCost,
    changeInventoryV2,
    modifySkcShelf: async (credentials, items) => {
      let successCount = 0;
      let failureCount = 0;
      let totalCount = 0;
      const failureResults: Array<{ code?: string; identity?: string; msg?: string }> = [];
      for (let offset = 0; offset < items.length; offset += 100) {
        const chunk = items.slice(offset, offset + 100);
        const info = await postBusinessApi<Record<string, unknown>>(
          credentials,
          "/open-api/goods/modify-skc-shelf",
          {
            skc_site_info_list: chunk.map((item) => ({
              skc_name: item.skcName,
              shelf_state: item.shelfState,
              site_list: item.siteList?.length ? item.siteList : ["shein-us"],
            })),
          },
          { language: "zh-cn" },
        );
        successCount += finiteNumber(info?.success_count) ?? 0;
        failureCount += finiteNumber(info?.failure_count) ?? 0;
        totalCount += finiteNumber(info?.total_count) ?? chunk.length;
        if (Array.isArray(info?.failure_results)) {
          for (const raw of info.failure_results) {
            const row = asRecord(raw);
            failureResults.push({
              ...(clean(row.code) ? { code: clean(row.code) } : {}),
              ...(clean(row.identity) ? { identity: clean(row.identity) } : {}),
              ...(clean(row.msg) ? { msg: clean(row.msg) } : {}),
            });
          }
        }
      }
      return { successCount, failureCount, totalCount, failureResults };
    },
    observeFirstListing: async (credentials, target) => {
      const spu = clean(target.spu) || await findSpuByProductCode(credentials, postBusinessApi, target.productCode);
      if (!spu) return null;
      const resolvedTarget: FirstListingTarget = { ...target, spu };
      const tickets = target.requiresQuote ? await readTickets(credentials, target.scanId) : undefined;
      const records = tickets?.filter((record) => record.spuName === spu);
      if (records?.length || (target.requiresQuote && target.spu)) {
        if (records?.some((record) => !record.skcName || record.supplierCode !== target.productCode)) return null;
        return {
          spu, ...observeDiscussQuote(resolvedTarget, spu, records ?? []),
          pendingListing: false, canRecolor: false, recolorVerified: false, pricesVerified: false,
          inventoryVerified: false, automaticShelf: true, canList: false, listed: false,
        };
      }
      const verifyStock = target.requiresQuote === undefined || target.verifyStock;
      const [spuInfo, warehouses, discussResult] = await Promise.all([
        postBusinessApi<Record<string, unknown>>(
          credentials,
          "/open-api/goods/spu-info",
          { spuName: spu, languageList: ["zh-cn", "en"] },
          { language: "zh-cn" },
        ).catch(error => {
          if (error instanceof StoreRequestError && error.details.sheinCode === "0003") return null;
          throw error;
        }),
        verifyStock ? listWarehouses(credentials) : [],
        tickets ?? (!target.quoteTicketId || target.requiresQuote === false ? [] : readTickets(credentials)),
      ]);
      if (!spuInfo) return null;
      const skuCodes = verifyStock ? collectSpuSkuCodes(spuInfo) : [];
      const { stockBySku, empty } = await readFirstListingStock(credentials, skuCodes);
      const view = buildFirstListingObservationFromOpenApi({
        target: resolvedTarget,
        spuInfo,
        warehouses,
        stockBySku,
        discussRecords: discussResult,
      });
      if (view && target.verifyStock && !view.conflict) {
        const matched = warehouses.filter(wh => wh.warehouseName === target.warehouse);
        if (matched.length !== 1) return { ...view, conflict: "无法唯一确认零界限-美东JFK 仓库。" };
        if (empty && (target.stockMode === "confirm" || canInitializeStock(target, inspectFirstListingSpu(target, spuInfo)))) return view;
        if (empty) return { ...view, conflict: `${target.warehouse} 整款未返回库存记录（${skuCodes.length} 个 SKU），无法确认实际库存。` };
        const counts = skuCodes.map(code => (stockBySku.get(code) ?? [])
          .filter(entry => entry.warehouseCode === matched[0]!.warehouseCode).length);
        const missing = counts.filter(count => count === 0).length;
        const duplicate = counts.filter(count => count > 1).length;
        if (missing || duplicate) return { ...view, conflict: `${target.warehouse} SKU 库存记录缺失 ${missing} 个，重复 ${duplicate} 个，请核实后重新复核。` };
      }
      if (view && target.verifyRecolor) {
        const docs = await postBusinessApi<{ data?: unknown[] }>(credentials,
          "/open-api/goods/query-document-state", { spuList: [{ spuName: spu }] }, { language: "zh-cn" });
        const matches = parseSheinDocumentStateRows(docs?.data).filter(doc => doc.spuName === spu);
        const doc = matches.length === 1 ? matches[0] : undefined;
        const status = doc && mapSheinDocumentStateToObservation(doc);
        if (status?.state === "rejected") return { ...view, conflict: status.reason || "复色审核驳回。" };
        if (!doc || status?.state !== "published") return { ...view, recolorVerified: false };
        const skcs = Array.isArray(spuInfo.skcInfoList) ? spuInfo.skcInfoList.map(asRecord) : [];
        if (skcs.length !== doc.skcList.length || skcs.some(skc => !doc.skcList.some(item => item.skcName === skc.skcName))) {
          return { ...view, conflict: "复色审核的 SKC 与实际商品不一致。" };
        }
        return view;
      }
      if (!view || target.requiresQuote || view.recolorVerified || view.recolorBlockedReason) return view;
      const reason = await recolorPermission(credentials, spu);
      return reason ? { ...view, recolorBlockedReason: reason } : { ...view, canRecolor: true };
    },
    applyFirstListing: async (credentials, target, action, quoteCents) => {
      if (action === "hold_listing") {
        return "not_applied";
      }
      const spu = clean(target.spu);
      if (!spu) return "not_applied";

      if (action === "accept_quote" || action === "reject_quote") {
        if (!target.quoteTicketId || quoteCents === undefined || !Number.isSafeInteger(quoteCents)) {
          return "not_applied";
        }
        const records = (await readTickets(credentials)).filter(row => row.spuName === spu);
        if (records.some(row => row.supplierCode !== target.productCode || !row.skcName)) return "not_applied";
        const tickets = mapSheinDiscussToNegotiationTickets(records, spu);
        if (tickets.some(ticket => ticket.status === (action === "accept_quote" ? "rejected" : "accepted"))) return "not_applied";
        const targetTicket = tickets.find((ticket) => ticket.id === target.quoteTicketId);
        const uniform = uniformFirstListingQuote(target, tickets);
        if (!targetTicket || targetTicket.status !== "actionable" || uniform !== quoteCents) {
          return "not_applied";
        }
        const result = await postBusinessApi<{ successCount?: number; failCount?: number }>(
          credentials,
          "/open-api/goods/discuss/process-discuss",
          {
            confirmInfos: [{
              discussSn: target.quoteTicketId,
              discussAuditType: action === "accept_quote" ? "1" : "2",
            }],
          },
          { language: "CN" },
        );
        const successCount = finiteNumber(result?.successCount) ?? 0;
        const failCount = finiteNumber(result?.failCount) ?? 0;
        return successCount >= 1 && failCount === 0 ? "submitted" : "unknown";
      }

      const [spuInfo, warehouses] = await Promise.all([
        postBusinessApi<Record<string, unknown>>(
          credentials,
          "/open-api/goods/spu-info",
          { spuName: spu, languageList: ["zh-cn", "en"] },
          { language: "zh-cn" },
        ),
        action === "stock" || action === "list"
          ? listWarehouses(credentials).catch(() => [] as SheinOpenApiWarehouse[])
          : Promise.resolve([] as SheinOpenApiWarehouse[]),
      ]);
      const inspected = inspectFirstListingSpu(target, spuInfo);
      if (!inspected || !inspected.safeToWrite) return "not_applied";

      if (action === "recolor") {
        const groups = recolorImageGroups(target, spuInfo, inspected);
        if (!groups || await recolorPermission(credentials, spu)) return "not_applied";
        return partialEdit(credentials, spu, groups);
      }

      if (action === "price") {
        if (!inspected.recolorVerified || !inspected.allSkusMatched) return "not_applied";
        const changes: SupplyCost[] = [];
        for (const match of inspected.skuMatches) {
          if (match.currentUsdCents === undefined || !match.skuCode || !match.skcName) return "not_applied";
          // 涨价需要凭证，沿用浏览器端规则拒绝自动提价
          if (match.desired.priceCents > match.currentUsdCents) return "not_applied";
          if (match.desired.priceCents < match.currentUsdCents) {
            changes.push({
              skcName: match.skcName, skuCode: match.skuCode,
              cost: Number((match.desired.priceCents / 100).toFixed(2)),
              currency: "USD",
            });
          }
        }
        if (!changes.length) return "not_applied";
        try {
          await updateCost(credentials, { spuName: spu, skuInfoList: changes });
        } catch (error) {
          if (error instanceof StoreRequestError && error.code === "shein_openapi_rejected") {
            throw new StoreRequestError("first_listing_price_rejected", `SHEIN 拒绝改价，${error.message}`, 409, error.details);
          }
          throw error;
        }
        return "submitted";
      }

      const skuCodes = collectSpuSkuCodes(spuInfo);
      const { stockBySku, empty } = await readFirstListingStock(credentials, skuCodes);
      if (action === "stock") {
        if (target.stockMode === "confirm" || (empty && !canInitializeStock(target, inspected))) return "not_applied";
        if (!inspected.pricesVerified || !inspected.allSkusMatched || inspected.skcs.some((skc) => skc.listed)) return "not_applied";
        const matchingWarehouses = warehouses.filter((wh) => wh.warehouseName === target.warehouse);
        if (matchingWarehouses.length !== 1) return "not_applied";
        const warehouseCode = matchingWarehouses[0]!.warehouseCode;
        const pendingChanges: Array<{ skuCode: string; desiredInventory: number }> = [];
        for (const match of inspected.skuMatches) {
          if (!match.skuCode) return "not_applied";
          const entries = (stockBySku.get(match.skuCode) ?? [])
            .filter((entry) => entry.warehouseCode === warehouseCode);
          if (!empty && entries.length !== 1) return "not_applied";
          if (empty || entries[0]!.inventory !== match.desired.inventory) {
            pendingChanges.push({
              skuCode: match.skuCode,
              desiredInventory: match.desired.inventory,
            });
          }
        }
        if (!pendingChanges.length) return "not_applied";
        let wroteCount = 0;
        try {
          for (const change of pendingChanges) {
            const keySuffix = `${now().toString(36)}-${wroteCount}`;
            const rawKey = `fl-${change.skuCode}-${change.desiredInventory}-${keySuffix}`;
            await changeInventoryV2(credentials, {
              idempotencyKey: rawKey, skuCode: change.skuCode, invType: "VI", warehouseCode,
              changeType: "OVERWRITE", changeQuantity: change.desiredInventory,
            });
            wroteCount += 1;
          }
          return "submitted";
        } catch (error) {
          if (wroteCount > 0) return "unknown";
          if (error instanceof StoreRequestError && ["shein_openapi_rejected", "shein_openapi_http_error"].includes(error.code)
            && error.message.includes("未通过验签策略")) {
            throw new StoreRequestError("first_listing_stock_rejected", `SHEIN 库存请求验签失败，未写入库存。${error.message}`, 409, error.details);
          }
          throw error;
        }
      }

      if (action === "list") {
        const observation = buildFirstListingObservationFromOpenApi({
          target,
          spuInfo,
          warehouses,
          stockBySku,
          discussRecords: [],
        });
        if (!observation || observation.listed || !observation.inventoryVerified) return "not_applied";
        const colors = new Set(target.skus.filter((sku) => sku.inventory > 0).map((sku) => normalizeColorName(sku.color)));
        const pending: string[] = [];
        for (const color of colors) {
          const matches = inspected.skcs.filter((skc) => normalizeColorName(skc.color) === color);
          if (!color || matches.length !== 1 || !matches[0]?.skcName) return "not_applied";
          if (!matches[0].listed) pending.push(matches[0].skcName);
        }
        if (!pending.length || new Set(pending).size !== pending.length) return "not_applied";
        const result = await postBusinessApi<Record<string, unknown>>(
          credentials,
          "/open-api/goods/modify-skc-shelf",
          {
            skc_site_info_list: pending.map((skcName) => ({
              skc_name: skcName,
              shelf_state: 1,
              site_list: ["shein-us"],
            })),
          },
          { language: "zh-cn" },
        );
        const successCount = finiteNumber(result?.success_count) ?? 0;
        const failureCount = finiteNumber(result?.failure_count) ?? 0;
        return failureCount === 0 && successCount > 0 ? "submitted" : "unknown";
      }

      return "not_applied";
    },
    uploadPic,
    transformPic,
    queryPublishFillInStandard,
    publishOrEdit,
    hasStagedPublication: (attemptId) => stagedPublications.has(attemptId),
    runPublicationStep: async (credentials, input) => {
      const targetId = `openapi:${credentials.openKeyId}`;
      const externalStoreId = "openapi";
      const identity: BrowserExecutionIdentity = {
        storeId: input.storeId,
        attemptId: input.attemptId,
        step: input.step,
        externalStoreId,
        platformStoreId: input.platformStoreId,
        targetId,
        revisionId: input.revisionId,
        productCode: input.productCode,
      };
      const binding = {
        externalStoreId,
        platformStoreId: input.platformStoreId,
        targetId,
        revisionId: input.revisionId,
        productCode: input.productCode,
      };

      if (input.step === "status_sync") {
        const content = asRecord(input.content);
        const title = clean(asRecord(content.title).value);
        const storeSkus = Array.isArray(content.skus)
          ? content.skus.map(asRecord).flatMap((sku) => sku.enabled === true && clean(sku.storeSku) ? [clean(sku.storeSku)] : [])
          : [];
        let spu = clean(input.platformProductId);
        if (!spu) {
          spu = await findSpuByProductHints(credentials, postBusinessApi, { storeSkus, title }, {
            budgetMs: Math.min(45_000, Math.max(timeoutMs * 2, 20_000)),
            now,
          });
        }
        if (!spu) {
          return { state: "not_found", verified: true, identity };
        }
        const batch = input.reviewBatch;
        const scan = batch && batch.spus.includes(spu) ? scanFor(credentials, batch.id) : undefined;
        const docStates = scan?.docs ?? [];
        if (!scan?.docs) {
          const names = scan && batch ? [...new Set(batch.spus)] : [spu];
          for (let offset = 0; offset < names.length; offset += 10) {
            const info = await postBusinessApi<{ data?: unknown[] }>(credentials,
              "/open-api/goods/query-document-state", { spuList: names.slice(offset, offset + 10).map(spuName => ({ spuName })) },
              { language: "zh-cn" });
            docStates.push(...parseSheinDocumentStateRows(info?.data));
          }
          if (scan) scan.docs = docStates;
        }
        const matched = docStates.find((item) => item.spuName === spu);
        let observation: PlatformPublicationObservation;
        if (matched && matched.skcList.length > 0) {
          observation = mapSheinDocumentStateToObservation(matched);
        } else {
          try {
            const spuInfo = await postBusinessApi<Record<string, unknown>>(
              credentials,
              "/open-api/goods/spu-info",
              { spuName: spu, languageList: ["zh-cn", "en"] },
              { language: "zh-cn" },
            );
            const skcList = Array.isArray(spuInfo?.skcInfoList) ? spuInfo.skcInfoList.map(asRecord) : [];
            const anyOnline = skcList.some((skc) => {
              const shelfList = Array.isArray(skc.shelfStatusInfoList) ? skc.shelfStatusInfoList.map(asRecord) : [];
              return shelfList.some((entry) => Number(entry.shelfStatus) === 1);
            });
            observation = {
              state: anyOnline ? "published" : "platform_processing",
              platformProductId: spu,
            };
          } catch {
            observation = {
              state: "not_found",
              ...(input.platformProductId ? { platformProductId: spu } : {}),
            };
          }
        }
        if (observation.state === "result_unknown") {
          return {
            state: "result_unknown",
            verified: false,
            reason: observation.reason ?? "The status result is unknown.",
            identity,
          };
        }
        return {
          state: observation.state,
          verified: true,
          ...(observation.platformProductId ? { platformProductId: observation.platformProductId } : {}),
          ...(observation.reason ? { reason: observation.reason } : {}),
          identity,
        };
      }

      let staged = stagedPublications.get(input.attemptId);
      if (!staged && input.step === "automatic_submission" && !input.mediaReceipts) {
        return { state: "identity_mismatch", verified: false, reason: "SHEIN API 发布准备已失效，请重新创建任务。", identity };
      }
      if (!staged) {
        staged = {
          openKeyId: credentials.openKeyId,
          attemptId: input.attemptId,
          categoryId: input.categoryId,
          content: input.content,
          revisionId: input.revisionId,
          productCode: input.productCode,
          uploadedUrls: new Map(),
          firstListingPads: [],
          firstListingGalleries: [],
        };
        stagedPublications.set(input.attemptId, staged);
      } else {
        if (staged.openKeyId !== credentials.openKeyId || staged.revisionId !== input.revisionId
          || staged.productCode !== input.productCode || staged.categoryId !== input.categoryId) {
          return { state: "identity_mismatch", reason: "SHEIN 店铺授权或草稿修订已变更。", verified: false, identity };
        }
        staged.content = input.content;
      }

      if (input.mediaReceipts) {
        staged.uploadedUrls.clear();
        for (const task of collectPublicationMediaTasks(input.content)) {
          const key = mediaUploadKey(task);
          const url = input.mediaReceipts[receiptId(key)];
          if (url) staged.uploadedUrls.set(key, url);
        }
      }

      if (input.step === "editor_binding") {
        return { state: "verified", verified: true, binding, identity };
      }
      if (input.step === "basic_information") {
        const mismatches = validatePublicationBasicInfo(input.content, input.productCode);
        return mismatches.length
          ? { state: "mismatch", verified: false, mismatches, identity }
          : { state: "verified", verified: true, binding, identity };
      }
      if (input.step === "attributes") {
        const { byId } = await loadCategoryTree(credentials, false);
        const node = byId.get(input.categoryId);
        if (!node || node.productTypeId === undefined) {
          return {
            state: "mismatch",
            verified: false,
            mismatches: [`category:${input.categoryId}`],
            identity,
          };
        }
        return { state: "verified", verified: true, binding, identity };
      }
      if (input.step === "variants") {
        const mismatches = validatePublicationVariants(input.content);
        return mismatches.length
          ? { state: "mismatch", verified: false, mismatches, identity }
          : { state: "verified", verified: true, binding, identity };
      }
      if (input.step === "sales_package_data") {
        const mismatches = validatePublicationSkus(input.content);
        return mismatches.length
          ? { state: "mismatch", verified: false, mismatches, identity }
          : { state: "verified", verified: true, binding, identity };
      }
      if (input.step === "media_upload") {
        const tasks = collectPublicationMediaTasks(input.content);
        const typeNames: Record<number, string> = { 1: "主图", 2: "细节图", 5: "方块图", 6: "色块图" };
        const taskLabel = (task: (typeof tasks)[number] | undefined) =>
          task ? `${task.colorValueId} · ${typeNames[task.imageType] ?? "图片"} 第 ${tasks.indexOf(task) + 1}/${tasks.length} 张` : "";
        const pending = tasks.find((task) => !staged.uploadedUrls.has(mediaUploadKey(task)));
        const label = taskLabel(pending);
        const urls = staged.uploadedUrls;
        const progress = (useLatestCompleted = false) => {
          const completedTasks = tasks.filter((task) => urls.has(mediaUploadKey(task)));
          const activeTask = useLatestCompleted
            ? (completedTasks[completedTasks.length - 1] ?? pending)
            : (pending ?? completedTasks[completedTasks.length - 1]);
          return {
            total: tasks.length,
            completed: completedTasks.length,
            current: taskLabel(activeTask),
            ...(activeTask?.sourceResourceId ? { resourceId: activeTask.sourceResourceId } : {}),
            receipts: Object.fromEntries([...urls].map(([key, url]) => [receiptId(key), url])),
          };
        };
        let uploaded;
        try {
          const envBatch = Number(process.env.SHEIN_OPENAPI_MEDIA_BATCH_SIZE);
          const requestedBatch = input.mediaBatchSize ?? (Number.isFinite(envBatch) && envBatch >= 1 ? envBatch : config.mediaBatchSize);
          const batchSize = typeof requestedBatch === "number" && Number.isFinite(requestedBatch) && requestedBatch >= 1
            ? Math.min(8, Math.trunc(requestedBatch))
            : 1;
          uploaded = await uploadPublicationMedia(
            credentials,
            staged,
            input.mediaReceipts !== undefined ? batchSize : 0,
            input.imageHashByKey,
            input.inlineMedia,
            Boolean(input.hadCacheProgress),
          );
        } catch (error) {
          const detail = error instanceof StoreRequestError ? error.message : "本地图片不可读或上传中断，请检查文件。";
          return { state: "mismatch", verified: false, mismatches: [`${label} · ${detail}`], mediaUpload: progress(), identity };
        }
        const currentProgress = progress(true);
        if (currentProgress.completed < tasks.length) {
          return { state: "progressed", verified: false, reason: `已上传 ${currentProgress.completed}/${tasks.length} 张`, mediaUpload: currentProgress, identity };
        }
        if (uploaded.mismatches.length) {
          return { state: "mismatch", verified: false, mismatches: uploaded.mismatches, identity };
        }
        return {
          state: "verified",
          verified: true,
          binding,
          identity,
          mediaUpload: currentProgress,
          ...(uploaded.firstListingPads.length ? { firstListingPads: uploaded.firstListingPads } : {}),
          ...(uploaded.firstListingGalleries.length ? { firstListingGalleries: uploaded.firstListingGalleries } : {}),
        };
      }
      if (input.step === "sku_verification" || input.step === "manual_review") {
        const { byId } = await loadCategoryTree(credentials, false);
        const node = byId.get(input.categoryId);
        if (!node || node.productTypeId === undefined) {
          return {
            state: "mismatch",
            verified: false,
            mismatches: [`category:${input.categoryId}`],
            identity,
          };
        }
        const built = buildSheinPublishPayload({
          categoryId: input.categoryId,
          productTypeId: node.productTypeId,
          content: input.content,
          uploadedUrls: staged.uploadedUrls,
          productCodeFallback: input.productCode,
        });
        return built.mismatches.length
          ? { state: "mismatch", verified: false, mismatches: built.mismatches, identity }
          : { state: "verified", verified: true, binding, identity };
      }
      if (input.step === "automatic_submission") {
        const observation = await executeStagedSubmission(credentials, staged);
        if (observation.state === "result_unknown" || observation.state === "not_found") {
          return {
            state: "result_unknown",
            verified: false,
            reason: observation.reason ?? "The submission result is unknown.",
            identity,
          };
        }
        return {
          state: observation.state,
          verified: true,
          ...(observation.platformProductId ? { platformProductId: observation.platformProductId } : {}),
          ...(observation.reason ? { reason: observation.reason } : {}),
          identity,
        };
      }
      return {
        state: "result_unknown",
        verified: false,
        reason: `Unsupported OpenAPI publication step: ${input.step}`,
        identity,
      };
    },
    stagePublicationForm: async (credentials, input) => {
      const staged: StagedOpenApiPublication = {
        openKeyId: credentials.openKeyId,
        attemptId: input.attemptId,
        categoryId: input.categoryId,
        content: input.content,
        revisionId: input.revisionId ?? "",
        productCode: input.productCode ?? "",
        uploadedUrls: new Map(),
        firstListingPads: [],
        firstListingGalleries: [],
      };
      const mismatches = [
        ...validatePublicationBasicInfo(input.content, input.productCode),
        ...validatePublicationVariants(input.content),
        ...validatePublicationSkus(input.content),
      ];
      const { byId } = await loadCategoryTree(credentials, false);
      const node = byId.get(input.categoryId);
      if (!node || node.productTypeId === undefined) {
        mismatches.push(`category:${input.categoryId}`);
      }
      if (mismatches.length) {
        return { state: "mismatch", verified: false, mismatches: [...new Set(mismatches)] };
      }
      const uploaded = await uploadPublicationMedia(credentials, staged);
      if (uploaded.mismatches.length) {
        return { state: "mismatch", verified: false, mismatches: uploaded.mismatches };
      }
      const built = buildSheinPublishPayload({
        categoryId: input.categoryId,
        productTypeId: node!.productTypeId!,
        content: input.content,
        uploadedUrls: staged.uploadedUrls,
        ...(input.productCode ? { productCodeFallback: input.productCode } : {}),
      });
      if (built.mismatches.length) {
        return { state: "mismatch", verified: false, mismatches: built.mismatches };
      }
      stagedPublications.set(input.attemptId, staged);
      return {
        state: "verified",
        verified: true,
        ...(uploaded.firstListingPads.length ? { firstListingPads: uploaded.firstListingPads } : {}),
        ...(uploaded.firstListingGalleries.length ? { firstListingGalleries: uploaded.firstListingGalleries } : {}),
      };
    },
    submitStagedPublication: async (credentials, input) => {
      const staged = stagedPublications.get(input.attemptId);
      if (!staged || staged.openKeyId !== credentials.openKeyId) {
        return {
          state: "result_unknown",
          reason: "The SHEIN OpenAPI publication form has not been staged for this attempt.",
        };
      }
      return await executeStagedSubmission(credentials, staged);
    },
  };
}

export function mapOrderDetailToLines(
  rawDetail: unknown,
  fromIso?: string,
  toIso?: string,
): StoreOrderLine[] {
  const order = asRecord(rawDetail);
  const orderNumber = clean(order.orderNo);
  if (!orderNumber) return [];

  const orderStatusCode = clean(order.orderStatus);
  const orderStatusLabel = ORDER_STATUS_LABELS[orderStatusCode] ?? orderStatusCode;
  const orderCreatedAt = parseSheinUtc8ToIso(order.orderTime || order.orderAllocateTime);
  const updatedAt = parseSheinUtc8ToIso(
    order.orderMsgUpdateTime || order.orderAllocateTime || order.orderTime,
  ) || orderCreatedAt;
  const requiredAt = parseSheinUtc8ToIso(order.requestHandoverTime || order.needDeliveryTime);

  if (fromIso && toIso && orderCreatedAt) {
    const createdMs = Date.parse(orderCreatedAt);
    if (Number.isFinite(createdMs) && (createdMs < Date.parse(fromIso) || createdMs > Date.parse(toIso))) {
      return [];
    }
  }

  const receiveMsg = asRecord(order.receiveMsg);
  const state = clean(receiveMsg.province);
  const city = clean(receiveMsg.city);
  const orderCurrency = clean(order.orderCurrency || order.saleCurrency);

  const packages = Array.isArray(order.packageWaybillList)
    ? order.packageWaybillList.map(asRecord)
    : [];
  const packageByGoodsId = new Map<string, Record<string, unknown>>();
  for (const pkg of packages) {
    const inventories = Array.isArray(pkg.productInventoryList) ? pkg.productInventoryList : [];
    for (const inv of inventories) {
      const productId = clean(asRecord(inv).productId);
      if (productId && !packageByGoodsId.has(productId)) {
        packageByGoodsId.set(productId, pkg);
      }
    }
  }
  const fallbackPackage = packages.length === 1 ? packages[0] : undefined;

  const goodsList = Array.isArray(order.orderGoodsInfoList)
    ? order.orderGoodsInfoList.map(asRecord)
    : [];

  return goodsList.map((goods) => {
    const goodsId = clean(goods.goodsId);
    const sheinSku = clean(goods.skuCode);
    const spec = extractSpec(goods.skuAttribute);
    const matchedPackage = packageByGoodsId.get(goodsId) ?? fallbackPackage;
    const goodsStatusCode = clean(goods.newGoodsStatus);
    const orderStatus = ORDER_STATUS_LABELS[goodsStatusCode] ?? (goodsStatusCode || orderStatusLabel);

    return {
      lineId: [orderNumber, goodsId, sheinSku, spec].join("|"),
      orderNumber,
      orderStatus,
      orderCreatedAt,
      updatedAt,
      requiredAt,
      productName: clean(goods.goodsTitle),
      productCode: clean(goods.goodsSn || goods.sellerSku),
      spec,
      sheinSku,
      skc: clean(goods.skc),
      productId: goodsId,
      trackingNumber: clean(matchedPackage?.waybillNo || matchedPackage?.deliveryNo),
      packageCode: clean(matchedPackage?.packageNo),
      currency: orderCurrency,
      expectedIncome: amount(goods.estimatedIncome ?? goods.sellerCurrencyPrice ?? goods.costPrice),
      consumptionTaxCny: amount(goods.saleTax),
      fulfillmentServiceFeeCny: amount(
        goods.performanceServiceCharge ?? matchedPackage?.performanceServiceCharge,
      ),
      stockMark: clean(goods.storageTag),
      state,
      city,
    };
  });
}

export function mapAfterSalesDetailToReturnCase(
  rawDetail: unknown,
  options: { fromIso?: string; toIso?: string; listUpdateTime?: string } = {},
): StoreReturnCase | undefined {
  const entry = asRecord(rawDetail);
  const returnId = clean(entry.aftersalesOrderNo);
  if (!returnId) return undefined;

  const createdAt = parseSheinUtc8ToIso(entry.requestTime);
  if (options.fromIso && options.toIso && createdAt) {
    const createdMs = Date.parse(createdAt);
    if (Number.isFinite(createdMs)
      && (createdMs < Date.parse(options.fromIso) || createdMs > Date.parse(options.toIso))) {
      return undefined;
    }
  }

  const statusCode = clean(entry.aftersalesOrderSubStatus);
  const status = AFTERSALES_STATUS_LABELS[statusCode] ?? statusCode;
  const updatedAt = parseSheinUtc8ToIso(
    options.listUpdateTime || entry.resolutionConfirmTime || entry.sellerHandleTime || entry.etaTime || entry.requestTime,
  ) || createdAt;
  const isCompleted = ["9", "11", "12", "13"].includes(statusCode) || /成功|完成|取消|关闭/.test(status);
  const completedAt = isCompleted
    ? parseSheinUtc8ToIso(entry.resolutionConfirmTime || options.listUpdateTime || entry.etaTime)
    : "";

  const logistics = Array.isArray(entry.returnLogisticsInfo)
    ? asRecord(entry.returnLogisticsInfo[0])
    : {};
  const pkgStatusCode = clean(logistics.returnPackageStatus);
  const returnPackageStatus = RETURN_PACKAGE_STATUS_LABELS[pkgStatusCode] ?? pkgStatusCode;

  const goodsList = Array.isArray(entry.goodsList) ? entry.goodsList.map(asRecord) : [];
  const reasons = new Set<string>();
  for (const goods of goodsList) {
    const rawReasons = Array.isArray(goods.aftersalesReasonList) ? goods.aftersalesReasonList.map(asRecord) : [];
    const zhReason = rawReasons.find((r) => ["zh", "zh-cn", "cn"].includes(clean(r.language).toLowerCase()) && clean(r.reason));
    const picked = zhReason ?? rawReasons.find((r) => clean(r.reason));
    const text = clean(picked?.reason);
    if (text) reasons.add(text);
  }

  const costSummary = asRecord(entry.costSummary);
  const refundAmount = amount(
    costSummary.totalGoodsSettlePrice
    ?? costSummary.totalEstimateIncomeMoney
    ?? goodsList.reduce((sum, goods) => sum + amount(goods.goodsSettlePrice ?? goods.estimateIncomeMoney), 0),
  );

  return {
    returnId,
    returnNumber: clean(entry.returnOrderNo) || returnId,
    orderNumber: clean(entry.orderNo),
    status,
    ...(returnPackageStatus ? { returnPackageStatus } : {}),
    reason: [...reasons].join("；"),
    createdAt,
    updatedAt,
    completedAt,
    currency: clean(entry.currency),
    refundAmount,
    carrier: clean(logistics.expressCompanyName),
    trackingNumber: clean(logistics.expressNo),
    items: goodsList.map((goods) => {
      const orderGoodsId = clean(goods.orderGoodsId || goods.entityId);
      return {
        itemId: [returnId, orderGoodsId].join("|"),
        orderLineId: "",
        productId: clean(goods.entityId || goods.orderGoodsId),
        productCode: clean(goods.goodsSn),
        productName: clean(goods.goodsTitle),
        sku: clean(goods.skuCode || goods.skuSn),
        spec: extractSpec(goods.goodsAttributes ?? goods.skuAttribute),
        quantity: Math.max(1, Math.trunc(amount(goods.quantity) || 1)),
      };
    }),
  };
}

function extractSpec(rawAttributes: unknown): string {
  if (!Array.isArray(rawAttributes) || !rawAttributes.length) return "";
  const items = rawAttributes
    .map(asRecord)
    .map((item) => ({
      language: clean(item.language).toLowerCase(),
      attrName: clean(item.attrName ?? item.attrValueNames),
    }))
    .filter((item) => Boolean(item.attrName) && item.attrName !== "-");
  if (!items.length) return "";

  const zhCodes = new Set(["zh", "zh-cn", "zh_cn", "cn", "chs"]);
  const enCodes = new Set(["en", "en-us", "en_us", "us"]);
  const preferred = items.filter((item) => zhCodes.has(item.language));
  const english = items.filter((item) => enCodes.has(item.language));
  const chosen = preferred.length ? preferred : english.length ? english : [items[0]!];
  return [...new Set(chosen.map((item) => item.attrName))].join("-");
}

function parseSheinUtc8ToIso(value: unknown): string {
  const text = clean(value);
  if (!text) return "";
  const normalized = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(text)
    ? `${text.replace(" ", "T")}+08:00`
    : text;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : "";
}

function parseCursor(cursor?: string): { sliceIndex: number; page: number } {
  if (!cursor) return { sliceIndex: 0, page: 1 };
  if (!cursor.startsWith(SHEIN_CURSOR_PREFIX)) {
    throw new StoreRequestError("invalid_request", "Invalid SHEIN OpenAPI cursor.", 400);
  }
  const [sliceRaw, pageRaw] = cursor.slice(SHEIN_CURSOR_PREFIX.length).split(":");
  const sliceIndex = Number(sliceRaw);
  const page = Number(pageRaw);
  if (!Number.isInteger(sliceIndex) || sliceIndex < 0 || !Number.isInteger(page) || page < 1) {
    throw new StoreRequestError("invalid_request", "Invalid SHEIN OpenAPI cursor.", 400);
  }
  return { sliceIndex, page };
}

function encodeCursor(sliceIndex: number, page: number): string {
  return `${SHEIN_CURSOR_PREFIX}${sliceIndex}:${page}`;
}

function normalizeApiPath(apiPath: string): string {
  const withoutQuery = apiPath.split("?")[0] ?? apiPath;
  return withoutQuery.startsWith("/") ? withoutQuery : `/${withoutQuery}`;
}

export interface FlattenedCategoryNode {
  id: string;
  label: string;
  leaf: boolean;
  productTypeId?: number;
  path: Array<{ id?: string; label: string }>;
}

export interface SheinCategorySuggestion {
  categoryId: string;
  order?: number;
  vote?: number;
}

export function sanitizeSheinProductInfo(raw: unknown): string {
  const text = clean(raw)
    .replace(/\p{Extended_Pictographic}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return [...text].slice(0, 1000).join("");
}

export function parseSheinCategorySuggestionRows(rawData: unknown): SheinCategorySuggestion[] {
  if (!Array.isArray(rawData)) return [];
  const seen = new Set<string>();
  const items: SheinCategorySuggestion[] = [];
  for (const raw of rawData) {
    const row = asRecord(raw);
    const categoryId = clean(row.categoryId ?? row.category_id);
    if (!categoryId || seen.has(categoryId)) continue;
    seen.add(categoryId);
    const order = finiteNumber(row.order);
    const vote = finiteNumber(row.vote);
    items.push({
      categoryId,
      ...(order !== undefined ? { order } : {}),
      ...(vote !== undefined ? { vote } : {}),
    });
  }
  return items.sort((left, right) => {
    if (left.order !== undefined || right.order !== undefined) {
      if (left.order === undefined) return 1;
      if (right.order === undefined) return -1;
      if (left.order !== right.order) return left.order - right.order;
    }
    if (left.vote !== undefined || right.vote !== undefined) {
      if (left.vote === undefined) return 1;
      if (right.vote === undefined) return -1;
      if (left.vote !== right.vote) return right.vote - left.vote;
    }
    return 0;
  });
}

export function flattenSheinCategoryTree(
  rawNodes: unknown,
): { catalog: StoreCategoryCatalog; byId: Map<string, FlattenedCategoryNode> } {
  const byId = new Map<string, FlattenedCategoryNode>();

  const walk = (nodes: unknown, parentPath: Array<{ id?: string; label: string }>) => {
    if (!Array.isArray(nodes)) return;
    for (const raw of nodes) {
      const node = asRecord(raw);
      const id = clean(node.category_id ?? node.categoryId ?? node.id);
      const label = clean(node.category_name ?? node.categoryName ?? node.name);
      if (!id || !label) continue;
      const children = Array.isArray(node.children) ? node.children : [];
      const leaf = typeof node.last_category === "boolean"
        ? node.last_category
        : typeof node.lastCategory === "boolean"
          ? node.lastCategory
          : children.length === 0;
      const productTypeId = finiteNumber(node.product_type_id ?? node.productTypeId);
      const path = [...parentPath, { id, label }];
      const entry: FlattenedCategoryNode = {
        id,
        label,
        leaf,
        ...(productTypeId !== undefined ? { productTypeId } : {}),
        path,
      };
      const existing = byId.get(id);
      if (!existing || path.length > existing.path.length) {
        byId.set(id, entry);
      }
      if (children.length) walk(children, path);
    }
  };

  walk(rawNodes, []);
  const categories = [...byId.values()].map((item) => ({
    id: item.id,
    label: item.label,
    leaf: item.leaf,
    path: item.path,
  }));
  const catalog = normalizeCategoryCatalog(
    {
      source: "openapi",
      truncated: false,
      nodeCount: categories.length,
      categories,
    },
    "shein-openapi-category-catalog-1",
  );
  return { catalog, byId };
}

export function mapSheinAttributeTemplateToRuleSet(
  rawGroups: unknown,
  input: {
    categoryId: string;
    categoryLabel: string;
    path?: Array<{ id?: string; label: string }>;
    scope?: "publication" | "catalog";
  },
): StorePlatformRuleSet {
  const group = Array.isArray(rawGroups) ? asRecord(rawGroups[0]) : asRecord(rawGroups);
  const infos = Array.isArray(group.attribute_infos) ? group.attribute_infos.map(asRecord) : [];
  const fields: Array<Record<string, unknown>> = [];
  const variantAxes: Array<Record<string, unknown>> = [];

  for (const info of infos) {
    const id = clean(info.attribute_id);
    const label = clean(info.attribute_name);
    if (!id || !label) continue;
    const labelEn = clean(info.attribute_name_en);
    const values = Array.isArray(info.attribute_value_info_list)
      ? info.attribute_value_info_list.map(asRecord)
      : [];
    const options = values.flatMap((value) => {
      const valueId = clean(value.attribute_value_id);
      const valueLabel = clean(value.attribute_value);
      if (!valueId || !valueLabel) return [];
      const valueLabelEn = clean(value.attribute_value_en);
      const groups = Array.isArray(value.attribute_value_group_list)
        ? value.attribute_value_group_list.map(asRecord)
        : [];
      const group0 = groups[0];
      const groupId = group0 ? clean(group0.id) : "";
      const groupLabel = group0 ? clean(group0.name || group0.multi_name) : "";
      return [{
        id: valueId,
        label: valueLabel,
        ...(valueLabelEn ? { labelEn: valueLabelEn } : {}),
        ...(groupId ? { groupId, ...(groupLabel ? { groupLabel } : {}) } : {}),
      }];
    });

    const requirement = Number(info.attribute_status) === 3
      ? "required"
      : info.attribute_doc
        ? "recommended"
        : "optional";

    if (Number(info.attribute_mode) === 2 || Number(info.attribute_type) === 1) {
      variantAxes.push({
        id,
        label,
        ...(labelEn ? { labelEn } : {}),
        requirement,
        options,
      });
      continue;
    }

    const hasOptions = options.length > 0;
    fields.push({
      id,
      label,
      ...(labelEn ? { labelEn } : {}),
      control: hasOptions ? "select" : (Number(info.attribute_type) === 2 ? "number" : "text"),
      required: requirement === "required",
      requirement,
      ...(hasOptions ? {
        options: options.map((option) => option.id),
        optionLabels: Object.fromEntries(options.map((option) => [
          option.id,
          option.labelEn && option.labelEn !== option.label
            ? `${option.label} / ${option.labelEn}`
            : option.label,
        ])),
      } : {}),
    });
  }

  const sortedAxes = variantAxes.slice().sort((left, right) => {
    const rank = (axis: Record<string, unknown>) => /颜色|color/i.test(clean(axis.label)) ? 0 : 1;
    return rank(left) - rank(right);
  }).map((axis, index) => ({
    ...axis,
    role: index === 0 ? "main" : "other",
    supportsImages: index === 0,
  }));

  return normalizeSheinRuleSet(
    {
      title: {
        mode: input.scope === "catalog" ? "structured" : "legacy",
        language: "en",
        maxLength: 150,
      },
      categories: [{
        id: input.categoryId,
        label: input.categoryLabel,
        path: input.path?.length ? input.path : [{ id: input.categoryId, label: input.categoryLabel }],
      }],
      fields,
      variantAxes: sortedAxes,
      media: {
        maximumCount: 11,
      },
    },
    "shein-openapi-rules-1",
  );
}

export function mapSheinSearchProductRows(rawRows: unknown): OnlineProductSummary[] {
  if (!Array.isArray(rawRows)) return [];
  const items: OnlineProductSummary[] = [];
  for (const raw of rawRows) {
    const row = asRecord(raw);
    const spu = clean(row.spuName ?? row.spu_name);
    if (!spu) continue;
    const skcList = Array.isArray(row.skcList) ? row.skcList.map(asRecord) : [];
    const itemCode = clean(row.supplierCode ?? row.supplier_code)
      || skcList.map((skc) => clean(skc.supplierCode ?? skc.supplier_code)).find(Boolean)
      || "";
    if (!itemCode) continue;
    const title = pickLocalizedText(
      skcList.flatMap((skc) => Array.isArray(skc.skcTitle) ? skc.skcTitle : []),
      ["title", "productName"],
      ["en", "zh-cn"],
    );
    items.push({
      spu,
      itemCode,
      ...(title ? { title: title.slice(0, 300) } : {}),
    });
  }
  return items;
}

export function mapSheinSpuInfoToSnapshot(
  rawInfo: unknown,
  input: {
    spu: string;
    itemCode: string;
    warehouses?: SheinOpenApiWarehouse[];
    stockBySku?: Map<string, Array<{ warehouseCode: string; inventory: number }>>;
  },
): OnlineProductSnapshot {
  const info = asRecord(rawInfo);
  const observedSpu = clean(info.spuName);
  const skcList = Array.isArray(info.skcInfoList) ? info.skcInfoList.map(asRecord) : [];
  const observedItemCode = clean(info.supplierCode)
    || skcList.map((skc) => clean(skc.supplierCode)).find(Boolean)
    || "";

  if (observedSpu !== input.spu || observedItemCode !== input.itemCode) {
    throw new StoreRequestError(
      "product_identity_mismatch",
      `SHEIN spu-info identity mismatch: expected ${input.spu}/${input.itemCode}, got ${observedSpu || "(empty)"}/${observedItemCode || "(empty)"}.`,
      409,
      { observedSpu, observedItemCode },
    );
  }

  const warehouseNameByCode = new Map(
    (input.warehouses ?? []).map((wh) => [wh.warehouseCode, wh.warehouseName]),
  );

  const sizeSet = new Set<string>();
  let anyOnline = false;

  const colors: OnlineProductSnapshot["colors"] = skcList.map((skc) => {
    const color = pickLocalizedText(skc.attributeValueMultiList, ["attributeValueName"], ["zh-cn", "en"])
      || clean(skc.attributeValueId)
      || clean(skc.skcName);
    const skcName = clean(skc.skcName);
    const shelfList = Array.isArray(skc.shelfStatusInfoList) ? skc.shelfStatusInfoList.map(asRecord) : [];
    const skuList = Array.isArray(skc.skuInfoList) ? skc.skuInfoList.map(asRecord) : [];
    const isOnline = shelfList.some((entry) => Number(entry.shelfStatus) === 1)
      || skuList.some((sku) => Number(sku.mallState) === 1);
    if (isOnline) anyOnline = true;

    const sizePackages: NonNullable<OnlineProductSnapshot["colors"][number]["sizePackages"]> = [];
    let cn32Sku: Record<string, unknown> | undefined;

    for (const sku of skuList) {
      const saleAttrs = Array.isArray(sku.saleAttributeList) ? sku.saleAttributeList.map(asRecord) : [];
      const sizeLabels = saleAttrs.map((attr) =>
        pickLocalizedText(attr.attributeValueMultiList, ["attributeValueName"], ["zh-cn", "en"]),
      ).filter(Boolean);
      const size = sizeLabels.find((label) => /^CN\d+$/i.test(label)) ?? sizeLabels[0] ?? "";
      if (!size) continue;
      sizeSet.add(size);

      const pkg = extractSkuPackage(sku);
      sizePackages.push({
        size,
        ...(pkg ? { package: pkg } : {}),
      });

      if (size.toUpperCase() === "CN32" && !cn32Sku) {
        cn32Sku = sku;
      }
    }

    let cn32: OnlineProductSnapshot["colors"][number]["cn32"];
    if (cn32Sku) {
      const costList = Array.isArray(cn32Sku.costInfoList) ? cn32Sku.costInfoList.map(asRecord) : [];
      const cnyCost = costList.find((c) => clean(c.currency).toUpperCase() === "CNY" && finiteNumber(c.costPrice) !== undefined);
      const fallbackCost = costList.find((c) => finiteNumber(c.costPrice) !== undefined);
      const pickedCost = cnyCost ?? fallbackCost;
      const pkg = extractSkuPackage(cn32Sku);
      const skuCode = clean(cn32Sku.skuCode);
      const skuStocks = skuCode ? (input.stockBySku?.get(skuCode) ?? []) : [];
      const warehouses = skuStocks.map((entry) => ({
        name: warehouseNameByCode.get(entry.warehouseCode) ?? entry.warehouseCode,
        inventory: entry.inventory,
      }));
      cn32 = {
        ...(pickedCost ? { price: String(pickedCost.costPrice) } : {}),
        ...(pkg ? { package: pkg } : {}),
        warehouses,
      };
    }

    return {
      color,
      skc: skcName,
      status: isOnline ? "online" : "offline",
      sizePackages,
      ...(cn32 ? { cn32 } : {}),
    };
  });

  return {
    spu: observedSpu,
    itemCode: observedItemCode,
    productStatus: anyOnline ? "online" : "offline",
    sizes: [...sizeSet],
    colors,
  };
}

function collectSpuSkuCodes(rawInfo: unknown): string[] {
  const info = asRecord(rawInfo);
  const skcList = Array.isArray(info.skcInfoList) ? info.skcInfoList.map(asRecord) : [];
  const codes = new Set<string>();
  for (const skc of skcList) {
    const skuList = Array.isArray(skc.skuInfoList) ? skc.skuInfoList.map(asRecord) : [];
    for (const sku of skuList) {
      const code = clean(sku.skuCode);
      if (code) codes.add(code);
    }
  }
  return [...codes];
}

function collectStockBySku(
  rawStockInfo: unknown,
  target: Map<string, Array<{ warehouseCode: string; inventory: number }>>,
): void {
  const groups = Array.isArray(rawStockInfo) ? rawStockInfo : [];
  for (const group of groups) {
    const goodsInventory = Array.isArray(asRecord(group).goodsInventory)
      ? asRecord(group).goodsInventory as unknown[]
      : [];
    for (const item of goodsInventory) {
      const skuList = Array.isArray(asRecord(item).skuList) ? asRecord(item).skuList as unknown[] : [];
      for (const rawSku of skuList) {
        const sku = asRecord(rawSku);
        const skuCode = clean(sku.skuCode);
        if (!skuCode) continue;
        const whList = Array.isArray(sku.warehouseInventoryList)
          ? sku.warehouseInventoryList.map(asRecord)
          : [];
        const entries = whList.flatMap((wh) => {
          const warehouseCode = clean(wh.warehouseCode);
          const inventory = finiteNumber(wh.usableInventory ?? wh.inventoryQuantity);
          return warehouseCode && inventory !== undefined ? [{ warehouseCode, inventory }] : [];
        });
        if (entries.length) {
          target.set(skuCode, [...(target.get(skuCode) ?? []), ...entries]);
        }
      }
    }
  }
}

function extractSkuPackage(sku: Record<string, unknown>) {
  const sellerWeight = asRecord(sku.sellerSkuWeight);
  const weightGrams = finiteNumber(sku.weight ?? sellerWeight.weight);
  const length = finiteNumber(sku.length ?? sellerWeight.length);
  const width = finiteNumber(sku.width ?? sellerWeight.width);
  const height = finiteNumber(sku.height ?? sellerWeight.height);
  if (weightGrams === undefined && length === undefined && width === undefined && height === undefined) {
    return undefined;
  }
  return {
    ...(weightGrams !== undefined ? { weightGrams } : {}),
    dimensionsCm: {
      ...(length !== undefined ? { length } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
    },
    unit: "cm" as const,
  };
}

function pickLocalizedText(
  rawList: unknown,
  valueKeys: string[],
  preferredLanguages: string[],
): string {
  if (!Array.isArray(rawList) || !rawList.length) return "";
  const items = rawList.map(asRecord).map((entry) => {
    const language = clean(entry.language).toLowerCase();
    const text = valueKeys.map((key) => clean(entry[key])).find(Boolean) ?? "";
    return { language, text };
  }).filter((entry) => Boolean(entry.text));
  if (!items.length) return "";
  for (const lang of preferredLanguages) {
    const found = items.find((entry) => entry.language === lang || entry.language.startsWith(`${lang}-`));
    if (found) return found.text;
  }
  return items[0]!.text;
}

function finiteNumber(value: unknown): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function clean(value: unknown): string {
  return value === null || value === undefined ? "" : String(value).trim();
}

function amount(value: unknown): number {
  const parsed = Number(clean(value).replace(/[^0-9.-]/g, ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

type PostBusinessApiFn = <T = unknown>(
  credentials: SheinOpenApiStoreCredentials,
  apiPath: string,
  body?: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
) => Promise<T>;

export function parseSheinDocumentStateRows(rawData: unknown): SheinDocumentStateItem[] {
  if (!Array.isArray(rawData)) return [];
  const items: SheinDocumentStateItem[] = [];
  for (const raw of rawData) {
    const row = asRecord(raw);
    const spuName = clean(row.spuName ?? row.spu_name);
    if (!spuName) continue;
    const version = clean(row.version) || undefined;
    const rawSkcs = Array.isArray(row.skcList ?? row.skc_list)
      ? (row.skcList ?? row.skc_list) as unknown[]
      : [];
    const skcList = rawSkcs.map((entry) => {
      const skc = asRecord(entry);
      const rawReasons = Array.isArray(skc.failedReason ?? skc.failed_reason)
        ? (skc.failedReason ?? skc.failed_reason) as unknown[]
        : [];
      const failedReason = rawReasons.map((r) => {
        if (typeof r === "string") return clean(r);
        const rec = asRecord(r);
        return clean(rec.content ?? rec.reason ?? rec.msg);
      }).filter(Boolean);
      const documentSn = clean(skc.documentSn ?? skc.document_sn) || undefined;
      return {
        skcName: clean(skc.skcName ?? skc.skc_name),
        ...(documentSn ? { documentSn } : {}),
        documentState: Number(skc.documentState ?? skc.document_state),
        failedReason,
      };
    });
    items.push({
      spuName,
      ...(version ? { version } : {}),
      skcList,
    });
  }
  return items;
}

export function mapSheinDocumentStateToObservation(
  item: SheinDocumentStateItem,
): PlatformPublicationObservation {
  const states = item.skcList.map((skc) => skc.documentState).filter((state) => Number.isFinite(state));
  const reasons = [...new Set(item.skcList.flatMap((skc) => skc.failedReason).filter(Boolean))];
  if (!states.length) {
    return { state: "result_unknown", platformProductId: item.spuName };
  }
  if (states.some((state) => state === 3 || state === -1 || state === 4)) {
    return {
      state: "rejected",
      platformProductId: item.spuName,
      ...(reasons.length ? { reason: reasons.join("；") } : {}),
    };
  }
  if (states.some((state) => state === 1 || state === 5)) {
    return { state: "platform_processing", platformProductId: item.spuName };
  }
  if (states.every((state) => state === 2)) {
    return { state: "published", platformProductId: item.spuName };
  }
  return { state: "result_unknown", platformProductId: item.spuName };
}

export function parseSheinDiscussRows(rawData: unknown): SheinDiscussRecord[] {
  if (!Array.isArray(rawData)) return [];
  const records: SheinDiscussRecord[] = [];
  for (const raw of rawData) {
    const row = asRecord(raw);
    const discussSn = clean(row.discussSn);
    const spuName = clean(row.spuName);
    if (!discussSn || !spuName) continue;
    const rawSkus = Array.isArray(row.skuCostPrices) ? row.skuCostPrices : [];
    const skuCostPrices = rawSkus.map((entry) => {
      const sku = asRecord(entry);
      const saleAttributeValues = Array.isArray(sku.saleAttributeValues)
        ? sku.saleAttributeValues.map(clean).filter(Boolean)
        : [];
      const suggestCostPrice = finiteNumber(sku.suggestCostPrice);
      const latestCostPrice = finiteNumber(sku.latestCostPrice);
      const suggestCostCurrency = clean(sku.suggestCostCurrency) || undefined;
      return {
        skuCode: clean(sku.skuCode),
        saleAttributeValues,
        ...(suggestCostPrice !== undefined ? { suggestCostPrice } : {}),
        ...(suggestCostCurrency ? { suggestCostCurrency } : {}),
        ...(latestCostPrice !== undefined ? { latestCostPrice } : {}),
      };
    });
    const productTitle = clean(row.productTitle) || undefined;
    records.push({
      discussSn,
      discussStatus: Number(row.discussStatus),
      spuName,
      skcName: clean(row.skcName),
      supplierCode: clean(row.supplierCode),
      ...(productTitle ? { productTitle } : {}),
      saleAttributeValue: clean(row.saleAttributeValue),
      skuCostPrices,
    });
  }
  return records;
}

export function mapSheinDiscussToNegotiationTickets(
  records: SheinDiscussRecord[],
  spu: string,
): NegotiationTicket[] {
  return records
    .filter((record) => record.spuName === spu)
    .map((record) => {
      const status: NegotiationTicket["status"] = record.discussStatus === 1
        ? "actionable"
        : record.discussStatus === 3 || record.discussStatus === 5
          ? "accepted"
          : record.discussStatus === 4 || record.discussStatus === 6
            ? "rejected"
            : undefined;
      const items = record.skuCostPrices.map((sku) => {
        const sizeText = sku.saleAttributeValues.find((value) => /CN\s*\d{2}/i.test(value))
          ?? sku.saleAttributeValues.find((value) => /\b\d{2}\b/.test(value))
          ?? "";
        const sizeMatch = /(?:CN\s*)?(\d{2})\b/i.exec(sizeText);
        const size = sizeMatch ? Number(sizeMatch[1]) : null;
        const priceValue = sku.suggestCostCurrency && sku.suggestCostCurrency !== "USD" ? undefined : sku.suggestCostPrice;
        const amountCents = priceValue !== undefined && Number.isFinite(priceValue)
          ? Math.round(priceValue * 100)
          : null;
        return {
          skuId: sku.skuCode,
          size,
          amountCents,
        };
      });
      return {
        spu: record.spuName,
        id: record.discussSn,
        skc: record.skcName,
        color: record.saleAttributeValue,
        ...(status ? { status } : {}),
        items,
      };
    });
}

async function findSpuByProductHints(
  credentials: SheinOpenApiStoreCredentials,
  postBusinessApi: PostBusinessApiFn,
  input: { storeSkus: string[]; title: string },
  options: { budgetMs?: number; now?: () => number } = {},
): Promise<string> {
  const skuSet = new Set(input.storeSkus.map(clean).filter(Boolean));
  const normalizedTitle = clean(input.title).toLowerCase();
  const pageSize = 10;
  const clock = options.now ?? (() => Date.now());
  const deadline = clock() + (options.budgetMs ?? 45_000);
  for (let pageNum = 1; pageNum <= 10; pageNum += 1) {
    if (pageNum > 1 && clock() >= deadline) break;
    let info: { data?: unknown[] };
    try {
      info = await postBusinessApi<{ data?: unknown[] }>(
        credentials,
        "/open-api/goods/searchProduct",
        { pageNum, pageSize },
      );
    } catch (error) {
      if (error instanceof StoreRequestError
        && error.code === "shein_openapi_network_error"
        && /aborted|timeout/i.test(error.message)) {
        break;
      }
      throw error;
    }
    const rows = Array.isArray(info?.data) ? info.data : [];
    for (const raw of rows) {
      const row = asRecord(raw);
      const spu = clean(row.spuName ?? row.spu_name);
      if (!spu) continue;
      const supplierCode = clean(row.supplierCode ?? row.supplier_code);
      const skcList = Array.isArray(row.skcList) ? row.skcList.map(asRecord) : [];
      const rowCodes = new Set<string>([
        ...(supplierCode ? [supplierCode] : []),
        ...skcList.map((skc) => clean(skc.supplierCode ?? skc.supplier_code)).filter(Boolean),
        ...skcList.flatMap((skc) => {
          const skus = Array.isArray(skc.skuList) ? skc.skuList.map(asRecord) : [];
          return skus.map((sku) => clean(sku.supplierSku ?? sku.supplier_sku)).filter(Boolean);
        }),
      ]);
      const skuHit = [...skuSet].some((sku) => rowCodes.has(sku)
        || [...rowCodes].some((code) => code && (sku.startsWith(`${code}-`) || sku === code)));
      if (skuHit) return spu;
      if (normalizedTitle) {
        const title = pickLocalizedText(
          skcList.flatMap((skc) => Array.isArray(skc.skcTitle) ? skc.skcTitle : []),
          ["title", "productName"],
          ["en", "zh-cn"],
        ).toLowerCase();
        if (title && title === normalizedTitle) return spu;
      }
    }
    if (rows.length < pageSize) break;
  }
  return "";
}

async function findSpuByProductCode(
  credentials: SheinOpenApiStoreCredentials,
  postBusinessApi: PostBusinessApiFn,
  productCode: string,
): Promise<string> {
  const expected = clean(productCode);
  if (!expected) return "";
  const matches = new Set<string>();
  const pageSize = 10;
  for (let pageNum = 1; pageNum <= 10; pageNum += 1) {
    const info = await postBusinessApi<{ data?: unknown[] }>(
      credentials,
      "/open-api/goods/searchProduct",
      { pageNum, pageSize },
    );
    const rows = Array.isArray(info?.data) ? info.data : [];
    for (const item of mapSheinSearchProductRows(rows)) {
      if (item.itemCode === expected) matches.add(item.spu);
    }
    if (rows.length < pageSize) break;
  }
  return matches.size === 1 ? [...matches][0]! : "";
}

interface InspectedFirstListingSpu {
  spu: string;
  safeToWrite: boolean;
  recolorVerified: boolean;
  pricesVerified: boolean;
  allSkusMatched: boolean;
  skcNames: string[];
  skcs: Array<{
    skcName: string;
    color: string;
    listed: boolean;
    pendingFirstShelf: boolean;
  }>;
  skuMatches: Array<{
    desired: FirstListingTarget["skus"][number];
    skcName?: string;
    skuCode?: string;
    currentUsdCents?: number;
  }>;
}

function normalizeColorName(value: string | undefined): string {
  return String(value ?? "").replace(/[\s\u00a0]+/g, "").replace(/色$/, "").toLowerCase();
}

function extractImagePathname(rawUrl: unknown): string {
  const urlText = clean(rawUrl);
  if (!urlText) return "";
  if (urlText.startsWith("/")) return urlText;
  try {
    return new URL(urlText).pathname;
  } catch {
    return "";
  }
}

function parseCostCents(value: unknown): number | undefined {
  const text = clean(value);
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return undefined;
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

function cn46SkuGroups(
  plan: Cn46BackfillPlan, info: Record<string, unknown>, warehouses: SheinOpenApiWarehouse[],
  currency: string | undefined, attributes: unknown,
) {
  if (!currency || !Array.isArray(attributes) || !Array.isArray(info.skcInfoList)) return null;
  const changes = [];
  for (const color of plan.colors) {
    const wh = warehouses.filter((item) => item.warehouseName === color.warehouse.name);
    const skcs = info.skcInfoList.map(asRecord).filter((item) => item.skcName === color.skc);
    const skus = skcs[0]?.skuInfoList;
    if (wh.length !== 1 || skcs.length !== 1 || !Array.isArray(skus) || !skus.length) return null;
    const sizes = skus.map(asRecord).map((sku) => Array.isArray(sku.saleAttributeList) && sku.saleAttributeList.length === 1
      ? asRecord(sku.saleAttributeList[0]) : {});
    const id = Number(sizes[0]?.attributeId);
    if (!Number.isSafeInteger(id) || id <= 0 || sizes.some((attr) => Number(attr.attributeId) !== id)) return null;
    const axes = attributes.map(asRecord).filter((axis) => Number(axis.attribute_id) === id && Number(axis.attribute_type) === 1);
    const options = axes[0]?.attribute_value_info_list;
    if (axes.length !== 1 || !Array.isArray(options)) return null;
    const matches = options.map(asRecord).filter((option) => clean(option.attribute_value).toUpperCase() === "CN46");
    const value = Number(matches[0]?.attribute_value_id);
    if (matches.length !== 1 || !Number.isSafeInteger(value) || value <= 0
      || sizes.some((attr) => Number(attr.attributeValueId) === value)) return null;
    const { length, width, height } = color.package.dimensionsCm;
    changes.push({ skc_name: color.skc, sku_list: [{
      sale_attribute_list: [{ attribute_id: id, attribute_value_id: value }],
      cost_info: { cost_price: color.price, currency }, mall_state: 1,
      weight: color.package.weightGrams, length: String(length), width: String(width), height: String(height),
      stock_info_list: [{ supplier_warehouse_id: wh[0]!.warehouseCode, inventory_num: color.warehouse.inventory }],
    }] });
  }
  return changes;
}

const skcImageTypes = new Map([["MAIN", 1], ["DETAIL", 2], ["SQUARE", 5], ["PIECE", 6]]);

function skcImages(skc: Record<string, unknown>) {
  const group = asRecord(skc.image_info);
  const raw = skc.skcImageInfoList ?? skc.imageInfoList ?? group.image_info_list ?? skc.siteDetailImageInfoList;
  return (Array.isArray(raw) ? raw : []).map(asRecord).map((image) => ({
    type: skcImageTypes.get(clean(image.imageType ?? image.image_type)) ?? Number(image.imageType ?? image.image_type),
    sort: Number(image.sort ?? image.imageSort ?? image.image_sort),
    group: clean(image.groupCode ?? image.imageGroupCode ?? skc.imageGroupCode ?? group.image_group_code),
    url: clean(image.imageUrl ?? image.image_url ?? image.url),
  })).sort((a, b) => a.sort - b.sort);
}

type RecolorImageChange = {
  skc_name: string;
  image_info: {
    image_group_code: string;
    image_info_list: Array<{ image_url: string; image_type: number; image_sort: number }>;
  };
};

function inspectRecolorImageGroups(
  target: FirstListingTarget,
  info: Record<string, unknown>,
  inspected: InspectedFirstListingSpu,
): { changes: RecolorImageChange[] } | { reason: string } {
  if (!validPadGroups(target.pads, target.galleries)) {
    return { reason: "平台图库与首次上传凭证不符（垫图凭证无效），暂不复色。" };
  }
  if (!target.skus.length || !inspected.allSkusMatched || inspected.recolorVerified || !Array.isArray(info.skcInfoList)) {
    return { reason: "平台图库与首次上传凭证不符，暂不复色。" };
  }
  if (inspected.skcs.length !== target.galleries.length) {
    return { reason: `平台图库与首次上传凭证不符（平台 SKC ${inspected.skcs.length} 个，凭证 ${target.galleries.length} 个），暂不复色。` };
  }
  if (new Set(inspected.skcNames).size !== inspected.skcs.length) {
    return { reason: "平台图库与首次上传凭证不符（平台存在重复 SKC），暂不复色。" };
  }
  if (inspected.skcs.some((skc) => !skc.pendingFirstShelf)) {
    return { reason: "平台图库与首次上传凭证不符，暂不复色。" };
  }

  const changes: RecolorImageChange[] = [];
  const removed = new Set<string>();
  for (const [index, skc] of inspected.skcs.entries()) {
    const color = normalizeColorName(skc.color);
    const colorLabel = skc.color || skc.skcName;
    const galleries = target.galleries.filter((g) => normalizeColorName(g.color) === color);
    if (!color || galleries.length !== 1) {
      return { reason: `平台图库与首次上传凭证不符（颜色「${colorLabel}」未匹配唯一凭证），暂不复色。` };
    }
    const raw = asRecord(info.skcInfoList[index]);
    const images = skcImages(raw);
    const main = images.filter((img) => img.type === 1 || img.type === 2);
    const paths = main.map((img) => extractImagePathname(img.url));
    const expectedIds = galleries[0]!.platformImageIds;
    if (paths.length !== expectedIds.length) {
      return { reason: `平台图库与首次上传凭证不符（${colorLabel}：平台 ${paths.length} 张，凭证 ${expectedIds.length} 张），暂不复色。` };
    }
    const diffIdx = paths.findIndex((path, i) => path !== expectedIds[i]);
    if (diffIdx >= 0) {
      return { reason: `平台图库与首次上传凭证不符（${colorLabel}：第 ${diffIdx + 1} 张图与凭证不一致），暂不复色。` };
    }
    const matching = target.pads.filter((pad) => normalizeColorName(pad.color) === color);
    if (!matching.length) continue;
    const group = images[0]?.group;
    if (!group || main[0]?.type !== 1 || images.some((img) => ![1, 2, 5, 6].includes(img.type)
      || !img.url || img.group !== group || !Number.isInteger(img.sort))
      || new Set(images.map((img) => img.sort)).size !== images.length) {
      return { reason: `平台图库与首次上传凭证不符（${colorLabel}：平台图库分组、类型或排序异常），暂不复色。` };
    }
    for (const pad of matching) {
      if (!pad.resourceId.startsWith("library:") && paths.filter(path => path === pad.platformImageId).length !== 1) {
        return { reason: `平台图库与首次上传凭证不符（${colorLabel}：垫图匹配数量异常），暂不复色。` };
      }
      removed.add(pad.resourceId);
    }
    const kept = main.filter((img) => !matching.some((pad) => pad.platformImageId === extractImagePathname(img.url)));
    if (!kept.length) {
      return { reason: `平台图库与首次上传凭证不符（${colorLabel}：垫图匹配数量异常），暂不复色。` };
    }
    const ordered = [...kept, ...(galleries[0]!.restoreUrls ?? []).map(url => ({ url, type: 2 })), ...images.filter((img) => img.type === 5 || img.type === 6)];
    changes.push({
      skc_name: skc.skcName,
      image_info: {
        image_group_code: group,
        image_info_list: ordered.map((img, i) => ({
          image_url: img.url, image_type: i === 0 ? 1 : img.type, image_sort: i + 1,
        })),
      },
    });
  }
  if (removed.size !== target.pads.length) {
    return { reason: "平台图库与首次上传凭证不符（垫图匹配数量异常），暂不复色。" };
  }
  return { changes };
}

function recolorImageGroups(target: FirstListingTarget, info: Record<string, unknown>, inspected: InspectedFirstListingSpu) {
  const result = inspectRecolorImageGroups(target, info, inspected);
  return "changes" in result ? result.changes : null;
}

function canInitializeStock(target: FirstListingTarget, inspected: InspectedFirstListingSpu | null) {
  return target.stockMode === "initialize" && target.verifyStock === true && target.spu === inspected?.spu
    && inspected?.pricesVerified && inspected.skcs.length > 0
    && inspected.skcs.every(skc => skc.skcName && skc.pendingFirstShelf && !skc.listed);
}

function inspectFirstListingSpu(
  target: FirstListingTarget,
  rawSpuInfo: unknown,
): InspectedFirstListingSpu | null {
  const info = asRecord(rawSpuInfo);
  const observedSpu = clean(info.spuName ?? info.spu_name);
  const skcList = Array.isArray(info.skcInfoList) ? info.skcInfoList.map(asRecord) : [];
  const observedItemCode = clean(info.supplierCode ?? info.supplier_code)
    || skcList.map((skc) => clean(skc.supplierCode ?? skc.supplier_code)).find(Boolean)
    || "";
  if (!observedSpu || (target.spu && observedSpu !== target.spu) || observedItemCode !== target.productCode) {
    return null;
  }

  const onWay = info.onWayDocument ?? info.on_way_document;
  const safeToWrite = onWay !== true;

  const detailSkus: Record<string, unknown>[] = [];
  const detailGalleries: string[][] = [];
  const skcs: InspectedFirstListingSpu["skcs"] = [];

  for (const skc of skcList) {
    const skcName = clean(skc.skcName ?? skc.skc_name);
    const color = pickLocalizedText(skc.attributeValueMultiList, ["attributeValueName"], ["zh-cn", "en"])
      || clean(skc.attributeValueId)
      || skcName;
    const shelfList = Array.isArray(skc.shelfStatusInfoList) ? skc.shelfStatusInfoList.map(asRecord) : [];
    const usShelf = shelfList.filter((entry) => {
      const site = clean(entry.siteAbbr ?? entry.site_abbr).toLowerCase();
      return !site || site === "shein-us";
    });
    const listed = usShelf.some((entry) => Number(entry.shelfStatus ?? entry.shelf_status) === 1);
    const us = usShelf.length === 1 ? usShelf[0] : undefined;
    const firstShelfTime = clean(us?.firstShelfTime ?? us?.first_shelf_time);
    // SHEIN 未首次上架时可能返回 Unix 起点后一秒（北京时间）。
    const pendingFirstShelf = clean(us?.siteAbbr ?? us?.site_abbr).toLowerCase() === "shein-us"
      && clean(us?.shelfStatus ?? us?.shelf_status) === "0"
      && (!firstShelfTime || firstShelfTime === "1970-01-01 08:00:01");
    skcs.push({ skcName, color, listed, pendingFirstShelf });

    const skuList = Array.isArray(skc.skuInfoList) ? skc.skuInfoList.map(asRecord) : [];
    detailSkus.push(...skuList.map(sku => ({ ...sku, parentSkc: skcName })));

    const gallery = skcImages(skc)
      .filter((img) => img.type === 1 || img.type === 2)
      .map((img) => extractImagePathname(img.url))
      .filter(Boolean);
    detailGalleries.push(gallery);
  }

  const noPads = target.pads.length === 0 && target.galleries.length === 0;
  const expectedGalleries = target.galleries.map((gallery) =>
    gallery.platformImageIds.filter((id) => !target.pads.some((pad) =>
      normalizeColorName(pad.color) === normalizeColorName(gallery.color) && pad.platformImageId === id)).concat((gallery.restoreUrls ?? []).map(url => extractImagePathname(url))),
  );
  const recolorVerified = safeToWrite && (
    noPads
      ? (skcs.length > 0 && detailGalleries.every((gallery) => gallery.length > 0))
      : (validPadGroups(target.pads, target.galleries)
        && expectedGalleries.length > 0
        && expectedGalleries.every((gallery, index) =>
          gallery.length > 0
          && detailGalleries.filter((ids, i) =>
            normalizeColorName(skcs[i]!.color) === normalizeColorName(target.galleries[index]!.color)
            && JSON.stringify(ids) === JSON.stringify(gallery)).length === 1)
        && !detailGalleries.some((gallery) => target.pads.some((pad) => gallery.includes(pad.platformImageId))))
  );

  const skuMatches: InspectedFirstListingSpu["skuMatches"] = target.skus.map((desired) => {
    const matched = detailSkus.filter((sku) => clean(sku.supplierSku ?? sku.supplier_sku) === desired.storeSku);
    if (matched.length !== 1) {
      return { desired };
    }
    const sku = matched[0]!;
    const skuCode = clean(sku.skuCode ?? sku.sku_code) || undefined;
    const costList = Array.isArray(sku.costInfoList) ? sku.costInfoList.map(asRecord) : [];
    const usdCost = costList.find((c) => clean(c.currency).toUpperCase() === "USD");
    const currentUsdCents = usdCost ? parseCostCents(usdCost.costPrice ?? usdCost.cost_price) : undefined;
    return {
      desired, skcName: clean(sku.parentSkc),
      ...(skuCode ? { skuCode } : {}),
      ...(currentUsdCents !== undefined ? { currentUsdCents } : {}),
    };
  });

  const matchedCodes = skuMatches.map((m) => m.skuCode).filter((code): code is string => Boolean(code));
  const allSkusMatched = detailSkus.length === target.skus.length && matchedCodes.length === target.skus.length
    && new Set(matchedCodes).size === target.skus.length;

  const pricesVerified = recolorVerified
    && allSkusMatched
    && skuMatches.every((match) => match.currentUsdCents === match.desired.priceCents);

  return {
    spu: observedSpu,
    safeToWrite,
    recolorVerified,
    pricesVerified,
    allSkusMatched,
    skcNames: skcs.map((skc) => skc.skcName).filter(Boolean),
    skcs,
    skuMatches,
  };
}

function observeDiscussQuote(
  target: FirstListingTarget, spu: string, records: SheinDiscussRecord[],
) {
  const tickets = mapSheinDiscussToNegotiationTickets(records, spu);
  const quoteTickets = tickets
    .filter((ticket): ticket is NegotiationTicket & { status: "actionable" | "accepted" | "rejected" } => Boolean(ticket.status))
    .map((ticket) => ({ id: ticket.id, status: ticket.status }));

  let quoteStatus: FirstListingObservation["quoteStatus"];
  if (quoteTickets.length > 0) {
    if (quoteTickets.every((ticket) => ticket.status === "accepted")) {
      quoteStatus = "accepted";
    } else if (quoteTickets.every((ticket) => ticket.status === "rejected")) {
      quoteStatus = "rejected";
    } else if (quoteTickets.some((ticket) => ticket.status === "actionable")) {
      quoteStatus = "actionable";
    }
  }

  const quoteCents = tickets.length > 0
    ? uniformFirstListingQuote({ ...target, spu }, tickets)
    : undefined;
  const quoteBlockedReason = tickets.length && (!quoteStatus || quoteTickets.length !== tickets.length || quoteCents === undefined)
    ? "议价单状态、SKU 或整款核价缺失或不一致。"
    : undefined;

  return {
    ...(quoteCents !== undefined ? { quoteCents } : {}),
    ...(quoteStatus ? { quoteStatus } : {}),
    ...(quoteBlockedReason ? { quoteBlockedReason } : {}),
    ...(quoteTickets.length ? { quoteTickets } : {}),
  };
}

export function buildFirstListingObservationFromOpenApi(input: {
  target: FirstListingTarget;
  spuInfo: unknown;
  warehouses: SheinOpenApiWarehouse[];
  stockBySku: Map<string, Array<{ warehouseCode: string; inventory: number }>>;
  discussRecords: SheinDiscussRecord[];
}): FirstListingObservation | null {
  const inspected = inspectFirstListingSpu(input.target, input.spuInfo);
  if (!inspected) return null;

  const matchingWarehouses = input.warehouses.filter((wh) => wh.warehouseName === input.target.warehouse);
  const warehouseCode = matchingWarehouses.length === 1 ? matchingWarehouses[0]!.warehouseCode : undefined;

  let inventoryVerified = false;
  if (inspected.pricesVerified && inspected.allSkusMatched && warehouseCode) {
    inventoryVerified = inspected.skuMatches.every((match) => {
      if (!match.skuCode) return false;
      const entries = (input.stockBySku.get(match.skuCode) ?? [])
        .filter((entry) => entry.warehouseCode === warehouseCode);
      return entries.length === 1 && entries[0]!.inventory === match.desired.inventory;
    });
  }

  const sellableColors = new Set(
    input.target.skus
      .filter((sku) => sku.inventory > 0)
      .map((sku) => normalizeColorName(sku.color))
      .filter(Boolean),
  );
  const listed = inspected.skcs.length > 0 && (
    sellableColors.size > 0
      ? [...sellableColors].every((color) => {
        const matches = inspected.skcs.filter((skc) => normalizeColorName(skc.color) === color);
        return matches.length === 1 && matches[0]!.listed;
      })
      : inspected.skcs.every((skc) => skc.listed)
  );
  const pendingListing = !listed;
  const recolorCheck = inspected.recolorVerified
    || !inspected.safeToWrite
    || !inspected.skcs.length
    || inspected.skcs.some((skc) => !skc.pendingFirstShelf)
    || !inspected.allSkusMatched
    ? undefined
    : inspectRecolorImageGroups(input.target, asRecord(input.spuInfo), inspected);
  const recolorBlockedReason = inspected.recolorVerified ? undefined
    : !inspected.safeToWrite ? "商品有审核中的变更，等待审核完成。"
    : !inspected.skcs.length || inspected.skcs.some((skc) => !skc.pendingFirstShelf) ? "尚未确认全部颜色在美国站待首次上架。"
    : !inspected.allSkusMatched ? "平台 SKU 与首次提交记录不一致，暂不复色。"
    : recolorCheck && "reason" in recolorCheck ? recolorCheck.reason
    : undefined;

  return {
    spu: inspected.spu,
    ...(input.target.requiresQuote === false ? {} : observeDiscussQuote(input.target, inspected.spu, input.discussRecords)),
    ...(!inspected.allSkusMatched ? { conflict: "平台 SKU 与原提交不一致。" }
      : !input.target.verifyRecolor && recolorBlockedReason?.startsWith("平台图库") ? { conflict: recolorBlockedReason } : {}),
    pendingListing,
    canRecolor: false,
    ...(recolorBlockedReason ? { recolorBlockedReason } : {}),
    recolorVerified: inspected.recolorVerified,
    pricesVerified: inspected.pricesVerified,
    inventoryVerified,
    automaticShelf: true,
    canList: pendingListing && inventoryVerified,
    listed,
  };
}

export function receiptId(key: string) {
  return createHash("sha256").update(key).digest("hex");
}

interface StagedOpenApiPublication {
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

interface ParsedVariantValue {
  valueId: string;
  sourceLabel: string;
  platformValueId: string;
  platformValueLabel: string;
  platformValueSource: string;
}

interface ParsedVariantAxis {
  axisCode: string;
  platformAttributeId: string;
  platformAttributeLabel: string;
  sourceName: string;
  values: ParsedVariantValue[];
}

interface ParsedPublicationSku {
  storeSku: string;
  priceAmount: number;
  currency: string;
  inventory: number;
  selections: Array<{ axisCode: string; valueId: string }>;
}

export interface SheinPublicationMediaTask {
  restoreAfterPads?: boolean;
  colorValueId: string;
  imageType: SheinUploadPicImageType;
  imageSort: number;
  assetRef: string;
  sourceResourceId?: string;
}

function inferImageMimeType(fileName: string): string {
  const ext = extname(fileName).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  if (ext === ".gif") return "image/gif";
  return "image/jpeg";
}

function isSheinHostedImageUrl(urlText: string): boolean {
  try {
    const host = new URL(urlText).hostname.toLowerCase();
    return host.endsWith(".sheincorp.com") || host.endsWith(".ltwebstatic.com") || host.endsWith(".shein.com");
  } catch {
    return false;
  }
}

function parseVariantAxes(content: unknown): { colorAxis?: ParsedVariantAxis; sizeAxis?: ParsedVariantAxis; all: ParsedVariantAxis[] } {
  const rawAxes = Array.isArray(asRecord(content).variantAxes) ? asRecord(content).variantAxes as unknown[] : [];
  const all: ParsedVariantAxis[] = rawAxes.map((raw) => {
    const axis = asRecord(raw);
    const rawValues = Array.isArray(axis.values) ? axis.values : [];
    const values: ParsedVariantValue[] = rawValues.map((entry) => {
      const val = asRecord(entry);
      return {
        valueId: clean(val.valueId),
        sourceLabel: clean(val.sourceLabel),
        platformValueId: clean(val.platformValueId),
        platformValueLabel: clean(val.platformValueLabel),
        platformValueSource: clean(val.platformValueSource),
      };
    }).filter((val) => Boolean(val.valueId));
    return {
      axisCode: clean(axis.axisCode),
      platformAttributeId: clean(axis.platformAttributeId),
      platformAttributeLabel: clean(axis.platformAttributeLabel),
      sourceName: clean(axis.sourceName),
      values,
    };
  }).filter((axis) => Boolean(axis.axisCode));

  const colorAxis = all.find((axis) => axis.axisCode === "color" || /颜色|color/i.test(axis.platformAttributeLabel || axis.sourceName))
    ?? all[0];
  const sizeAxis = all.find((axis) => axis !== colorAxis && (axis.axisCode === "size" || /尺码|size/i.test(axis.platformAttributeLabel || axis.sourceName)))
    ?? all.find((axis) => axis !== colorAxis);
  return { ...(colorAxis ? { colorAxis } : {}), ...(sizeAxis ? { sizeAxis } : {}), all };
}

function parseEnabledSkus(content: unknown): ParsedPublicationSku[] {
  const record = asRecord(content);
  const defaults = asRecord(record.defaults);
  const defaultCurrency = clean(defaults.currency).toUpperCase() || "USD";
  const rawSkus = Array.isArray(record.skus) ? record.skus : [];
  return rawSkus.map(asRecord).filter((sku) => sku.enabled === true).map((sku) => {
    const price = asRecord(sku.price);
    const priceAmount = finiteNumber(price.amount) ?? Number.NaN;
    const currency = clean(price.currency).toUpperCase() || defaultCurrency;
    const inventory = finiteNumber(sku.inventory) ?? Number.NaN;
    const rawSelections = Array.isArray(sku.selections) ? sku.selections : [];
    const selections = rawSelections.map(asRecord).map((sel) => ({
      axisCode: clean(sel.axisCode),
      valueId: clean(sel.valueId),
    })).filter((sel) => Boolean(sel.axisCode) && Boolean(sel.valueId));
    return {
      storeSku: clean(sku.storeSku),
      priceAmount,
      currency,
      inventory,
      selections,
    };
  });
}

function validatePublicationBasicInfo(content: unknown, productCodeFallback?: string): string[] {
  const record = asRecord(content);
  const mismatches: string[] = [];
  if (!clean(asRecord(record.title).value)) mismatches.push("title");
  if (!clean(asRecord(record.description).value)) mismatches.push("description");
  if (!clean(asRecord(record.productCode).value || productCodeFallback)) mismatches.push("productCode");
  return mismatches;
}

function validatePublicationVariants(content: unknown): string[] {
  const { colorAxis, all } = parseVariantAxes(content);
  const enabledSkus = parseEnabledSkus(content);
  const mismatches: string[] = [];
  if (!colorAxis) {
    mismatches.push("variant-axis:color");
    return mismatches;
  }
  for (const axis of all) {
    if (!axis.platformAttributeId || !axis.values.length) {
      mismatches.push(`variant-axis:${axis.axisCode}`);
      continue;
    }
    const selectedIds = new Set(
      enabledSkus.flatMap((sku) => sku.selections.filter((sel) => sel.axisCode === axis.axisCode).map((sel) => sel.valueId)),
    );
    for (const value of axis.values.filter((v) => selectedIds.has(v.valueId))) {
      if (!value.platformValueId && !value.platformValueLabel && !value.sourceLabel) {
        mismatches.push(`variant-value:${axis.axisCode}:${value.valueId}`);
      }
    }
  }
  return mismatches;
}

function validatePublicationSkus(content: unknown): string[] {
  const enabledSkus = parseEnabledSkus(content);
  if (!enabledSkus.length) return ["sku-matrix"];
  const mismatches: string[] = [];
  for (const sku of enabledSkus) {
    if (!sku.storeSku) mismatches.push("sku:empty");
    if (!Number.isFinite(sku.priceAmount) || sku.priceAmount <= 0) mismatches.push(`price:${sku.storeSku || "unknown"}`);
    if (!Number.isFinite(sku.inventory) || sku.inventory < 0) mismatches.push(`inventory:${sku.storeSku || "unknown"}`);
  }
  return mismatches;
}

export function mediaUploadKey(task: SheinPublicationMediaTask) {
  const key = `${task.imageType}:${task.assetRef}`;
  return task.sourceResourceId?.startsWith("library:") ? `${key}:${task.sourceResourceId}` : key;
}

function mediaDedupeKey(assetRef: string): string {
  const segment = basename(assetRef.replace(/\\/g, "/"));
  return /^[0-9a-f]{64}\.[a-z0-9]+$/i.test(segment) ? `hash:${segment.toLowerCase()}` : assetRef;
}

export function collectPublicationMediaTasks(content: unknown): SheinPublicationMediaTask[] {
  const record = asRecord(content);
  const rawMedia = Array.isArray(record.media) ? record.media.map(asRecord) : [];
  if (Array.isArray(record.firstListingPadResourceIds)) {
    const pads = record.firstListingPadResourceIds.map(clean);
    const rank = (item: Record<string, unknown>) => {
      const index = pads.indexOf(clean(item.sourceResourceId));
      return index < 0 ? pads.length : index;
    };
    rawMedia.sort((a, b) => rank(a) - rank(b));
  }
  const generatedColors = Array.isArray(asRecord(record.generatedSkcMedia).colors)
    ? (asRecord(record.generatedSkcMedia).colors as unknown[]).map(asRecord)
    : [];
  const { colorAxis } = parseVariantAxes(content);
  const enabledSkus = parseEnabledSkus(content);

  const colorOrder = new Set<string>();
  if (colorAxis && Array.isArray(record.skus)) {
    const selectedColors = new Set(
      enabledSkus.flatMap((sku) => sku.selections.filter((sel) => sel.axisCode === colorAxis.axisCode).map((sel) => sel.valueId)),
    );
    for (const val of colorAxis.values) {
      if (selectedColors.has(val.valueId)) colorOrder.add(val.valueId);
    }
  } else {
    for (const val of colorAxis?.values ?? []) colorOrder.add(val.valueId);
    for (const item of rawMedia) colorOrder.add(clean(item.colorValueId));
    for (const gen of generatedColors) colorOrder.add(clean(gen.colorValueId));
    colorOrder.delete("");
  }

  const tasks: SheinPublicationMediaTask[] = [];
  for (const colorValueId of colorOrder) {
    const colorMedia = rawMedia.filter((item) => clean(item.colorValueId) === colorValueId);
    const detailItems = colorMedia.filter((item) => {
      const role = clean(item.sourceRole).toLowerCase();
      return role !== "swatch" && role !== "square" && Boolean(clean(item.assetRef));
    });
    const seenRefs = new Set<string>();
    let sort = 1;
    for (const item of detailItems) {
      const assetRef = clean(item.assetRef);
      const dedupeKey = mediaDedupeKey(assetRef);
      if (!assetRef || (seenRefs.has(dedupeKey) && !clean(item.sourceResourceId).startsWith("library:"))) continue;
      seenRefs.add(dedupeKey);
      const sourceResourceId = clean(item.sourceResourceId) || undefined;
      tasks.push({
        colorValueId,
        ...(item.restoreAfterPads === true ? { restoreAfterPads: true } : {}),
        imageType: sort === 1 ? 1 : 2,
        imageSort: sort,
        assetRef,
        ...(sourceResourceId ? { sourceResourceId } : {}),
      });
      sort += 1;
    }
    const gen = generatedColors.find((entry) => clean(entry.colorValueId) === colorValueId);
    const squareRef = clean(asRecord(gen?.square).assetRef);
    if (squareRef) {
      tasks.push({
        colorValueId,
        imageType: 5,
        imageSort: sort,
        assetRef: squareRef,
      });
      sort += 1;
    }
    const swatchRef = clean(asRecord(gen?.swatch).assetRef);
    if (swatchRef) {
      tasks.push({
        colorValueId,
        imageType: 6,
        imageSort: sort,
        assetRef: swatchRef,
      });
    }
  }
  return tasks;
}

export function computeFirstListingMediaReceipts(
  content: unknown,
  uploadedUrls: Map<string, string>,
): { firstListingPads: FirstListingPad[]; firstListingGalleries: FirstListingTarget["galleries"] } {
  const record = asRecord(content);
  const padIds = Array.isArray(record.firstListingPadResourceIds)
    ? record.firstListingPadResourceIds.map(clean).filter(Boolean)
    : [];
  if (!padIds.length) return { firstListingPads: [], firstListingGalleries: [] };

  const padIdSet = new Set(padIds);
  const { colorAxis } = parseVariantAxes(content);
  const colorLabelById = new Map(
    (colorAxis?.values ?? []).map((v) => [v.valueId, v.platformValueLabel || v.sourceLabel || v.valueId]),
  );
  const tasks = collectPublicationMediaTasks(content).filter((task) => task.imageType === 1 || task.imageType === 2);

  const byColor = new Map<string, SheinPublicationMediaTask[]>();
  for (const task of tasks) {
    const list = byColor.get(task.colorValueId) ?? [];
    list.push(task);
    byColor.set(task.colorValueId, list);
  }

  const firstListingPads: FirstListingPad[] = [];
  const firstListingGalleries: FirstListingTarget["galleries"] = [];

  for (const [colorValueId, colorTasks] of byColor.entries()) {
    const colorLabel = colorLabelById.get(colorValueId) ?? colorValueId;
    const platformImageIds: string[] = [];
    const restoreUrls: string[] = [];
    for (const task of colorTasks) {
      const url = uploadedUrls.get(mediaUploadKey(task)) ?? uploadedUrls.get(task.assetRef) ?? "";
      const pathname = extractImagePathname(url);
      if (!pathname) continue;
      if (task.restoreAfterPads) { restoreUrls.push(url); continue; }
      platformImageIds.push(pathname);
      if (task.sourceResourceId && padIdSet.has(task.sourceResourceId)) {
        firstListingPads.push({
          color: colorLabel,
          resourceId: task.sourceResourceId,
          platformImageId: pathname,
        });
      }
    }
    if (platformImageIds.length) {
      firstListingGalleries.push({ color: colorLabel, platformImageIds, ...(restoreUrls.length ? { restoreUrls } : {}) });
    }
  }

  return { firstListingPads, firstListingGalleries };
}

function buildSaleAttributeObject(axis: ParsedVariantAxis, value: ParsedVariantValue): Record<string, unknown> {
  const attributeId = finiteNumber(axis.platformAttributeId) ?? axis.platformAttributeId;
  const numericValueId = finiteNumber(value.platformValueId);
  const isCustom = value.platformValueSource === "custom" || numericValueId === undefined;
  if (isCustom) {
    return {
      attribute_id: attributeId,
      custom_attribute_value: value.platformValueLabel || value.sourceLabel || value.valueId,
    };
  }
  return {
    attribute_id: attributeId,
    attribute_value_id: numericValueId,
  };
}

export function buildSheinPublishPayload(input: {
  categoryId: string;
  productTypeId: number;
  content: unknown;
  uploadedUrls: Map<string, string>;
  warehouseCode?: string;
  productCodeFallback?: string;
  attributeOptionsById?: ReadonlyMap<number, ReadonlySet<string>>;
}): { payload?: Record<string, unknown>; mismatches: string[] } {
  const mismatches: string[] = [];
  const record = asRecord(input.content);
  const title = clean(asRecord(record.title).value);
  const description = clean(asRecord(record.description).value);
  const productCode = clean(asRecord(record.productCode).value || input.productCodeFallback);
  if (!title) mismatches.push("title");
  if (!description) mismatches.push("description");
  if (!productCode) mismatches.push("productCode");

  const { colorAxis, sizeAxis } = parseVariantAxes(input.content);
  if (!colorAxis || !colorAxis.platformAttributeId) {
    mismatches.push("variant-axis:color");
  }
  const enabledSkus = parseEnabledSkus(input.content);
  if (!enabledSkus.length) {
    mismatches.push("sku-matrix");
  }

  const dynamicFields = asRecord(record.dynamicFields);
  let brandCode = "";
  const productAttributeList: Array<Record<string, unknown>> = [];
  for (const [fieldId, rawField] of Object.entries(dynamicFields)) {
    const field = asRecord(rawField);
    const rawValue = "value" in field ? field.value : rawField;
    if (rawValue === null || rawValue === undefined || rawValue === "") continue;
    if (fieldId === "brand" || rawValue === "no-brand") {
      if (fieldId === "brand" && clean(rawValue) && clean(rawValue) !== "no-brand") {
        brandCode = clean(rawValue);
      }
      continue;
    }
    const attrId = finiteNumber(fieldId);
    if (attrId === undefined) continue;
    const values = Array.isArray(rawValue) ? rawValue : [rawValue];
    for (const item of values) {
      const text = clean(item);
      if (!text || text === "no-brand") continue;
      const numericVal = finiteNumber(text);
      const allowedOptionIds = input.attributeOptionsById?.get(attrId);
      const isPresetOptionId = allowedOptionIds !== undefined
        ? allowedOptionIds.has(text) && numericVal !== undefined && numericVal > 0
        : numericVal !== undefined && Number.isSafeInteger(numericVal) && numericVal > 0 && numericVal <= 2_147_483_647;
      if (isPresetOptionId) {
        productAttributeList.push({
          attribute_id: attrId,
          attribute_value_id: numericVal,
        });
      } else {
        productAttributeList.push({
          attribute_id: attrId,
          attribute_value_id: 0,
          attribute_extra_value: text,
        });
      }
    }
  }

  const pkg = asRecord(record.package);
  const dims = asRecord(pkg.dimensionsCm);
  const weightGrams = finiteNumber(pkg.weightGrams) ?? 500;
  const length = String(finiteNumber(dims.length) ?? 25);
  const width = String(finiteNumber(dims.width) ?? 15);
  const height = String(finiteNumber(dims.height) ?? 10);

  const mediaTasks = collectPublicationMediaTasks(input.content);
  const skusByColor = new Map<string, ParsedPublicationSku[]>();
  for (const sku of enabledSkus) {
    const colorSel = colorAxis
      ? sku.selections.find((sel) => sel.axisCode === colorAxis.axisCode)?.valueId
      : sku.selections[0]?.valueId;
    const key = colorSel || "default";
    const list = skusByColor.get(key) ?? [];
    list.push(sku);
    skusByColor.set(key, list);
  }

  const skcList: Array<Record<string, unknown>> = [];
  for (const [colorValueId, colorSkus] of skusByColor.entries()) {
    const colorValue = colorAxis?.values.find((v) => v.valueId === colorValueId);
    if (!colorAxis || !colorValue) {
      mismatches.push(`variant-value:color:${colorValueId}`);
      continue;
    }
    const colorMediaTasks = mediaTasks.filter((task) => task.colorValueId === colorValueId);
    const imageInfoList: Array<Record<string, unknown>> = [];
    for (const task of colorMediaTasks) {
      if (task.restoreAfterPads) continue;
      const url = input.uploadedUrls.get(mediaUploadKey(task))
        ?? input.uploadedUrls.get(task.assetRef)
        ?? (/^https?:\/\//i.test(task.assetRef) ? task.assetRef : "");
      if (!url) {
        mismatches.push(`media:${colorValueId}:${basename(task.assetRef)}`);
        continue;
      }
      imageInfoList.push({
        image_sort: imageInfoList.length + 1,
        image_type: task.imageType,
        image_url: url,
      });
    }
    if (!imageInfoList.some((img) => img.image_type === 1)) {
      mismatches.push(`media-main:${colorValueId}`);
    }

    const skuList: Array<Record<string, unknown>> = [];
    for (const sku of colorSkus) {
      if (!sku.storeSku) {
        mismatches.push("sku:empty");
        continue;
      }
      if (!Number.isFinite(sku.priceAmount) || sku.priceAmount <= 0) {
        mismatches.push(`price:${sku.storeSku}`);
        continue;
      }
      if (!Number.isFinite(sku.inventory) || sku.inventory < 0) {
        mismatches.push(`inventory:${sku.storeSku}`);
        continue;
      }
      const saleAttributeList: Array<Record<string, unknown>> = [];
      if (sizeAxis && sizeAxis.platformAttributeId) {
        const sizeSel = sku.selections.find((sel) => sel.axisCode === sizeAxis.axisCode)?.valueId;
        const sizeValue = sizeSel ? sizeAxis.values.find((v) => v.valueId === sizeSel) : undefined;
        if (!sizeValue) {
          mismatches.push(`variant-value:${sizeAxis.axisCode}:${sizeSel || "missing"}`);
          continue;
        }
        saleAttributeList.push(buildSaleAttributeObject(sizeAxis, sizeValue));
      }
      skuList.push({
        sku_code: "",
        supplier_sku: sku.storeSku,
        mall_state: 1,
        stop_purchase: 1,
        sale_attribute_list: saleAttributeList,
        cost_info: {
          cost_price: sku.priceAmount.toFixed(2),
          currency: sku.currency,
        },
        weight: weightGrams,
        length,
        width,
        height,
        stock_info_list: [{
          inventory_num: Math.max(0, Math.trunc(sku.inventory)),
          ...(input.warehouseCode ? { supplier_warehouse_id: input.warehouseCode } : {}),
        }],
      });
    }

    skcList.push({
      skc_name: "",
      supplier_code: productCode,
      shelf_way: "1",
      sale_attribute: buildSaleAttributeObject(colorAxis, colorValue),
      image_info: { image_info_list: imageInfoList },
      sku_list: skuList,
    });
  }

  if (mismatches.length) {
    return { mismatches: [...new Set(mismatches)] };
  }

  const numericCategoryId = finiteNumber(input.categoryId);
  return {
    mismatches: [],
    payload: {
      category_id: numericCategoryId !== undefined ? numericCategoryId : input.categoryId,
      product_type_id: input.productTypeId,
      brand_code: brandCode,
      supplier_code: productCode,
      multi_language_name_list: [{ language: "en", name: title }],
      multi_language_desc_list: [{ language: "en", name: description }],
      site_list: [{ main_site: "shein", sub_site_list: ["shein-us"] }],
      product_attribute_list: productAttributeList,
      skc_list: skcList,
    },
  };
}
