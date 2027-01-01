import type { AppDatabase } from "../../db/pool.js";
import type { SchemaDatabase } from "../../db/schema-db.js";
import { enqueueJob, getJob, type EnqueueJobInput } from "../../jobs/queue.js";
import {
  createCollectionBatch,
  getCollectionBatch,
  getCollectionBatches,
} from "../collection/store.js";
import {
  dispatchCollectionBatchWork,
  enrich1688SuppliersViaMiaoshou,
  type Miaoshou1688RuntimeOptions,
} from "../collection/miaoshou-1688-runner.js";
import type {
  SelectionPricing,
  SettlementSelectionPricingPort,
} from "../settlement/ports.js";
import { buildOrderProfitReport } from "../settlement/order-profit.js";
import {
  listForwarderReceipts,
  listOfficialOrderLines,
  listReturnCases,
} from "../settlement/store.js";
import { listStores } from "../store/stores.js";
import { SelectionRequestError } from "./errors.js";

export type SheinDiscoveryChannel = "keyword" | "new_arrivals" | "promotions" | "bestsellers";

export interface SheinSearchCompetitorItem {
  productId: string;
  goodsSn?: string;
  productRelationId?: string;
  platformCategoryId?: string;
  platformCategoryName?: string;
  canonicalUrl: string;
  title: string;
  priceUsd: number;
  retailPriceUsd?: number;
  discountPercent?: number;
  isPromotion?: boolean;
  priceSuspect?: boolean;
  channel?: SheinDiscoveryChannel;
  reviewCount: number;
  salesCount?: number | null;
  salesText?: string | null;
  listedAt?: string | null;
  mainImageUrl: string;
  imageDhash?: string | null;
  isNewArrival: boolean;
}

export interface AlibabaSupplierMatch {
  supplierName?: string;
  productId: string;
  canonicalUrl: string;
  title: string;
  mainImageUrl: string;
  supplierPriceCny: number;
  shippingCostCny: number | null;
  weightKg: number | null;
  packageDimensionsCm?: { length: number; width: number; height: number };
  moq: number | null;
  shoeVlm?: import("./auto-selection-rules.js").VlmComparisonResult;
  shoeVerification?: import("./shoe-supply.js").ShoeVerification;
  shoeSales?: ReturnType<typeof import("./shoe-supply.js").parseShoeSales>;
  salesRaw?: string;
  salesHint: string | null;
  availableSizes: string[];
  coreSizeCoverage: {
    covered: number;
    total: number;
    missingSizes: string[];
  };
  warnings?: string[];
  detailAuthBlocked?: boolean;
  authRecoveryUrl?: string;
}

export interface AlibabaSizeConfig {
  coreSizes?: readonly string[];
  sizePattern?: string;
}

export class CollectionDiscoveryAuthError extends Error {
  constructor(
    readonly platform: "shein" | "1688",
    readonly recoveryUrl: string | null,
    message: string,
  ) {
    super(message);
  }
}

export class CollectionProfileBusyError extends Error {
  constructor(
    readonly platform: "shein" | "1688",
    message: string,
  ) {
    super(message);
  }
}

export class CollectionCompetitorImageUnavailableError extends Error {}

export interface CollectionBatch {
  batchId: string;
  status: string;
  items: Array<{
    status?: string;
    sourceProductId?: string | null;
    errorDetail?: string | null;
  }>;
}

export interface SelectionCollectionPort {
  createBatch(
    urls: string[],
    idempotencyKey: string,
    options?: { force?: boolean },
  ): Promise<{ batchId: string }>;
  getBatch(batchId: string): Promise<CollectionBatch | undefined>;
  getBatches?(batchIds: string[]): Promise<CollectionBatch[] | undefined>;
  searchSheinCompetitors?(input: {
    keyword?: string;
    channel?: SheinDiscoveryChannel;
    category?: string;
    categoryUrl?: string;
    promoSlug?: string;
    categoryId?: string;
    sort?: "newest" | "recommend" | "bestselling";
    page?: number;
    limit?: number;
    forceCleanSession?: boolean;
  }): Promise<SheinSearchCompetitorItem[]>;
  search1688ByImage?(input: {
    imageUrl: string;
    limit?: number;
    enrichDetails?: boolean;
    maxDetailEnrich?: number;
    sizeConfig?: AlibabaSizeConfig;
    bypassCache?: boolean;
  }): Promise<AlibabaSupplierMatch[]>;
  enrich1688Suppliers?(input: {
    candidates: AlibabaSupplierMatch[];
    sizeConfig?: AlibabaSizeConfig;
    bypassCache?: boolean;
  }): Promise<{ items: AlibabaSupplierMatch[]; warnings: string[] }>;
}

