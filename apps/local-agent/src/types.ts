import type { BrowserContext } from "playwright-core";
import type {
  CheckpointPayload,
  JobRecord,
  MediaUploadResponse,
  WorkerCapability,
} from "@commerce/contracts";
import type { LocalAgentConfig } from "./config.js";
import type { KeyedMutex } from "./locks.js";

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

export interface LogisticsInboundExportContext {
  exportId: string;
  runId: string;
  fileName: string;
  rowCount: number;
  importStatus: string;
  rows: Array<Record<string, unknown>>;
}

export interface WorkerApiPort {
  heartbeat(input: {
    status: "idle" | "busy" | "draining";
    metadata?: Record<string, unknown>;
  }): Promise<void>;
  claimNextJob(): Promise<JobRecord | null>;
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
  getLogisticsInboundExport(exportId: string): Promise<LogisticsInboundExportContext>;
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
