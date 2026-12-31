import type { BrowserContext } from "playwright-core";
import type {
  CheckpointPayload,
  JobRecord,
  MediaUploadResponse,
  WorkerCapability,
} from "@commerce/contracts";
import type { LocalAgentConfig } from "./config.js";
import type { KeyedMutex } from "./locks.js";
import type {
  MarketingExecuteDiscountJobPayload,
  MarketingExecuteDiscountJobResult,
  MarketingInspectJobResult,
} from "@commerce/contracts";
import type { SheinProductAnalyticsResult } from "./scrapers/shein-product-analytics.js";

export interface ZiniaoPageDriver {
  ensureStoreReady(options: {
    externalStoreId: string;
    storeId: string;
    externalStoreName?: string;
  }): Promise<{
    connected: boolean;
    blockedCaptcha?: boolean;
    href?: string;
    detailCode?: string;
  }>;
  visit(url: string): Promise<void>;
  exec(script: string, timeoutMs?: number): Promise<Record<string, unknown> | undefined>;
  clickViewportCss(x: number, y: number): Promise<void>;
  inputBySelector(selector: string, text: string, options?: { clear?: boolean }): Promise<void>;
}

export interface BrowserSessionHandle {
  profileKey: string;
  profileDir: string;
  provider: "playwright" | "cloak";
  context?: BrowserContext;
  openUrl(url: string): Promise<{ finalUrl: string; title: string }>;
  screenshot(): Promise<Uint8Array>;
  close(): Promise<void>;
}

export interface BrowserSessionProvider {
  acquireSession(options: {
    profileKey: string;
    provider: "playwright" | "cloak";
    proxyUrl?: string;
    headless?: boolean;
  }): Promise<BrowserSessionHandle>;
  closeProvider?(provider: "playwright" | "cloak"): Promise<void>;
  closeAll(): Promise<void>;
}

export interface ZiniaoSessionResult {
  externalStoreId: string;
  connected: boolean;
  cdpUrl?: string;
  detailCode?: string;
  rawOutput?: string;
}

export interface ZiniaoBridge {
  openStore(options: {
    externalStoreId: string;
    storeId: string;
    externalStoreName?: string;
  }): Promise<ZiniaoSessionResult>;
  verifyStoreConnection(options: {
    externalStoreId: string;
    storeId: string;
  }): Promise<ZiniaoSessionResult>;
  openPublishingPage(options: {
    externalStoreId: string;
    storeId: string;
    title: string;
  }): Promise<{ opened: boolean; url?: string; detailCode?: string }>;
  confirmAuthorization(options: {
    externalStoreId: string;
    storeId: string;
    challengeId: string;
  }): Promise<{ confirmed: boolean; detailCode?: string }>;
  runMarketAnalysis(options: {
    externalStoreId: string;
    storeId: string;
    mode: "keywords" | "trending_products";
    query: Record<string, unknown>;
  }): Promise<Record<string, unknown>>;
  runProductAnalytics?(options: {
    externalStoreId: string;
    storeId: string;
    maxPages?: number;
    dateUs?: string;
  }): Promise<SheinProductAnalyticsResult>;
  runMarketingInspect?(options: {
    externalStoreId: string;
    storeId: string;
    externalStoreName?: string;
  }): Promise<MarketingInspectJobResult>;
  runMarketingExecuteDiscount?(
    payload: MarketingExecuteDiscountJobPayload,
  ): Promise<MarketingExecuteDiscountJobResult>;
  execPageScript?(options: {
    externalStoreId: string;
    script: string;
    timeoutMs?: number;
  }): Promise<Record<string, unknown> | undefined>;
}

export interface CollectionBatchItemContext {
  itemId: string;
  platform: string;
  submittedUrl: string;
  canonicalUrl: string;
  productId: string | null;
  status: string;
}

export interface CollectionBatchContext {
  batchId: string;
  kind: string;
  status: string;
  items: CollectionBatchItemContext[];
}

import type {
  LogisticsNodeKey,
  LogisticsNodeStatus,
  LogisticsProductCreationPayload,
  ProcurementLogistics,
  ProcurementLogisticsTarget,
  ShopmellBindItemResult,
  ShopmellWaybillUpdateInput,
  ShopmellWaybillUpdateResult,
} from "./logistics/types.js";

export interface LogisticsInboundExportContext {
  exportId: string;
  runId: string;
  fileName: string;
  rowCount: number;
  importStatus: string;
  rows: Array<Record<string, unknown>>;
  fileContentBase64?: string;
  settings?: { shopmellHeadless: boolean };
}

export interface LogisticsHistoricalColorPair {
  orderSku: string;
  matchedSku0: string;
}

export interface LogisticsBindContext {
  settings: { shopmellHeadless: boolean };
  historicalColorPairs: LogisticsHistoricalColorPair[];
}

export interface LogisticsSyncExportPayload {
  exportId: string;
  fileName: string;
  rowCount: number;
  rows: Array<Record<string, unknown>>;
  fileContentBase64: string;
}