export interface PublishingClaimResult {
  items: Array<{
    sourceProductId: string;
    platform: string;
    platformProductId: string;
    draftId: string;
    existing: boolean;
  }>;
}

export interface SelectionPublishingPort {
  claimPublishingDraft(
    sourceProductId: string,
    platform: string,
    idempotencyKey: string,
    scope?: import("./shoe-publishing.js").ShoeScope,
  ): Promise<PublishingClaimResult>;
  prepareShoeTemplate?(source:string,scope:import("./shoe-publishing.js").ShoeScope):Promise<string>;
  reviewShoeDraft?(draftId:string,storeId:string,revisionId?:string):Promise<{ok:boolean;detail:string;revisionId?:string;attemptId?:string}>;
  findShoeAttempt?(draftId:string,storeId:string,revisionId:string):Promise<string|undefined>;
  retryShoeUpload?(attemptId:string):Promise<void>;
  shoeAttempt?(attemptId:string,storeId:string):Promise<{status:string;detail:string}|undefined>;
}

export interface SelectionStoreSummary {
  storeId: string;
  name: string;
  platform: string;
  platformStoreId: string;
  externalStoreId?: string;
  connectionStatus: string;
}

export interface StoreMarketKeywordEntry {
  rank: number;
  keyword: string;
  translation: string;
  category: string;
  searchPopularity: string;
  searchGrowthRate: string;
  rankingType: "popular" | "fast_growing";
}

export interface StoreMarketKeywordsResult {
  site: "US";
  categoryLabel: string;
  statisticsPeriod: string;
  collectedAt: string;
  popular: StoreMarketKeywordEntry[];
  fastGrowing: StoreMarketKeywordEntry[];
}

export interface StoreTrendingProductEntry {
  rank: number;
  productId: string;
  productUrl: string;
  title: string;
  mainImageUrl: string;
  priceUsd: number | null;
  reviewCount: number;
  keywords: string[];
  category: string;
  salesTrend: string;
}

export interface StoreTrendingProductsResult {
  site: "US";
  categoryLabel: string;
  statisticsPeriod: string;
  collectedAt: string;
  items: StoreTrendingProductEntry[];
}

export interface SelectionStorePort {
  listStores(): Promise<SelectionStoreSummary[]>;
  fetchSheinMarketKeywords(
    storeId: string,
    options?: { category?: string; site?: "US"; limit?: number },
  ): Promise<StoreMarketKeywordsResult>;
  fetchSheinTrendingProducts?(
    storeId: string,
    options?: { category?: string; site?: "US"; limit?: number },
  ): Promise<StoreTrendingProductsResult>;
}

export interface SettlementOrderProfitRow {
  productCode: string;
  orderCount: number;
  revenueCny: number;
  netProfitCny: number;
  netMarginPct: number;
}

export interface SettlementReturnRow {
  productCode: string;
  returnCount: number;
  returnRatePct?: number;
}

export interface SettlementFeedbackPort {
  fetchOrderProfits(options?: {
    periodStart?: string;
    periodEnd?: string;
  }): Promise<SettlementOrderProfitRow[]>;
  fetchReturns(options?: {
    periodStart?: string;
    periodEnd?: string;
  }): Promise<SettlementReturnRow[]>;
}

function toCollectionBatch(batch: Record<string, unknown>, fallbackBatchId = ""): CollectionBatch {
  const rawItems = Array.isArray(batch.items) ? batch.items : [];
  return {
    batchId: typeof batch.batchId === "string" ? batch.batchId : fallbackBatchId,
    status: typeof batch.status === "string" ? batch.status : "unknown",
    items: rawItems.map((raw) => {
      const item = (raw ?? {}) as Record<string, unknown>;
      return {
        ...(typeof item.status === "string" ? { status: item.status } : {}),
        sourceProductId: typeof item.sourceProductId === "string" ? item.sourceProductId : null,
        errorDetail: typeof item.errorDetail === "string" ? item.errorDetail : null,
      };
    }),
  };
}

