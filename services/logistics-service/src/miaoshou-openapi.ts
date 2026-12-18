import { createHmac } from "node:crypto";
import type {
  LogisticsAutomation,
  MiaoshouSourceMode,
  ProcurementLogistics,
  ProcurementLogisticsClient,
  ProcurementLogisticsTarget,
} from "./logistics-types.js";

const DEFAULT_BASE_URL = "https://openapi-erp.91miaoshou.com";
const DEFAULT_PACKAGE_LIST_PATH = "/open/v1/order/package/fetch/search_package_list";
const DEFAULT_PURCHASE_SEARCH_PATH = "/open/v1/order/purchase_order/purchase_record/search_list";
const DEFAULT_PACKAGE_PAGE_SIZE = 200;
const DEFAULT_PURCHASE_PAGE_SIZE = 500;
const DEFAULT_MAX_PACKAGE_PAGES = 50;
const DEFAULT_MAX_PURCHASE_SCAN_PAGES = 6;
const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_REQUEST_PACING_MS = 650;
const DEFAULT_RATE_LIMIT_RETRY_MS = 1_100;
const DEFAULT_MAX_RETRIES = 4;
const INVALID_PLACEHOLDERS = new Set(["-", "--", "暂无", "未知", "待发货", "无", "null", "undefined"]);

export interface MiaoshouOpenApiConfig {
  baseUrl: string;
  appKey: string;
  appSecret: string;
  packageListPath?: string;
  orderQueryPath?: string;
  packagePageSize?: number;
  purchasePageSize?: number;
  maxPages?: number;
  maxPurchaseScanPages?: number;
  timeoutMs?: number;
  requestPacingMs?: number;
  rateLimitRetryMs?: number;
}

export interface CreateMiaoshouOpenApiOptions {
  fetchImpl?: typeof fetch | undefined;
  now?: (() => Date) | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
}

export class MiaoshouOpenApiError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "MiaoshouOpenApiError";
  }
}

export function resolveMiaoshouSourceMode(
  rawMode: string | undefined = process.env.MIAOSHOU_SOURCE_MODE,
): MiaoshouSourceMode {
  const normalized = rawMode?.trim().toLowerCase();
  if (normalized === "openapi" || normalized === "browser" || normalized === "auto") {
    return normalized;
  }
  return "auto";
}

export function createMiaoshouOpenApiConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): MiaoshouOpenApiConfig | undefined {
  const appKey = env.MIAOSHOU_OPENAPI_APP_KEY?.trim();
  const appSecret = env.MIAOSHOU_OPENAPI_APP_SECRET?.trim();
  if (!appKey || !appSecret) return undefined;
  return {
    baseUrl: (env.MIAOSHOU_OPENAPI_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, ""),
    appKey,
    appSecret,
    packageListPath: env.MIAOSHOU_OPENAPI_PACKAGE_LIST_PATH?.trim() || DEFAULT_PACKAGE_LIST_PATH,
    orderQueryPath: env.MIAOSHOU_OPENAPI_ORDER_QUERY_PATH?.trim() || DEFAULT_PURCHASE_SEARCH_PATH,
    timeoutMs: parsePositiveInt(env.MIAOSHOU_OPENAPI_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
  };
}

/**
 * Computes the verified Miaoshou OpenAPI signature:
 * `HmacSHA256(appSecret, appSecret + path + timestamp + appKey + bodyJson + appSecret)`.
 */
export function signMiaoshouOpenApiRequest(input: {
  appKey: string;
  appSecret: string;
  path: string;
  timestampSec: number;
  bodyText: string;
}): string {
  const canonical = `${input.appSecret}${input.path}${input.timestampSec}${input.appKey}${input.bodyText}${input.appSecret}`;
  return createHmac("sha256", input.appSecret).update(canonical, "utf8").digest("hex").toLowerCase();
}

export function createMiaoshouOpenApiClient(
  config: MiaoshouOpenApiConfig,
  options: CreateMiaoshouOpenApiOptions = {},
): ProcurementLogisticsClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? defaultSleep;
  const baseUrl = config.baseUrl.replace(/\/+$/, "");
  const packageListPath = ensureLeadingSlash(config.packageListPath ?? DEFAULT_PACKAGE_LIST_PATH);
  const purchaseSearchPath = ensureLeadingSlash(config.orderQueryPath ?? DEFAULT_PURCHASE_SEARCH_PATH);
  const packagePageSize = config.packagePageSize ?? DEFAULT_PACKAGE_PAGE_SIZE;
  const purchasePageSize = config.purchasePageSize ?? DEFAULT_PURCHASE_PAGE_SIZE;
  const maxPackagePages = config.maxPages ?? DEFAULT_MAX_PACKAGE_PAGES;
  const maxPurchaseScanPages = config.maxPurchaseScanPages ?? DEFAULT_MAX_PURCHASE_SCAN_PAGES;
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const requestPacingMs = config.requestPacingMs ?? DEFAULT_REQUEST_PACING_MS;
  const rateLimitRetryMs = config.rateLimitRetryMs ?? DEFAULT_RATE_LIMIT_RETRY_MS;
  let lastRequestAtMs = 0;

  async function postOpenApi(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const bodyText = JSON.stringify(body);
    for (let attempt = 1; attempt <= DEFAULT_MAX_RETRIES + 1; attempt += 1) {
      if (requestPacingMs > 0 && lastRequestAtMs > 0) {
        const elapsed = Date.now() - lastRequestAtMs;
        if (elapsed < requestPacingMs) {
          await sleep(requestPacingMs - elapsed);
        }
      }
      lastRequestAtMs = Date.now();

      const timestampSec = Math.floor(now().getTime() / 1000);
      const sign = signMiaoshouOpenApiRequest({
        appKey: config.appKey,
        appSecret: config.appSecret,
        path,
        timestampSec,
        bodyText,
      });

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response: Response;
      try {
        response = await fetchImpl(`${baseUrl}${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-app-key": config.appKey,
            "x-timestamp": String(timestampSec),
            "x-sign": sign,
          },
          body: bodyText,
          signal: controller.signal,
        });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new MiaoshouOpenApiError(`调用妙手开放平台接口失败：${detail}`, "network_error");
      } finally {
        clearTimeout(timer);
      }

      const rawText = await response.text();
      let payload: Record<string, unknown> | undefined;
      try {
        payload = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        payload = undefined;
      }

      const apiCode = stringValue(payload?.code);
      const apiResult = stringValue(payload?.result);
      const apiMessage = stringValue(payload?.message) || stringValue(payload?.reason) || stringValue(payload?.msg);
      const isRateLimited = response.status === 429 || /RateLimit/i.test(apiCode);

      if (isRateLimited && attempt <= DEFAULT_MAX_RETRIES) {
        await sleep(rateLimitRetryMs * attempt);
        continue;
      }

      if (!response.ok) {
        throw new MiaoshouOpenApiError(
          `妙手开放平台返回 HTTP ${response.status}（${apiCode || response.status}）：${apiMessage || rawText.slice(0, 200) || "请求失败"}`,
          apiCode || String(response.status),
          response.status,
        );
      }

      if (!payload) {
        throw new MiaoshouOpenApiError("妙手开放平台返回了非 JSON 响应。", "invalid_json", response.status);
      }

      const isExplicitFail = apiResult === "fail" || payload.success === false;
      const isSuccessCode =
        apiCode === "" ||
        apiCode === "success" ||
        apiCode === "0" ||
        apiCode === "200";
      if (isExplicitFail || !isSuccessCode) {
        throw new MiaoshouOpenApiError(
          `妙手开放平台接口错误（${apiCode || "api_error"}）：${apiMessage || "接口返回失败状态"}`,
          apiCode || "api_error",
          response.status,
        );
      }

      return payload;
    }

    throw new MiaoshouOpenApiError("妙手开放平台请求触发限流且重试次数已耗尽。", "rate_limit");
  }

  async function queryPurchaseRecordsByTargets(
    targets: ProcurementLogisticsTarget[],
  ): Promise<Map<string, ProcurementLogistics>> {
    const uniqueTargets = deduplicateTargets(targets);
    const result = new Map<string, ProcurementLogistics>();
    if (uniqueTargets.length === 0) return result;

    const remainingOrderNos = new Set(uniqueTargets.map((item) => item.orderNo));

    if (uniqueTargets.length > 3) {
      for (let page = 1; page <= maxPurchaseScanPages; page += 1) {
        const payload = await postOpenApi(purchaseSearchPath, {
          page,
          pageSize: purchasePageSize,
        });
        const container = isRecord(payload.data) ? payload.data : payload;
        const list = firstArray(container, ["list", "records", "items", "rows"]) ?? [];
        mergePurchaseRecordsIntoMap(list, remainingOrderNos, result);
        if (remainingOrderNos.size === 0) break;
        if (list.length < purchasePageSize) break;
        const total = firstFiniteNumber(container, ["total", "totalCount", "count"]);
        if (total !== undefined && page * purchasePageSize >= total) break;
      }
    }

    for (const target of uniqueTargets) {
      if (!remainingOrderNos.has(target.orderNo)) continue;
      const payload = await postOpenApi(purchaseSearchPath, {
        page: 1,
        pageSize: 20,
        snType: "platformOrderSn",
        snValue: target.orderNo,
      });
      const container = isRecord(payload.data) ? payload.data : payload;
      const list = firstArray(container, ["list", "records", "items", "rows"]) ?? [];
      mergePurchaseRecordsIntoMap(list, new Set([target.orderNo]), result);
    }

    return result;
  }

  return {
    mode: "openapi",

    async collectPendingInbound(onProgress) {
      const pendingPackages: Array<{ orderNo: string; quantity: number }> = [];
      const seenOrders = new Set<string>();
      let totalPackages: number | undefined;
      let scannedPackages = 0;

      for (let page = 1; page <= maxPackagePages; page += 1) {
        const payload = await postOpenApi(packageListPath, {
          page,
          pageSize: packagePageSize,
          appPackageTab: "waitProcess",
        });
        const container = isRecord(payload.data) ? payload.data : payload;
        const packageList = firstArray(container, ["orderPackageList", "list", "records", "items"]) ?? [];
        const total = firstFiniteNumber(container, ["total", "totalCount", "count"]);
        if (total !== undefined) totalPackages = total;

        scannedPackages += packageList.length;
        for (const rawPkg of packageList) {
          if (!isRecord(rawPkg)) continue;
          const logisticsNo = stringValue(rawPkg.logisticsNo);
          if (logisticsNo) continue;

          const orderInfo = isRecord(rawPkg.orderInfo) ? rawPkg.orderInfo : rawPkg;
          const orderNo = firstString(orderInfo, ["platformOrderSn", "platform_order_sn", "orderNo"]);
          if (!orderNo || seenOrders.has(orderNo)) continue;
          seenOrders.add(orderNo);
          pendingPackages.push({
            orderNo,
            quantity: resolvePackageQuantity(rawPkg),
          });
        }

        await onProgress?.({
          processed: scannedPackages,
          ...(totalPackages !== undefined ? { total: totalPackages } : {}),
          summary: totalPackages !== undefined
            ? `正通过妙手 OpenAPI 扫描待处理包裹第 ${page} 页（${scannedPackages}/${totalPackages} 条，待申请运单号 ${pendingPackages.length} 单）…`
            : `正通过妙手 OpenAPI 扫描待处理包裹第 ${page} 页（已扫描 ${scannedPackages} 条）…`,
        });

        if (packageList.length < packagePageSize) break;
        if (totalPackages !== undefined && scannedPackages >= totalPackages) break;
        if (page === maxPackagePages) {
          throw new MiaoshouOpenApiError(`妙手 OpenAPI 包裹分页超过 ${maxPackagePages} 页，已停止。`, "pagination_limit");
        }
      }

      if (pendingPackages.length === 0) return [];

      await onProgress?.({
        processed: scannedPackages,
        ...(totalPackages !== undefined ? { total: totalPackages } : {}),
        summary: `正通过妙手 OpenAPI 查询 ${pendingPackages.length} 单待申请运单号的采购物流记录…`,
      });

      const purchaseByOrder = await queryPurchaseRecordsByTargets(
        pendingPackages.map((item) => ({ orderNo: item.orderNo })),
      );

      const results: ProcurementLogistics[] = [];
      for (const pkg of pendingPackages) {
        const purchase = purchaseByOrder.get(pkg.orderNo);
        if (!purchase || purchase.purchaseNos.length === 0) continue;
        results.push({
          ...purchase,
          quantity: pkg.quantity > 0 ? pkg.quantity : purchase.quantity,
        });
      }
      return results;
    },

    queryByOrders(targets) {
      return queryPurchaseRecordsByTargets(targets);
    },
  };
}

export function createProcurementLogisticsClient(options: {
  mode?: MiaoshouSourceMode | undefined;
  openApiConfig?: MiaoshouOpenApiConfig | undefined;
  automation: LogisticsAutomation;
  fetchImpl?: typeof fetch | undefined;
  now?: (() => Date) | undefined;
}): ProcurementLogisticsClient {
  const mode = options.mode ?? resolveMiaoshouSourceMode();
  if (mode === "openapi" && !options.openApiConfig) {
    throw new MiaoshouOpenApiError(
      "已指定 MIAOSHOU_SOURCE_MODE=openapi，但未配置 MIAOSHOU_OPENAPI_APP_KEY 与 MIAOSHOU_OPENAPI_APP_SECRET。",
      "missing_openapi_config",
    );
  }
  if ((mode === "openapi" || mode === "auto") && options.openApiConfig) {
    return createMiaoshouOpenApiClient(options.openApiConfig, {
      fetchImpl: options.fetchImpl,
      now: options.now,
    });
  }
  return {
    mode: "browser",
    collectPendingInbound(onProgress) {
      return options.automation.collectMiaoshou(onProgress);
    },
    async queryByOrders(targets) {
      const targetOrderNos = new Set(targets.map((target) => target.orderNo));
      const rows = await options.automation.collectMiaoshou();
      const matched = new Map<string, ProcurementLogistics>();
      for (const row of rows) {
        if (targetOrderNos.has(row.orderNo)) {
          matched.set(row.orderNo, row);
        }
      }
      return matched;
    },
  };
}

function mergePurchaseRecordsIntoMap(
  rawList: unknown[],
  filterOrderNos: Set<string>,
  targetMap: Map<string, ProcurementLogistics>,
): void {
  for (const item of rawList) {
    if (!isRecord(item)) continue;
    const purchaseOrderSn = firstString(item, [
      "purchaseOrderSn",
      "purchase_order_sn",
      "purchaseOrderNo",
      "purchaseNo",
    ]);

    const packages = firstArray(item, ["purchaseOrderPackages", "purchasePackages", "packages"]) ?? [];
    const logisticsCandidates: Array<{ carrier: string; tracking: string }> = [];
    for (const pkg of packages) {
      if (!isRecord(pkg)) continue;
      const carrier = cleanCarrierName(firstString(pkg, [
        "logisticsName",
        "expressName",
        "carrier",
        "logisticsCompany",
      ]));
      const tracking = cleanLogisticsValue(firstString(pkg, [
        "waybillCode",
        "trackingNo",
        "expressNo",
        "logisticsNo",
      ]));
      if (carrier || tracking) {
        logisticsCandidates.push({ carrier, tracking });
      }
    }
    const topCarrier = cleanCarrierName(firstString(item, [
      "logisticsName",
      "purchaseLogisticsName",
      "expressName",
      "carrier",
    ]));
    const topTracking = cleanLogisticsValue(firstString(item, [
      "waybillCode",
      "purchaseTrackingNo",
      "trackingNo",
      "expressNo",
    ]));
    if (topCarrier || topTracking) {
      logisticsCandidates.push({ carrier: topCarrier, tracking: topTracking });
    }
    const completeCandidate = logisticsCandidates.find((c) => c.carrier && c.tracking);
    const trackingOnly = logisticsCandidates.find((c) => c.tracking)?.tracking ?? "";
    const carrierOnly = logisticsCandidates.find((c) => c.carrier)?.carrier ?? "";

    const opList = firstArray(item, ["opOrderPackageList", "orderPackages"]) ?? [];
    const matchedOrderEntries: Array<{ orderNo: string; quantity: number }> = [];
    for (const op of opList) {
      if (!isRecord(op)) continue;
      const relateStatus = stringValue(op.relateStatus);
      if (relateStatus && relateStatus !== "normal") continue;
      const orderNo = firstString(op, ["platformOrderSn", "platform_order_sn", "orderNo"]);
      if (!orderNo || !filterOrderNos.has(orderNo)) continue;
      matchedOrderEntries.push({
        orderNo,
        quantity: resolvePackageQuantity(op),
      });
    }

    // Fallback for simplified/flat payloads without opOrderPackageList.
    if (matchedOrderEntries.length === 0) {
      const directOrderNo = firstString(item, ["platformOrderSn", "platform_order_sn", "orderNo"]);
      if (directOrderNo && filterOrderNos.has(directOrderNo)) {
        matchedOrderEntries.push({
          orderNo: directOrderNo,
          quantity: resolvePackageQuantity(item),
        });
      }
    }

    for (const entry of matchedOrderEntries) {
      const existing = targetMap.get(entry.orderNo);
      const purchaseNos = new Set<string>(existing?.purchaseNos ?? []);
      if (purchaseOrderSn) purchaseNos.add(purchaseOrderSn);
      const purchaseList = [...purchaseNos];

      const existingHasReal = Boolean(existing && existing.carrier !== "xxx" && existing.tracking);
      const candidateCarrier = completeCandidate?.carrier || (trackingOnly && carrierOnly ? carrierOnly : "");
      const candidateTracking = completeCandidate?.tracking || trackingOnly;

      const carrier = existingHasReal
        ? existing!.carrier
        : (candidateCarrier && candidateTracking ? candidateCarrier : "xxx");
      const tracking = existingHasReal
        ? existing!.tracking
        : (candidateCarrier && candidateTracking ? candidateTracking : (purchaseList[0] || ""));

      targetMap.set(entry.orderNo, {
        orderNo: entry.orderNo,
        purchaseNos: purchaseList,
        quantity: existing?.quantity ?? entry.quantity,
        carrier,
        tracking,
      });
      filterOrderNos.delete(entry.orderNo);
    }
  }
}

export function cleanCarrierName(raw: string): string {
  const cleaned = cleanLogisticsValue(raw);
  if (!cleaned) return "";
  return cleaned.replace(/\s*[（(][A-Za-z0-9_-]{2,12}[）)]\s*$/g, "").trim() || cleaned;
}

function resolvePackageQuantity(item: Record<string, unknown>): number {
  const direct = firstFiniteNumber(item, ["quantity", "goodsNum", "totalNum", "totalQuantity"]);
  if (direct !== undefined && Number.isInteger(direct) && direct > 0) return direct;
  const items = firstArray(item, ["purchaseItems", "goodsList", "items", "skuList", "orderItems"]);
  if (items) {
    const sum = items.reduce<number>((acc, entry) => {
      if (!isRecord(entry)) return acc;
      const qty = firstFiniteNumber(entry, ["quantity", "goodsNum", "num"]);
      return qty !== undefined && Number.isFinite(qty) && qty > 0 ? acc + qty : acc;
    }, 0);
    if (sum > 0) return Math.round(sum);
  }
  return 1;
}

function cleanLogisticsValue(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || INVALID_PLACEHOLDERS.has(trimmed)) return "";
  return trimmed;
}

function deduplicateTargets(targets: ProcurementLogisticsTarget[]): ProcurementLogisticsTarget[] {
  const seen = new Map<string, ProcurementLogisticsTarget>();
  for (const target of targets) {
    const orderNo = target.orderNo.trim();
    if (!orderNo) continue;
    const existing = seen.get(orderNo);
    const purchaseOrderNo = target.purchaseOrderNo?.trim() || existing?.purchaseOrderNo;
    seen.set(orderNo, {
      orderNo,
      ...(purchaseOrderNo ? { purchaseOrderNo } : {}),
    });
  }
  return [...seen.values()];
}

function ensureLeadingSlash(path: string): string {
  return path.startsWith("/") ? path : `/${path}`;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function firstString(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = stringValue(record[key]);
    if (value) return value;
  }
  return "";
}

function firstArray(record: Record<string, unknown>, keys: string[]): unknown[] | undefined {
  for (const key of keys) {
    if (Array.isArray(record[key])) return record[key] as unknown[];
  }
  return undefined;
}

function firstFiniteNumber(record: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const raw = record[key];
    if (typeof raw === "number" && Number.isFinite(raw)) return raw;
    if (typeof raw === "string" && raw.trim() !== "") {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return undefined;
}