export interface LogisticsSyncPrepareResult {
  started: boolean;
  run: Record<string, unknown> | null;
  settings: { shopmellHeadless: boolean };
  historicalColorPairs: LogisticsHistoricalColorPair[];
  miaoshouSourceMode: "openapi" | "browser";
  existingExport?: LogisticsSyncExportPayload;
}

export interface LogisticsSyncNodeUpdateInput {
  nodeKey: LogisticsNodeKey;
  status: LogisticsNodeStatus;
  processedCount?: number;
  totalCount?: number;
  summary?: string | null;
  data?: Record<string, unknown> | null;
  errorDetail?: string | null;
  skipRemaining?: LogisticsNodeKey[];
  skipSummary?: string;
  exportImportStatus?: {
    exportId: string;
    status: "generated" | "importing" | "imported" | "import_failed";
    detail?: string | null;
  };
  bindResults?: {
    exportId: string;
    items: ShopmellBindItemResult[];
    status?: "completed" | "completed_with_errors" | "needs_login" | "failed";
    fulfillSummary?: string;
  };
}

export interface LogisticsIngestMiaoshouResult {
  counts: {
    sourceCount: number;
    linkedCount: number;
    updatedCount: number;
    unchangedCount: number;
    pendingCount: number;
    errorCount: number;
  };
  export?: LogisticsSyncExportPayload;
}

export interface LogisticsRefreshPrepareResult {
  needsBrowserMiaoshou: boolean;
  targets?: ProcurementLogisticsTarget[];
  settings: { shopmellHeadless: boolean };
  counts: {
    checkedExportCount: number;
    checkedOrderCount: number;
    updatedOrderCount: number;
    shopmellUpdatedCount: number;
    errorCount: number;
  };
  shopmellUpdates: ShopmellWaybillUpdateInput[];
}

export interface LogisticsRefreshApplyWaybillsInput {
  results?: ShopmellWaybillUpdateResult[];
  failure?: {
    orderNos: string[];
    status: "needs_login" | "failed";
    detail: string;
  };
}

export interface LogisticsRefreshApplyWaybillsResult {
  shopmellUpdatedCount: number;
  errorCount: number;
}

export interface SubmitCollectedProductInput {
  itemId?: string;
  platform: "1688" | "shein" | "aliexpress";
  submittedUrl: string;
  parserVersion: string;
  replaceSourceProductId?: string;
  product: {
    productId: string;
    canonicalUrl: string;
    title: { language: string; text: string };
    sourceCategory?: { id?: string | null; name: string; path: string[] };
    standardCategoryId?: string;
    attributes: Array<{
      attributeId?: string | null;
      name: string;
      valueId?: string | null;
      value: string;
    }>;
    variants: {
      axes: Array<{
        code: string;
        name?: string;
        values: Array<{ valueId: string; label: string }>;
      }>;
      skus: Array<{
        sourceSkuId: string;
        enabled: boolean;
        selections: Array<{ axisCode: string; valueId: string }>;
        package?: {
          weightGrams?: number;
          dimensionsCm?: { length: number; width: number; height: number };
          volumeCubicCm?: number;
        };
        mediaCandidateIndexes?: number[];
      }>;
    };
    priceCandidates: Array<{
      amount: string;
      currency: string;
      executable: boolean;
      discounted?: boolean;
    }>;
    package?: {
      weightGrams?: number;
      dimensionsCm?: { length: number; width: number; height: number };
      volumeCubicCm?: number;
    };
    mediaCandidates: Array<{
      url: string;
      role: "main" | "gallery" | "detail" | "sku";
      width: number;
      height: number;
      mimeType: "image/jpeg" | "image/png" | "image/webp";
      mediaId: string;
      logicalId?: string;
      skcId?: string;
    }>;
    videoCandidates?: Array<{
      url: string;
      mimeType: "video/mp4" | "video/webm";
      mediaId: string;
      skcId?: string;
    }>;
    rawEvidenceMediaId: string;
    rawEvidenceKind?: "html" | "json" | "network-response";
    rawEvidenceMimeType?: string;
    rawEvidenceExtension?: string;
  };
}

export interface SubmitCollectedProductResult {
  sourceProductId: string;
  duplicate: boolean;
}

export interface PreparedPublishingBatch {
  batchId: string;
  platform: string;
  idempotent?: boolean;
  summary: { started: number; blocked: number; total: number };
  items: Array<{
    draftId: string;
    revisionId: string;
    storeId: string;
    ok: boolean;
    attemptId?: string;
    code?: string;
    detail?: string;
  }>;
}

export interface PublishingAttemptContext {
  attemptId: string;
  draftId: string;
  revisionId: string;
  storeId: string;
  externalStoreId: string | null;
  externalStoreName: string | null;
  platformStoreId: string;
  platform: string;
  categoryId: string;
  submissionMode: string;
  status: string;
  currentStep: string | null;
  productCode: string;
  content: Record<string, unknown>;
  completedSteps: string[];
  isOpenApi: boolean;
}