async function enqueueAndWaitForJob(
  appDb: AppDatabase,
  input: EnqueueJobInput,
  options?: {
    platform?: "shein" | "1688";
    timeoutMs?: number;
    pollMs?: number;
  },
): Promise<Record<string, unknown>> {
  const job = await enqueueJob(appDb, input);
  const timeoutMs = options?.timeoutMs ?? 240_000;
  const pollMs = options?.pollMs ?? 1_000;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const current = await getJob(appDb, job.id);
    if (!current) {
      throw new Error(`Job ${job.id} (${input.type}) disappeared before completion.`);
    }
    if (current.status === "succeeded") {
      return current.result ?? {};
    }
    if (current.status === "paused_auth") {
      const checkpoint = current.checkpoint as Record<string, unknown> | null;
      const reason =
        typeof checkpoint?.reason === "string" && checkpoint.reason.trim()
          ? checkpoint.reason.trim()
          : `${options?.platform ?? input.capability} login or captcha verification is required.`;
      const recoveryUrl =
        typeof checkpoint?.recoveryUrl === "string" && checkpoint.recoveryUrl.trim()
          ? checkpoint.recoveryUrl.trim()
          : null;
      if (options?.platform) {
        throw new CollectionDiscoveryAuthError(options.platform, recoveryUrl, reason);
      }
      throw new SelectionRequestError("store_market_keywords_failed", reason, 409);
    }
    if (current.status === "failed" || current.status === "cancelled") {
      const detail = current.errorDetail?.trim() || `Job ${input.type} ${current.status}.`;
      if (current.errorCode === "competitor_image_unavailable") {
        throw new CollectionCompetitorImageUnavailableError(detail);
      }
      throw new Error(detail);
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }

  throw new Error(`Timed out waiting for local-agent job ${job.id} (${input.type}).`);
}

export function createInProcessSelectionCollectionPort(deps: {
  collectionDb: SchemaDatabase;
  appDb: AppDatabase;
  mediaDir?: string;
  miaoshou1688?: Miaoshou1688RuntimeOptions;
  now: () => Date;
}): SelectionCollectionPort {
  return {
    async createBatch(urls, idempotencyKey, options) {
      const result = await createCollectionBatch(
        deps.collectionDb,
        options?.force ? { urls, force: true } : { urls },
        idempotencyKey,
        deps.now(),
      );
      if (deps.mediaDir) {
        await dispatchCollectionBatchWork(
          {
            collectionDb: deps.collectionDb,
            appDb: deps.appDb,
            mediaDir: deps.mediaDir,
            now: deps.now,
            ...deps.miaoshou1688,
          },
          {
            batchId: result.batchId,
            platforms: result.queuedPlatforms,
          },
        );
      } else {
        await Promise.all(
          result.queuedPlatforms.map((platform) =>
            enqueueJob(deps.appDb, {
              type: "collection.batch.run",
              capability: platform,
              payload: { batchId: result.batchId, platform },
            }),
          ),
        );
      }
      return { batchId: result.batchId };
    },
    async getBatch(batchId) {
      const batch = await getCollectionBatch(deps.collectionDb, batchId);
      if (!batch) return undefined;
      return toCollectionBatch(batch as Record<string, unknown>, batchId);
    },
    async getBatches(batchIds) {
      const batches = await getCollectionBatches(deps.collectionDb, batchIds);
      return batches.map((batch) => toCollectionBatch(batch as Record<string, unknown>));
    },
    async searchSheinCompetitors(input) {
      const result = await enqueueAndWaitForJob(
        deps.appDb,
        {
          type: "collection.discovery.shein_search",
          capability: "shein",
          payload: input as unknown as Record<string, unknown>,
        },
        { platform: "shein" },
      );
      return Array.isArray(result.items) ? (result.items as SheinSearchCompetitorItem[]) : [];
    },
    async search1688ByImage(input) {
      const result = await enqueueAndWaitForJob(
        deps.appDb,
        {
          type: "collection.discovery.1688_image_search",
          capability: "1688",
          payload: input as unknown as Record<string, unknown>,
        },
        { platform: "1688" },
      );
      return Array.isArray(result.items) ? (result.items as AlibabaSupplierMatch[]) : [];
    },
    async enrich1688Suppliers(input) {
      return await enrich1688SuppliersViaMiaoshou({
        candidates: input.candidates,
        ...(input.sizeConfig ? { sizeConfig: input.sizeConfig } : {}),
        ...(deps.miaoshou1688 ? { runtime: deps.miaoshou1688 } : {}),
        fallbackToBrowser: async (failedCandidates) => {
          // The local-agent enrich-details contract accepts at most five offers per job.
          const items = [...failedCandidates];
          const warnings: string[] = [];
          for (let start = 0; start < failedCandidates.length; start += 5) {
            const candidates = failedCandidates.slice(start, start + 5);
            const result = await enqueueAndWaitForJob(
              deps.appDb,
              {
                type: "collection.discovery.1688_enrich_details",
                capability: "1688",
                payload: { ...input, candidates },
              },
              { platform: "1688" },
            );
            const enriched = Array.isArray(result.items) ? result.items as AlibabaSupplierMatch[] : [];
            const byId = new Map(enriched.map((item) => [item.productId, item]));
            candidates.forEach((candidate, index) => {
              items[start + index] = byId.get(candidate.productId) ?? candidate;
            });
            if (Array.isArray(result.warnings)) {
              warnings.push(...result.warnings.filter((w): w is string => typeof w === "string"));
            }
            if (enriched.some((item) => item.detailAuthBlocked) ||
                warnings.some((warning) => /风控|验证|登录|captcha/i.test(warning))) break;
          }
          return { items, warnings };
        },
      });
    },
  };
}

