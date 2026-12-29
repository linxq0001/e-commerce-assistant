import type { AlibabaSizeConfig, AlibabaSupplierMatch } from "../selection/ports.js";
import {
  createMiaoshouOpenApiConfigFromEnv,
  MiaoshouOpenApiError,
  signMiaoshouOpenApiRequest,
  type MiaoshouOpenApiConfig,
} from "../logistics/miaoshou-openapi.js";
import { inspectImage } from "./media-helpers.js";
import {
  extractPackageParameters,
  packageDimensionsFrom,
  type PackageParameters,
} from "./package-parameters.js";
import { original1688ImageUrl } from "./parsers/document-parser.js";
import { inferStandardCategory } from "./standard-categories.js";
import type { CapturedMediaCandidate, CapturedProduct } from "./types.js";
import { normalizeSourceUrl } from "./url.js";

const DEFAULT_BASE_URL = "https://openapi-erp.91miaoshou.com";
const FETCH_ITEM_PATH =
  "/open/v1/product/common_collect_box/common_collect_box/fetch_item";
const GET_DETAIL_PATH =
  "/open/v1/product/common_collect_box/common_collect_box/get_common_collect_box_detail";
const BATCH_DELETE_PATH =
  "/open/v1/product/common_collect_box/common_collect_box/batch_delete_common_collect_box_detail";

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_REQUEST_PACING_MS = 1_150;
const DEFAULT_RATE_LIMIT_RETRY_MS = 1_500;
const DEFAULT_MAX_RATE_LIMIT_RETRIES = 4;
const DEFAULT_POLL_INTERVAL_MS = 3_000;
const DEFAULT_MAX_POLL_ATTEMPTS = 40;
const DEFAULT_BATCH_CHUNK_SIZE = 20;
const DEFAULT_IMAGE_TIMEOUT_MS = 15_000;
const DEFAULT_IMAGE_CONCURRENCY = 4;
const MAX_MAIN_GALLERY_IMAGES = 12;
const MAX_DETAIL_IMAGES = 15;
const DEFAULT_CORE_SHOE_SIZES = ["35", "36", "37", "38", "39", "40", "41", "42"] as const;

export const MIAOSHOU_1688_PARSER_VERSION = "miaoshou-openapi-1688-v1";

export type Miaoshou1688SourceMode = "openapi" | "browser" | "auto";

export interface MiaoshouCommonCollectBoxAttr {
  name?: string | null;
  value?: string | null;
}

export interface MiaoshouCommonCollectBoxOption {
  name?: string | null;
  imgUrl?: string | null;
  imgUrls?: string[] | null;
}

export interface MiaoshouCommonCollectBoxSku {
  itemNum?: string | null;
  price?: number | string | null;
  oriPrice?: number | string | null;
  stock?: number | string | null;
  oriStock?: number | string | null;
  weight?: number | string | null;
  packageLength?: number | string | null;
  packageWidth?: number | string | null;
  packageHeight?: number | string | null;
}

export interface MiaoshouCommonCollectBoxSource {
  sourceItemId?: string | null;
  source?: string | null;
  sourceSite?: string | null;
  sourceItemUrl?: string | null;
}

export interface MiaoshouCommonCollectBoxDetail {
  commonCollectBoxDetailId?: number | string;
  title?: string | null;
  itemNum?: string | null;
  notesText?: string | null;
  notes?: string | null;
  cateList?: string[] | null;
  sourceAttrs?: MiaoshouCommonCollectBoxAttr[] | null;
  price?: number | string | null;
  stock?: number | string | null;
  imgUrls?: string[] | null;
  colorMap?: Record<string, MiaoshouCommonCollectBoxOption> | null;
  sizeMap?: Record<string, MiaoshouCommonCollectBoxOption> | null;
  skuMap?: Record<string, MiaoshouCommonCollectBoxSku> | null;
  weight?: number | string | null;
  packageLength?: number | string | null;
  packageWidth?: number | string | null;
  packageHeight?: number | string | null;
  colorPropName?: string | null;
  sizePropName?: string | null;
  saleProp3Name?: string | null;
  saleProp3Map?:
    | Record<string, MiaoshouCommonCollectBoxOption>
    | MiaoshouCommonCollectBoxOption[]
    | null;
  mainImgVideoUrl?: string | null;
  sourceMataInfo?: {
    source?: string | null;
    oriItemNum?: string | null;
    price?: number | string | null;
  } | null;
  sourceList?: MiaoshouCommonCollectBoxSource[] | null;
  cid?: string | number | null;
}

export interface Miaoshou1688ClientOptions {
  fetchImpl?: typeof fetch;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  requestPacingMs?: number;
  rateLimitRetryMs?: number;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
  onCleanupError?: (detailId: number, error: unknown) => void;
}

export interface Miaoshou1688FetchResult {
  detailId: number;
  offerId: string;
  canonicalUrl: string;
  detail: MiaoshouCommonCollectBoxDetail;
  cleanedUp: boolean;
}