export interface ReportPublishingStepResultInput {
  step: import("@commerce/contracts").PublicationStep;
  status: "succeeded" | "failed" | "paused_auth" | "platform_processing" | "published" | "rejected";
  platformProductId?: string;
  reason?: string;
  evidence?: Record<string, unknown>;
  binding?: {
    externalStoreId: string;
    platformStoreId: string;
    targetId: string;
    revisionId: string;
    productCode: string;
  };
}

export interface ReportPublishingStepResultResponse {
  attemptId: string;
  step: string;
  status: string;
}

export interface WorkerApiPort {
  getLatestRuntimeConfig?(): { headless?: boolean } | undefined;
  heartbeat(input: {
    status: "idle" | "busy" | "draining";
    metadata?: Record<string, unknown>;
  }): Promise<void>;
  claimNextJob(options?: {
    capabilities?: WorkerCapability[];
    preferredCapability?: WorkerCapability;
    waitMs?: number;
  }): Promise<JobRecord | null>;
  precheckMedia?(hashes: string[]): Promise<Record<string, MediaUploadResponse>>;
  reportProgress(
    jobId: string,
    input: {
      status?: "running" | "paused_auth";
      leaseSeconds?: number;
      checkpoint?: CheckpointPayload;
      progress?: Record<string, unknown>;
    },
  ): Promise<JobRecord>;
  completeJob(jobId: string, result: Record<string, unknown>): Promise<JobRecord>;
  failJob(
    jobId: string,
    input: {
      errorCode: string;
      errorDetail: string;
      retryable?: boolean;
    },
  ): Promise<JobRecord>;
  uploadMedia(input: {
    bytes: Uint8Array;
    mimeType: string;
    filename?: string;
    scope?: string;
  }): Promise<MediaUploadResponse>;
  downloadMedia(mediaId: string): Promise<{ bytes: Uint8Array; mimeType: string }>;
  getCollectionBatch(batchId: string): Promise<CollectionBatchContext>;
  submitCollectedProduct(
    input: SubmitCollectedProductInput,
  ): Promise<SubmitCollectedProductResult>;
  getLogisticsInboundExport(exportId: string): Promise<LogisticsInboundExportContext>;
  getLogisticsBindContext?(bindId?: string): Promise<LogisticsBindContext>;
  getLogisticsProductCreation?(spu: string): Promise<LogisticsProductCreationPayload | null>;
  prepareLogisticsSyncRun?(
    runId: string,
    startFromNodeKey?: LogisticsNodeKey,
  ): Promise<LogisticsSyncPrepareResult>;
  updateLogisticsSyncNode?(
    runId: string,
    input: LogisticsSyncNodeUpdateInput,
  ): Promise<{
    ok: boolean;
    bindCounts?: {
      totalItemCount: number;
      boundCount: number;
      alreadyBoundCount: number;
      failedCount: number;
      skippedCount: number;
    };
  }>;
  ingestLogisticsSyncMiaoshou?(
    runId: string,
    records?: ProcurementLogistics[],
  ): Promise<LogisticsIngestMiaoshouResult>;
  prepareLogisticsRefreshRun?(
    refreshId: string,
    freshRecords?: ProcurementLogistics[],
  ): Promise<LogisticsRefreshPrepareResult>;
  applyLogisticsRefreshWaybills?(
    refreshId: string,
    input: LogisticsRefreshApplyWaybillsInput,
  ): Promise<LogisticsRefreshApplyWaybillsResult>;
  preparePublishingBatch?(input: {
    idempotencyKey: string;
    body: unknown;
  }): Promise<PreparedPublishingBatch>;
  getPublishingAttempt?(attemptId: string): Promise<PublishingAttemptContext>;
  reportPublishingStepResult?(
    attemptId: string,
    input: ReportPublishingStepResultInput,
  ): Promise<ReportPublishingStepResultResponse>;
  runOpenApiPublishingAttempt?(
    attemptId: string,
  ): Promise<{ attempt: Record<string, unknown> }>;
  executeSelectionRadarCommand?(
    input: ExecuteSelectionRadarCommandInput,
  ): Promise<ExecuteSelectionRadarCommandResult>;
}

export interface ExecuteSelectionRadarCommandInput {
  method?: "POST";
  path: string;
  body: Record<string, unknown>;
}

export interface ExecuteSelectionRadarCommandResult {
  status: number;
  body: unknown;
}

export interface JobExecutionContext {
  job: JobRecord;
  config: LocalAgentConfig;
  workerApi: WorkerApiPort;
  locks: KeyedMutex;
  browsers: BrowserSessionProvider;
  ziniao: ZiniaoBridge;
  signal: AbortSignal;
  reportProgress(progress: Record<string, unknown>): Promise<void>;
}

export interface JobHandlerDefinition {
  type: string;
  capabilities: readonly WorkerCapability[];
  execute(ctx: JobExecutionContext): Promise<Record<string, unknown>>;
}