export function createInProcessSelectionStorePort(deps: {
  storeDb: SchemaDatabase;
  appDb?: AppDatabase;
}): SelectionStorePort {
  const runMarketAnalysisJob = async <T>(
    storeId: string,
    mode: "keywords" | "trending_products",
    options?: { category?: string; site?: "US"; limit?: number },
  ): Promise<T> => {
    if (!deps.appDb) {
      throw new SelectionRequestError(
        "store_service_unavailable",
        "Store market analysis job queue is not configured.",
        409,
      );
    }
    const stores = await listStores(deps.storeDb);
    const store = stores.find((s) => s.storeId === storeId);
    const externalStoreId =
      store?.browserBindings?.ziniao?.externalStoreId
      ?? store?.platformStoreId
      ?? storeId;
    const result = await enqueueAndWaitForJob(deps.appDb, {
      type: "store.market_analysis",
      capability: "ziniao",
      payload: {
        storeId,
        externalStoreId,
        mode,
        query: options ?? {},
      },
    });
    return result as unknown as T;
  };

  return {
    async listStores() {
      const items = await listStores(deps.storeDb);
      return items.map((store) => ({
        storeId: store.storeId,
        name: store.name,
        platform: store.platform,
        platformStoreId: store.platformStoreId,
        ...(store.browserBindings?.ziniao?.externalStoreId
          ? { externalStoreId: store.browserBindings.ziniao.externalStoreId }
          : {}),
        connectionStatus: store.connectionStatus,
      }));
    },
    async fetchSheinMarketKeywords(storeId, options) {
      return await runMarketAnalysisJob<StoreMarketKeywordsResult>(storeId, "keywords", options);
    },
    async fetchSheinTrendingProducts(storeId, options) {
      return await runMarketAnalysisJob<StoreTrendingProductsResult>(
        storeId,
        "trending_products",
        options,
      );
    },
  };
}

export function createInProcessSettlementFeedbackPort(deps: {
  settlementDb: SchemaDatabase;
  selectionPricingPort: SettlementSelectionPricingPort;
}): SettlementFeedbackPort {
  return {
    async fetchOrderProfits(options = {}) {
      const [officialLines, receipts, selections] = await Promise.all([
        listOfficialOrderLines(deps.settlementDb),
        listForwarderReceipts(deps.settlementDb),
        deps.selectionPricingPort.listSelectionPricing(),
      ]);
      const report = buildOrderProfitReport({
        officialLines,
        receipts,
        selections,
        imports: [],
      });
      const byCode = new Map<string, { orderCount: number; revenueCny: number; netProfitCny: number }>();
      for (const order of report.orders) {
        const code = order.productCode.trim();
        if (!code) continue;
        const dateStr = (order.receivedOn || order.orderCreatedAt || "").slice(0, 10);
        if (options.periodStart && dateStr && dateStr < options.periodStart) continue;
        if (options.periodEnd && dateStr && dateStr > options.periodEnd) continue;
        const existing = byCode.get(code) ?? { orderCount: 0, revenueCny: 0, netProfitCny: 0 };
        existing.orderCount += 1;
        existing.revenueCny += finite(order.incomeCny);
        existing.netProfitCny += finite(order.profitCny);
        byCode.set(code, existing);
      }
      return Array.from(byCode.entries()).map(([productCode, stats]) => ({
        productCode,
        orderCount: stats.orderCount,
        revenueCny: Number(stats.revenueCny.toFixed(2)),
        netProfitCny: Number(stats.netProfitCny.toFixed(2)),
        netMarginPct:
          stats.revenueCny > 0 ? Number(((stats.netProfitCny / stats.revenueCny) * 100).toFixed(2)) : 0,
      }));
    },
    async fetchReturns(options = {}) {
      const cases = await listReturnCases(deps.settlementDb);
      const byCode = new Map<string, number>();
      for (const itemCase of cases) {
        const record: Record<string, unknown> = itemCase;
        const dateStr = typeof record.createdAt === "string" ? record.createdAt.slice(0, 10) : "";
        if (options.periodStart && dateStr && dateStr < options.periodStart) continue;
        if (options.periodEnd && dateStr && dateStr > options.periodEnd) continue;
        const lines = Array.isArray(itemCase.items) ? itemCase.items : [];
        if (lines.length === 0 && typeof record.productCode === "string" && record.productCode.trim()) {
          const code = record.productCode.trim();
          byCode.set(code, (byCode.get(code) ?? 0) + 1);
          continue;
        }
        for (const rawLine of lines) {
          const line = (rawLine ?? {}) as Record<string, unknown>;
          const code = typeof line.productCode === "string" ? line.productCode.trim() : "";
          if (!code) continue;
          const qty = typeof line.quantity === "number" && Number.isFinite(line.quantity) ? line.quantity : 1;
          byCode.set(code, (byCode.get(code) ?? 0) + qty);
        }
      }
      return Array.from(byCode.entries()).map(([productCode, returnCount]) => ({
        productCode,
        returnCount,
      }));
    },
  };
}