export interface Miaoshou1688BatchItemOutcome {
  input: string;
  offerId?: string;
  result?: Miaoshou1688FetchResult;
  error?: Error;
}

export interface Miaoshou1688BatchOptions {
  chunkSize?: number;
  onItemSettled?: (outcome: Miaoshou1688BatchItemOutcome, index: number) => Promise<void> | void;
}

export interface Miaoshou1688Client {
  fetch1688Detail(urlOrOfferId: string): Promise<Miaoshou1688FetchResult>;
  fetch1688DetailsBatch?(
    urlsOrOfferIds: readonly string[],
    options?: Miaoshou1688BatchOptions,
  ): Promise<Miaoshou1688BatchItemOutcome[]>;
}

export function resolveMiaoshou1688SourceMode(
  rawMode: string | undefined = process.env.MIAOSHOU_1688_SOURCE_MODE,
): Miaoshou1688SourceMode {
  const normalized = rawMode?.trim().toLowerCase();
  if (normalized === "openapi" || normalized === "browser" || normalized === "auto") {
    return normalized;
  }
  return "auto";
}

export function resolveMiaoshou1688OpenApiConfig(
  explicitConfig?: MiaoshouOpenApiConfig,
  env: Record<string, string | undefined> = process.env,
): MiaoshouOpenApiConfig | undefined {
  if (explicitConfig) return explicitConfig;
  const isTestEnv = Boolean(env.VITEST) || env.NODE_ENV === "test";
  if (isTestEnv && !env.MIAOSHOU_1688_SOURCE_MODE?.trim()) {
    return undefined;
  }
  return createMiaoshouOpenApiConfigFromEnv(env);
}

export function extract1688OfferId(urlOrOfferId: string): string | undefined {
  const trimmed = urlOrOfferId.trim();
  if (/^\d{6,20}$/.test(trimmed)) return trimmed;
  const normalized = normalizeSourceUrl(trimmed, "detail");
  if (normalized?.platform === "1688" && normalized.productId) {
    return normalized.productId;
  }
  const match = /\/offer\/(\d{6,20})\.html/i.exec(trimmed) ?? /[?&]offerId=(\d{6,20})/i.exec(trimmed);
  return match?.[1];
}

export function build1688CanonicalUrl(urlOrOfferId: string): {
  offerId?: string;
  collectLink: string;
  canonicalUrl: string;
} {
  const offerId = extract1688OfferId(urlOrOfferId);
  if (offerId) {
    const canonicalUrl = `https://detail.1688.com/offer/${offerId}.html`;
    return { offerId, collectLink: canonicalUrl, canonicalUrl };
  }
  const trimmed = urlOrOfferId.trim();
  return { collectLink: trimmed, canonicalUrl: trimmed };
}

export function createMiaoshou1688Client(
  config: MiaoshouOpenApiConfig,
  options: Miaoshou1688ClientOptions = {},
): Miaoshou1688Client {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? defaultSleep;
  const baseUrl = (config.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const requestPacingMs = options.requestPacingMs ?? DEFAULT_REQUEST_PACING_MS;
  const rateLimitRetryMs = options.rateLimitRetryMs ?? DEFAULT_RATE_LIMIT_RETRY_MS;
  const pollIntervalMs =
    options.pollIntervalMs
    ?? parsePositiveInt(process.env.MIAOSHOU_1688_POLL_INTERVAL_MS)
    ?? DEFAULT_POLL_INTERVAL_MS;
  const maxPollAttempts =
    options.maxPollAttempts
    ?? parsePositiveInt(process.env.MIAOSHOU_1688_MAX_POLL_ATTEMPTS)
    ?? DEFAULT_MAX_POLL_ATTEMPTS;

  let lastRequestAtMs = 0;
  let requestChain: Promise<unknown> = Promise.resolve();

  function enqueueSerialized<T>(task: () => Promise<T>): Promise<T> {
    const run = requestChain.then(task, task);
    requestChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function postOpenApi(
    path: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return await enqueueSerialized(async () => {
      const bodyText = JSON.stringify(body);
      for (let attempt = 1; attempt <= DEFAULT_MAX_RATE_LIMIT_RETRIES + 1; attempt += 1) {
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
          throw new MiaoshouOpenApiError(
            `调用妙手 1688 采集接口失败：${detail}`,
            "network_error",
          );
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
        const apiMessage =
          stringValue(payload?.message)
          || stringValue(payload?.reason)
          || stringValue(payload?.msg);
        const isRateLimited = response.status === 429 || /RateLimit/i.test(apiCode);

        if (isRateLimited && attempt <= DEFAULT_MAX_RATE_LIMIT_RETRIES) {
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
          throw new MiaoshouOpenApiError(
            "妙手开放平台返回了非 JSON 响应。",
            "invalid_json",
            response.status,
          );
        }

        return payload;
      }

      throw new MiaoshouOpenApiError(
        "妙手开放平台请求触发限流且重试次数已耗尽。",
        "rate_limit",
      );
    });
  }

  return {
    async fetch1688Detail(urlOrOfferId: string): Promise<Miaoshou1688FetchResult> {
      const target = build1688CanonicalUrl(urlOrOfferId);
      const submitPayload = await postOpenApi(FETCH_ITEM_PATH, {
        collectLinks: [target.collectLink],
      });
      assertSuccessPayload(submitPayload, "提交 1688 采集任务失败");

      const submitData = asRecord(submitPayload.data);
      const idMap = asRecord(submitData?.sourceItemIdAndDetailIdMap);
      const mappedEntry = idMap ? Object.entries(idMap)[0] : undefined;
      const detailId = parsePositiveInt(
        mappedEntry?.[1] ?? submitData?.commonCollectBoxDetailId,
      );
      if (!detailId) {
        throw new MiaoshouOpenApiError(
          "妙手采集接口未返回有效的 commonCollectBoxDetailId。",
          "missing_detail_id",
        );
      }

      let fetchResult: Miaoshou1688FetchResult | undefined;
      try {
        for (let attempt = 1; attempt <= maxPollAttempts; attempt += 1) {
          if (attempt > 1 || pollIntervalMs > 0) {
            await sleep(pollIntervalMs);
          }

          const detailPayload = await postOpenApi(GET_DETAIL_PATH, {
            commonCollectBoxDetailId: detailId,
          });
          const resultFlag = stringValue(detailPayload.result);
          const apiCode = stringValue(detailPayload.code);
          const apiMessage =
            stringValue(detailPayload.message)
            || stringValue(detailPayload.reason)
            || stringValue(detailPayload.msg);

          if (resultFlag === "success" || apiCode === "success" || apiCode === "0") {
            const data = asRecord(detailPayload.data);
            const editDetail = asRecord(data?.editCommonCollectBoxDetail) as
              | MiaoshouCommonCollectBoxDetail
              | undefined;
            if (!editDetail) {
              throw new MiaoshouOpenApiError(
                "妙手采集详情接口未返回 editCommonCollectBoxDetail。",
                "missing_detail_body",
              );
            }
            const resolvedOfferId =
              target.offerId
              ?? mappedEntry?.[0]
              ?? stringValue(editDetail.sourceList?.[0]?.sourceItemId)
              ?? String(detailId);
            const resolvedCanonicalUrl = /^\d{6,20}$/.test(resolvedOfferId)
              ? `https://detail.1688.com/offer/${resolvedOfferId}.html`
              : target.canonicalUrl;

            fetchResult = {
              detailId,
              offerId: resolvedOfferId,
              canonicalUrl: resolvedCanonicalUrl,
              detail: editDetail,
              cleanedUp: false,
            };
            return fetchResult;
          }

          if (isCollectProcessingMessage(apiMessage)) {
            continue;
          }

          throw new MiaoshouOpenApiError(
            `妙手采集 1688 商品详情失败（${apiCode || "api_error"}）：${apiMessage || "未知错误"}`,
            apiCode || "api_error",
          );
        }

        throw new MiaoshouOpenApiError(
          `妙手采集 1688 商品超时（detailId=${detailId}，已轮询 ${maxPollAttempts} 次）。`,
          "collect_timeout",
        );
      } finally {
        try {
          const deletePayload = await postOpenApi(BATCH_DELETE_PATH, {
            commonCollectBoxDetailIds: [detailId],
          });
          if (fetchResult) {
            fetchResult.cleanedUp = stringValue(deletePayload.result) === "success";
          }
        } catch (cleanupError) {
          options.onCleanupError?.(detailId, cleanupError);
        }
      }
    },

    async fetch1688DetailsBatch(
      urlsOrOfferIds: readonly string[],
      batchOptions: Miaoshou1688BatchOptions = {},
    ): Promise<Miaoshou1688BatchItemOutcome[]> {
      if (urlsOrOfferIds.length === 0) return [];
      const chunkSize = Math.max(1, batchOptions.chunkSize ?? DEFAULT_BATCH_CHUNK_SIZE);
      const outcomes = new Array<Miaoshou1688BatchItemOutcome>(urlsOrOfferIds.length);

      for (let chunkStart = 0; chunkStart < urlsOrOfferIds.length; chunkStart += chunkSize) {
        const chunkInputs = urlsOrOfferIds.slice(chunkStart, chunkStart + chunkSize);
        const targets = chunkInputs.map((raw, offset) => ({
          index: chunkStart + offset,
          raw,
          ...build1688CanonicalUrl(raw),
        }));

        const uniqueCollectLinks = Array.from(new Set(targets.map((t) => t.collectLink)));
        let submitPayload: Record<string, unknown>;
        try {
          submitPayload = await postOpenApi(FETCH_ITEM_PATH, {
            collectLinks: uniqueCollectLinks,
          });
          assertSuccessPayload(submitPayload, "批量提交 1688 采集任务失败");
        } catch (submitError) {
          const err =
            submitError instanceof Error ? submitError : new Error(String(submitError));
          for (const target of targets) {
            const outcome: Miaoshou1688BatchItemOutcome = {
              input: target.raw,
              ...(target.offerId ? { offerId: target.offerId } : {}),
              error: err,
            };
            outcomes[target.index] = outcome;
            await batchOptions.onItemSettled?.(outcome, target.index);
          }
          continue;
        }

        const submitData = asRecord(submitPayload.data);
        const idMap = asRecord(submitData?.sourceItemIdAndDetailIdMap) ?? {};

        interface PendingBatchEntry {
          index: number;
          raw: string;
          offerId: string;
          canonicalUrl: string;
          detailId: number;
          settled: boolean;
        }

        const pending: PendingBatchEntry[] = [];
        const allDetailIds = new Set<number>();

        for (const target of targets) {
          const mappedRaw = target.offerId ? idMap[target.offerId] : undefined;
          const detailId = parsePositiveInt(mappedRaw);
          if (!detailId) {
            const outcome: Miaoshou1688BatchItemOutcome = {
              input: target.raw,
              ...(target.offerId ? { offerId: target.offerId } : {}),
              error: new MiaoshouOpenApiError(
                `妙手批量采集未返回商品(${target.offerId ?? target.raw})对应的 commonCollectBoxDetailId。`,
                "missing_detail_id",
              ),
            };
            outcomes[target.index] = outcome;
            await batchOptions.onItemSettled?.(outcome, target.index);
            continue;
          }
          allDetailIds.add(detailId);
          pending.push({
            index: target.index,
            raw: target.raw,
            offerId: target.offerId ?? String(detailId),
            canonicalUrl: target.canonicalUrl,
            detailId,
            settled: false,
          });
        }

        try {
          for (let attempt = 1; attempt <= maxPollAttempts; attempt += 1) {
            const remaining = pending.filter((entry) => !entry.settled);
            if (remaining.length === 0) break;

            if (attempt > 1 || pollIntervalMs > 0) {
              await sleep(pollIntervalMs);
            }

            // Deduplicate polling if multiple items in chunk share the same detailId
            const polledByDetailId = new Map<
              number,
              { detail?: MiaoshouCommonCollectBoxDetail; error?: Error; processing?: boolean }
            >();

            for (const entry of remaining) {
              let polled = polledByDetailId.get(entry.detailId);
              if (!polled) {
                try {
                  const detailPayload = await postOpenApi(GET_DETAIL_PATH, {
                    commonCollectBoxDetailId: entry.detailId,
                  });
                  const resultFlag = stringValue(detailPayload.result);
                  const apiCode = stringValue(detailPayload.code);
                  const apiMessage =
                    stringValue(detailPayload.message)
                    || stringValue(detailPayload.reason)
                    || stringValue(detailPayload.msg);

                  if (resultFlag === "success" || apiCode === "success" || apiCode === "0") {
                    const data = asRecord(detailPayload.data);
                    const editDetail = asRecord(data?.editCommonCollectBoxDetail) as
                      | MiaoshouCommonCollectBoxDetail
                      | undefined;
                    if (!editDetail) {
                      polled = {
                        error: new MiaoshouOpenApiError(
                          "妙手采集详情接口未返回 editCommonCollectBoxDetail。",
                          "missing_detail_body",
                        ),
                      };
                    } else {
                      polled = { detail: editDetail };
                    }
                  } else if (isCollectProcessingMessage(apiMessage)) {
                    polled = { processing: true };
                  } else {
                    polled = {
                      error: new MiaoshouOpenApiError(
                        `妙手采集 1688 商品详情失败（${apiCode || "api_error"}）：${apiMessage || "未知错误"}`,
                        apiCode || "api_error",
                      ),
                    };
                  }
                } catch (err) {
                  polled = {
                    error: err instanceof Error ? err : new Error(String(err)),
                  };
                }
                polledByDetailId.set(entry.detailId, polled);
              }

              if (polled.processing) continue;

              entry.settled = true;
              if (polled.detail) {
                const resolvedOfferId =
                  entry.offerId
                  || stringValue(polled.detail.sourceList?.[0]?.sourceItemId)
                  || String(entry.detailId);
                const resolvedCanonicalUrl = /^\d{6,20}$/.test(resolvedOfferId)
                  ? `https://detail.1688.com/offer/${resolvedOfferId}.html`
                  : entry.canonicalUrl;
                const outcome: Miaoshou1688BatchItemOutcome = {
                  input: entry.raw,
                  offerId: resolvedOfferId,
                  result: {
                    detailId: entry.detailId,
                    offerId: resolvedOfferId,
                    canonicalUrl: resolvedCanonicalUrl,
                    detail: polled.detail,
                    cleanedUp: false,
                  },
                };
                outcomes[entry.index] = outcome;
                await batchOptions.onItemSettled?.(outcome, entry.index);
              } else {
                const outcome: Miaoshou1688BatchItemOutcome = {
                  input: entry.raw,
                  offerId: entry.offerId,
                  error: polled.error ?? new Error("妙手采集失败"),
                };
                outcomes[entry.index] = outcome;
                await batchOptions.onItemSettled?.(outcome, entry.index);
              }
            }
          }

          // Mark any remaining unsettled entries as timed out
          for (const entry of pending) {
            if (entry.settled) continue;
            entry.settled = true;
            const outcome: Miaoshou1688BatchItemOutcome = {
              input: entry.raw,
              offerId: entry.offerId,
              error: new MiaoshouOpenApiError(
                `妙手采集 1688 商品超时（detailId=${entry.detailId}，已轮询 ${maxPollAttempts} 次）。`,
                "collect_timeout",
              ),
            };
            outcomes[entry.index] = outcome;
            await batchOptions.onItemSettled?.(outcome, entry.index);
          }
        } finally {
          const detailIdsToDelete = Array.from(allDetailIds);
          if (detailIdsToDelete.length > 0) {
            try {
              const deletePayload = await postOpenApi(BATCH_DELETE_PATH, {
                commonCollectBoxDetailIds: detailIdsToDelete,
              });
              const deletedOk = stringValue(deletePayload.result) === "success";
              for (const entry of pending) {
                const result = outcomes[entry.index]?.result;
                if (result) result.cleanedUp = deletedOk;
              }
            } catch (cleanupError) {
              for (const detailId of detailIdsToDelete) {
                options.onCleanupError?.(detailId, cleanupError);
              }
            }
          }
        }
      }

      return outcomes;
    },
  };
}

export async function buildCapturedProductFromMiaoshouDetail(input: {
  submittedUrl: string;
  offerId: string;
  canonicalUrl: string;
  detail: MiaoshouCommonCollectBoxDetail;
  fetchImpl?: typeof fetch;
}): Promise<CapturedProduct> {
  const { detail, offerId, canonicalUrl } = input;
  const fetchImpl = input.fetchImpl ?? fetch;
  const titleText = stringValue(detail.title);
  if (!titleText) {
    throw new MiaoshouOpenApiError("妙手返回的 1688 商品缺少标题。", "missing_title");
  }

  const cateList = (detail.cateList ?? [])
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  const sourceCategory =
    cateList.length > 0
      ? {
          ...(detail.cid !== undefined && detail.cid !== null && String(detail.cid).trim()
            ? { id: String(detail.cid).trim() }
            : {}),
          name: cateList.at(-1)!,
          path: cateList,
        }
      : undefined;

  const attributes: CapturedProduct["attributes"] = [];
  const seenAttrNames = new Set<string>();
  for (const attr of detail.sourceAttrs ?? []) {
    const name = stringValue(attr?.name);
    const value = stringValue(attr?.value);
    if (!name || !value) continue;
    attributes.push({ name, value });
    seenAttrNames.add(name.toLowerCase());
  }
  const itemNum = stringValue(detail.itemNum) || stringValue(detail.sourceMataInfo?.oriItemNum);
  if (itemNum && !seenAttrNames.has("货号")) {
    attributes.push({ name: "货号", value: itemNum });
  }

  const standardCategoryId = inferStandardCategory({
    title: titleText,
    ...(sourceCategory ? { categoryName: sourceCategory.name, categoryPath: sourceCategory.path } : {}),
    attributes: attributes.map((a) => ({ name: a.name, value: a.value })),
  });

  // Collect image URLs: main/gallery, color SKU images, detail HTML images
  const imagePlan: Array<{
    url: string;
    role: CapturedMediaCandidate["role"];
    colorKey?: string;
  }> = [];
  const seenUrls = new Set<string>();
  const addImageUrl = (
    rawUrl: string | null | undefined,
    role: CapturedMediaCandidate["role"],
    colorKey?: string,
  ): void => {
    const normalized = normalizeImageUrl(rawUrl);
    if (!normalized) return;
    if (seenUrls.has(normalized)) {
      if (colorKey) {
        const existing = imagePlan.find((item) => item.url === normalized);
        if (existing && !existing.colorKey) existing.colorKey = colorKey;
      }
      return;
    }
    seenUrls.add(normalized);
    imagePlan.push({ url: normalized, role, ...(colorKey ? { colorKey } : {}) });
  };

  const mainImgUrls = (detail.imgUrls ?? []).slice(0, MAX_MAIN_GALLERY_IMAGES);
  mainImgUrls.forEach((url, index) => {
    addImageUrl(url, index === 0 ? "main" : "gallery");
  });

  const colorEntries = Object.entries(detail.colorMap ?? {});
  for (const [key, option] of colorEntries) {
    const optionName = stringValue(option?.name) || key.trim();
    const colorImg = option?.imgUrl || option?.imgUrls?.[0];
    if (colorImg) {
      addImageUrl(colorImg, "sku", optionName);
    }
  }

  const detailImgUrls = extractHtmlImageUrls(detail.notes ?? "").slice(0, MAX_DETAIL_IMAGES);
  for (const url of detailImgUrls) {
    addImageUrl(url, "detail");
  }

  const downloaded = await mapWithConcurrency(
    imagePlan,
    DEFAULT_IMAGE_CONCURRENCY,
    async (entry) => {
      const result = await downloadAndInspectImage(entry.url, fetchImpl);
      if (!result) return undefined;
      return {
        candidate: {
          url: entry.url,
          role: entry.role,
          width: result.width,
          height: result.height,
          mimeType: result.mimeType,
          body: result.body,
        } satisfies CapturedMediaCandidate,
        colorKey: entry.colorKey,
      };
    },
  );

  const mediaCandidates: CapturedMediaCandidate[] = [];
  const colorImageIndexByName = new Map<string, number>();
  for (const item of downloaded) {
    if (!item) continue;
    const idx = mediaCandidates.length;
    mediaCandidates.push(item.candidate);
    if (item.colorKey) {
      colorImageIndexByName.set(item.colorKey, idx);
    }
  }
  if (mediaCandidates.length === 0) {
    throw new MiaoshouOpenApiError(
      "妙手采集结果中未能下载到任何有效商品图片。",
      "media_download_failed",
    );
  }
  // Ensure the first media has role "main" if main image failed to download
  if (!mediaCandidates.some((m) => m.role === "main")) {
    mediaCandidates[0] = { ...mediaCandidates[0]!, role: "main" };
  }

  // Build variant axes and SKUs
  const axes: CapturedProduct["variants"]["axes"] = [];
  const colorValues = colorEntries
    .map(([key, option]) => stringValue(option?.name) || key.trim())
    .filter(Boolean);
  if (colorValues.length > 0) {
    axes.push({
      code: "color",
      name: stringValue(detail.colorPropName) || "颜色",
      values: colorValues.map((label) => ({ valueId: label, label })),
    });
  }

  const sizeEntries = Object.entries(detail.sizeMap ?? {});
  const sizeValues = sizeEntries
    .map(([key, option]) => stringValue(option?.name) || key.trim())
    .filter(Boolean);
  if (sizeValues.length > 0) {
    axes.push({
      code: "size",
      name: stringValue(detail.sizePropName) || "尺码",
      values: sizeValues.map((label) => ({ valueId: label, label })),
    });
  }

  const prop3Record =
    detail.saleProp3Map && !Array.isArray(detail.saleProp3Map) ? detail.saleProp3Map : undefined;
  const prop3Values = prop3Record
    ? Object.entries(prop3Record)
        .map(([key, option]) => stringValue(option?.name) || key.trim())
        .filter(Boolean)
    : [];
  if (prop3Values.length > 0) {
    axes.push({
      code: "spec3",
      name: stringValue(detail.saleProp3Name) || "规格",
      values: prop3Values.map((label) => ({ valueId: label, label })),
    });
  }

  const skuEntries = Object.entries(detail.skuMap ?? {});
  const skus: CapturedProduct["variants"]["skus"] = [];
  const priceSet = new Set<string>();

  for (let i = 0; i < skuEntries.length; i += 1) {
    const [rawKey, sku] = skuEntries[i]!;
    const tokens = rawKey
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean);

    const selections: Array<{ axisCode: string; valueId: string }> = [];
    let matchedColor: string | undefined;
    for (let axisIdx = 0; axisIdx < axes.length; axisIdx += 1) {
      const axis = axes[axisIdx]!;
      const token = tokens[axisIdx];
      if (!token) continue;
      selections.push({ axisCode: axis.code, valueId: token });
      if (axis.code === "color") matchedColor = token;
    }

    const skuPrice = parsePositiveNumber(sku?.price ?? sku?.oriPrice);
    if (skuPrice !== undefined) {
      priceSet.add(skuPrice.toFixed(2));
    }

    const stockNum = parseNonNegativeNumber(sku?.stock ?? sku?.oriStock);
    const skuPackage = buildPackageFromMiaoshouFields(
      sku?.weight,
      sku?.packageLength,
      sku?.packageWidth,
      sku?.packageHeight,
    );
    const colorMediaIdx = matchedColor ? colorImageIndexByName.get(matchedColor) : undefined;
    const sourceSkuId = stringValue(sku?.itemNum) || `${offerId}-sku-${i + 1}`;

    skus.push({
      sourceSkuId,
      enabled: stockNum === undefined ? true : stockNum > 0,
      selections,
      ...(skuPackage ? { package: skuPackage } : {}),
      ...(colorMediaIdx !== undefined ? { mediaCandidateIndexes: [colorMediaIdx] } : {}),
    });
  }

  if (skus.length === 0) {
    skus.push({
      sourceSkuId: `${offerId}-default`,
      enabled: true,
      selections: [],
    });
  }

  const basePrice = parsePositiveNumber(detail.price ?? detail.sourceMataInfo?.price);
  if (basePrice !== undefined) {
    priceSet.add(basePrice.toFixed(2));
  }

  const priceCandidates: CapturedProduct["priceCandidates"] = [...priceSet].map((amount) => ({
    amount,
    currency: "CNY",
    executable: true,
  }));

  const directPackage = buildPackageFromMiaoshouFields(
    detail.weight,
    detail.packageLength,
    detail.packageWidth,
    detail.packageHeight,
  );
  const attrPackage = extractPackageParameters(
    attributes.map((a) => ({ name: a.name, value: a.value })),
  );
  const productPackage = mergePackageParameters(directPackage, attrPackage);

  const rawEvidence = new TextEncoder().encode(JSON.stringify(detail));

  return {
    productId: offerId,
    canonicalUrl,
    title: { language: "zh-CN", text: titleText },
    ...(sourceCategory ? { sourceCategory } : {}),
    ...(standardCategoryId ? { standardCategoryId } : {}),
    attributes,
    variants: { axes, skus },
    priceCandidates,
    ...(productPackage ? { package: productPackage } : {}),
    mediaCandidates,
    rawEvidence,
    rawEvidenceKind: "json",
    rawEvidenceMimeType: "application/json; charset=utf-8",
    rawEvidenceExtension: "json",
  };
}

export function enrich1688CandidateWithMiaoshouDetail(
  candidate: AlibabaSupplierMatch,
  detail: MiaoshouCommonCollectBoxDetail,
  sizeConfig?: AlibabaSizeConfig,
): AlibabaSupplierMatch {
  const firstSku = Object.values(detail.skuMap ?? {})[0];
  const resolvedWeightKg =
    parsePositiveNumber(detail.weight)
    ?? parsePositiveNumber(firstSku?.weight)
    ?? candidate.weightKg;

  const resolvedDimensions =
    packageDimensionsFrom(
      parsePositiveNumber(detail.packageLength),
      parsePositiveNumber(detail.packageWidth),
      parsePositiveNumber(detail.packageHeight),
    )
    ?? packageDimensionsFrom(
      parsePositiveNumber(firstSku?.packageLength),
      parsePositiveNumber(firstSku?.packageWidth),
      parsePositiveNumber(firstSku?.packageHeight),
    )
    ?? candidate.packageDimensionsCm;

  const detailSizes = extractSizesFromMiaoshouDetail(detail);
  const availableSizes = detailSizes.length > 0 ? detailSizes : candidate.availableSizes;
  const targetCoreSizes =
    sizeConfig?.coreSizes && sizeConfig.coreSizes.length > 0
      ? sizeConfig.coreSizes
      : DEFAULT_CORE_SHOE_SIZES;
  const coreSizeCoverage = computeCoreSizeCoverage(availableSizes, targetCoreSizes);

  const skuPrices = Object.values(detail.skuMap ?? {})
    .map((sku) => parsePositiveNumber(sku?.price ?? sku?.oriPrice))
    .filter((p): p is number => p !== undefined);
  const detailPrice =
    skuPrices.length > 0
      ? Math.min(...skuPrices)
      : parsePositiveNumber(detail.price ?? detail.sourceMataInfo?.price);

  const cleanedWarnings = (candidate.warnings ?? []).filter(
    (warning) => !/风控|验证码|登录|captcha/i.test(warning),
  );
  const enriched: AlibabaSupplierMatch = {
    ...candidate,
    ...(detailPrice !== undefined && (!candidate.supplierPriceCny || candidate.supplierPriceCny <= 0)
      ? { supplierPriceCny: detailPrice }
      : {}),
    weightKg: resolvedWeightKg !== null && resolvedWeightKg !== undefined
      ? Number(resolvedWeightKg.toFixed(3))
      : null,
    ...(resolvedDimensions ? { packageDimensionsCm: resolvedDimensions } : {}),
    availableSizes,
    coreSizeCoverage,
    detailAuthBlocked: false,
  };
  delete enriched.authRecoveryUrl;
  if (cleanedWarnings.length > 0) {
    enriched.warnings = cleanedWarnings;
  } else {
    delete enriched.warnings;
  }
  return enriched;
}

function extractSizesFromMiaoshouDetail(detail: MiaoshouCommonCollectBoxDetail): string[] {
  const fromSizeMap = Object.entries(detail.sizeMap ?? {})
    .map(([key, option]) => stringValue(option?.name) || key.trim())
    .filter(Boolean);
  if (fromSizeMap.length > 0) return Array.from(new Set(fromSizeMap));

  if (/尺码|鞋码|码数|size/i.test(stringValue(detail.colorPropName))) {
    const fromColorMap = Object.entries(detail.colorMap ?? {})
      .map(([key, option]) => stringValue(option?.name) || key.trim())
      .filter(Boolean);
    if (fromColorMap.length > 0) return Array.from(new Set(fromColorMap));
  }

  return [];
}

function computeCoreSizeCoverage(
  availableSizes: readonly string[],
  coreSizes: readonly string[],
): { covered: number; total: number; missingSizes: string[] } {
  const normalizedAvailable = new Set(
    availableSizes.map((s) => s.trim().toUpperCase().replace(/^(?:CN|EU)/, "").replace(/码$/, "")),
  );
  const missingSizes: string[] = [];
  let covered = 0;
  for (const core of coreSizes) {
    const normCore = core.trim().toUpperCase().replace(/^(?:CN|EU)/, "").replace(/码$/, "");
    if (normalizedAvailable.has(normCore)) {
      covered += 1;
    } else {
      missingSizes.push(core);
    }
  }
  return {
    covered,
    total: coreSizes.length,
    missingSizes,
  };
}

function buildPackageFromMiaoshouFields(
  weightKgRaw: unknown,
  lengthRaw: unknown,
  widthRaw: unknown,
  heightRaw: unknown,
): PackageParameters | undefined {
  const weightKg = parsePositiveNumber(weightKgRaw);
  const weightGrams = weightKg !== undefined ? Math.round(weightKg * 1_000) : undefined;
  const dimensionsCm = packageDimensionsFrom(
    parsePositiveNumber(lengthRaw),
    parsePositiveNumber(widthRaw),
    parsePositiveNumber(heightRaw),
  );
  if (weightGrams === undefined && !dimensionsCm) return undefined;
  return {
    ...(weightGrams !== undefined ? { weightGrams } : {}),
    ...(dimensionsCm ? { dimensionsCm } : {}),
  };
}

function mergePackageParameters(
  primary: PackageParameters | undefined,
  fallback: PackageParameters | undefined,
): PackageParameters | undefined {
  if (!primary && !fallback) return undefined;
  const weightGrams = primary?.weightGrams ?? fallback?.weightGrams;
  const dimensionsCm = primary?.dimensionsCm ?? fallback?.dimensionsCm;
  if (weightGrams === undefined && !dimensionsCm) return undefined;
  return {
    ...(weightGrams !== undefined ? { weightGrams } : {}),
    ...(dimensionsCm ? { dimensionsCm } : {}),
  };
}

function normalizeImageUrl(rawUrl: string | null | undefined): string | undefined {
  if (!rawUrl || typeof rawUrl !== "string") return undefined;
  let trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("//")) trimmed = `https:${trimmed}`;
  if (!/^https?:\/\//i.test(trimmed)) return undefined;
  return original1688ImageUrl(trimmed);
}

function extractHtmlImageUrls(html: string): string[] {
  if (!html) return [];
  const urls: string[] = [];
  const regex = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    const candidate = match[1]?.trim();
    if (candidate) urls.push(candidate);
  }
  return urls;
}