export function createHttpSelectionPublishingPort(connection: {
  baseUrl: string;
  token: string;
}): SelectionPublishingPort {
  const baseUrl = connection.baseUrl.replace(/\/$/, "");
  return {
    async claimPublishingDraft(sourceProductId, platform, idempotencyKey) {
      let response: Response;
      try {
        response = await fetch(`${baseUrl}/v1/platform-drafts/claims`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${connection.token}`,
            "content-type": "application/json",
            "idempotency-key": idempotencyKey,
          },
          body: JSON.stringify({ sourceProductIds: [sourceProductId], platform }),
          cache: "no-store",
        });
      } catch {
        throw new SelectionRequestError(
          "publishing_service_unavailable",
          "The configured publishing service could not be reached.",
          409,
        );
      }
      if (!response.ok) {
        throw new SelectionRequestError(
          "publishing_service_unavailable",
          "The publishing service could not accept the collected product.",
          409,
        );
      }
      return (await response.json()) as PublishingClaimResult;
    },
  };
}

export function createInProcessSelectionPricingPort(deps: {
  selectionDb: SchemaDatabase;
  collectionDb?: SchemaDatabase;
}): SettlementSelectionPricingPort {
  return {
    async listSelectionPricing(): Promise<SelectionPricing[]> {
      const rows = await deps.selectionDb.query<{
        selectionId: string;
        productCode: string;
        sourceProductId: string | null;
        category: string;
        decision: string;
        supplierPriceCny: number;
        shippingCostCny: number;
        weightKg: number;
      }>(`
        SELECT
          selection_id AS "selectionId",
          product_code AS "productCode",
          source_product_id AS "sourceProductId",
          category,
          decision,
          supplier_price_cny AS "supplierPriceCny",
          shipping_cost_cny AS "shippingCostCny",
          weight_kg AS "weightKg"
        FROM product_selections
        WHERE product_code <> ''
        ORDER BY created_at DESC, selection_id DESC
      `);

      const fallbackSourceByProductCode = new Map<string, string>();
      if (deps.collectionDb) {
        const missingCodes = [
          ...new Set(
            rows
              .filter((row) => !row.sourceProductId?.trim() && row.productCode.trim())
              .map((row) => row.productCode.trim()),
          ),
        ];
        if (missingCodes.length > 0) {
          const matched = await deps.collectionDb.query<{
            platformProductId: string;
            sourceProductId: string;
          }>(
            `
              SELECT
                platform_product_id AS "platformProductId",
                source_product_id AS "sourceProductId"
              FROM source_products
              WHERE platform_product_id = ANY($1::text[])
              ORDER BY archived ASC, collected_at DESC, source_product_id DESC
            `,
            [missingCodes],
          );
          for (const item of matched) {
            if (!fallbackSourceByProductCode.has(item.platformProductId)) {
              fallbackSourceByProductCode.set(item.platformProductId, item.sourceProductId);
            }
          }
        }
      }

      return rows.map((row) => ({
        selectionId: row.selectionId,
        productCode: row.productCode,
        sourceProductId:
          row.sourceProductId?.trim()
          || fallbackSourceByProductCode.get(row.productCode.trim())
          || "",
        category: row.category,
        decision: row.decision,
        supplierPriceCny: finite(row.supplierPriceCny),
        shippingCostCny: finite(row.shippingCostCny),
        weightKg: finite(row.weightKg),
      }));
    },
  };
}

function finite(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