async function downloadAndInspectImage(
  url: string,
  fetchImpl: typeof fetch,
): Promise<{
  body: Uint8Array;
  mimeType: CapturedMediaCandidate["mimeType"];
  width: number;
  height: number;
} | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_IMAGE_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: {
        referer: "https://detail.1688.com/",
        "user-agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
      },
      signal: controller.signal,
    });
    if (!res.ok) return undefined;
    const arrayBuffer = await res.arrayBuffer();
    const body = new Uint8Array(arrayBuffer);
    if (body.byteLength < 64) return undefined;
    const inspected = inspectImage(body);
    return { body, ...inspected };
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

function assertSuccessPayload(payload: Record<string, unknown>, contextMessage: string): void {
  const apiResult = stringValue(payload.result);
  const apiCode = stringValue(payload.code);
  const apiMessage =
    stringValue(payload.message) || stringValue(payload.reason) || stringValue(payload.msg);
  const isFail = apiResult === "fail" || payload.success === false;
  const isSuccess = apiCode === "" || apiCode === "success" || apiCode === "0" || apiCode === "200";
  if (isFail || !isSuccess) {
    throw new MiaoshouOpenApiError(
      `${contextMessage}（${apiCode || "api_error"}）：${apiMessage || "接口返回失败状态"}`,
      apiCode || "api_error",
    );
  }
}

function isCollectProcessingMessage(message: string): boolean {
  return /采集中|处理中|processing|pending/i.test(message);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function parsePositiveInt(value: unknown): number | undefined {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isInteger(num) && num > 0 ? num : undefined;
}

function parsePositiveNumber(value: unknown): number | undefined {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

function parseNonNegativeNumber(value: unknown): number | undefined {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) && num >= 0 ? num : undefined;
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  work: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await work(items[index]!, index);
      }
    }),
  );
  return results;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
