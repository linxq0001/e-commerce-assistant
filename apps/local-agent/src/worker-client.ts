import {
  jobClaimResponseSchema,
  jobRecordSchema,
  mediaPrecheckResponseSchema,
  mediaUploadResponseSchema,
  type CheckpointPayload,
  type JobRecord,
  type MediaUploadResponse,
  type WorkerCapability,
} from "@commerce/contracts";
import type { LocalAgentConfig } from "./config.js";
import type {
  LogisticsNodeKey,
  LogisticsProductCreationPayload,
  ProcurementLogistics,
} from "./logistics/types.js";
import type {
  CollectionBatchContext,
  ExecuteSelectionRadarCommandInput,
  ExecuteSelectionRadarCommandResult,
  LogisticsBindContext,
  LogisticsInboundExportContext,
  LogisticsIngestMiaoshouResult,
  LogisticsRefreshApplyWaybillsInput,
  LogisticsRefreshApplyWaybillsResult,
  LogisticsRefreshPrepareResult,
  LogisticsSyncNodeUpdateInput,
  LogisticsSyncPrepareResult,
  PreparedPublishingBatch,
  PublishingAttemptContext,
  ReportPublishingStepResultInput,
  ReportPublishingStepResultResponse,
  SubmitCollectedProductInput,
  SubmitCollectedProductResult,
  WorkerApiPort,
} from "./types.js";

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface WorkerClientOptions {
  config: Pick<
    LocalAgentConfig,
    "apiBaseUrl" | "internalApiToken" | "workerId" | "capabilities" | "leaseSeconds"
  >;
  fetchImpl?: FetchLike;
}

export class WorkerApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "WorkerApiError";
    this.status = status;
    this.code = code;
  }
}

export class HttpWorkerClient implements WorkerApiPort {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly workerId: string;
  private readonly capabilities: LocalAgentConfig["capabilities"];
  private readonly leaseSeconds: number;
  private readonly fetchImpl: FetchLike;
  private latestRuntimeConfig: { headless?: boolean } | undefined;

  constructor(options: WorkerClientOptions) {
    this.baseUrl = options.config.apiBaseUrl.replace(/\/+$/, "");
    this.token = options.config.internalApiToken;
    this.workerId = options.config.workerId;
    this.capabilities = options.config.capabilities;
    this.leaseSeconds = options.config.leaseSeconds;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  getLatestRuntimeConfig(): { headless?: boolean } | undefined {
    return this.latestRuntimeConfig;
  }

  private captureRuntimeConfig(raw: unknown): void {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    const rc = (raw as { runtimeConfig?: unknown }).runtimeConfig;
    if (!rc || typeof rc !== "object" || Array.isArray(rc)) return;
    const headless = (rc as { headless?: unknown }).headless;
    if (typeof headless === "boolean") {
      this.latestRuntimeConfig = { headless };
    }
  }

  private buildUrl(path: string): string {
    return `${this.baseUrl}/api/worker${path}`;
  }

  private async requestJson<T>(
    path: string,
    init: { method: "GET" | "POST"; body?: unknown; timeoutMs?: number },
  ): Promise<T> {
    const headers: Record<string, string> = {
      "x-internal-token": this.token,
    };
    let serializedBody: string | undefined;
    if (init.body !== undefined) {
      headers["content-type"] = "application/json";
      serializedBody = JSON.stringify(init.body);
    }

    const signal =
      init.timeoutMs && init.timeoutMs > 0 && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(init.timeoutMs)
        : undefined;

    const response = await this.fetchImpl(this.buildUrl(path), {
      method: init.method,
      headers,
      ...(serializedBody !== undefined ? { body: serializedBody } : {}),
      ...(signal ? { signal } : {}),
    });

    const text = await response.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }

    if (!response.ok) {
      const problem = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
      const code = typeof problem.code === "string" ? problem.code : `http_${response.status}`;
      const detail =
        typeof problem.detail === "string"
          ? problem.detail
          : text || `Worker API request failed (${response.status})`;
      throw new WorkerApiError(response.status, code, detail);
    }

    return parsed as T;
  }

  async heartbeat(input: {
    status: "idle" | "busy" | "draining";
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    const data = await this.requestJson<unknown>("/heartbeat", {
      method: "POST",
      body: {
        workerId: this.workerId,
        capabilities: this.capabilities,
        status: input.status,
        ...(input.metadata ? { metadata: input.metadata } : {}),
      },
    });
    this.captureRuntimeConfig(data);
  }

  async claimNextJob(options?: {
    capabilities?: WorkerCapability[];
    preferredCapability?: WorkerCapability;
    waitMs?: number;
  }): Promise<JobRecord | null> {
    const capabilities =
      options?.capabilities && options.capabilities.length > 0
        ? options.capabilities
        : this.capabilities;
    const waitMs = options?.waitMs;
    const data = await this.requestJson<unknown>("/jobs/claim", {
      method: "POST",
      body: {
        workerId: this.workerId,
        capabilities,
        leaseSeconds: this.leaseSeconds,
        ...(options?.preferredCapability ? { preferredCapability: options.preferredCapability } : {}),
        ...(waitMs !== undefined ? { waitMs } : {}),
      },
      ...(waitMs !== undefined && waitMs > 0 ? { timeoutMs: waitMs + 10_000 } : {}),
    });
    this.captureRuntimeConfig(data);
    const parsed = jobClaimResponseSchema.parse(data);
    if (typeof parsed.runtimeConfig?.headless === "boolean") {
      this.latestRuntimeConfig = { headless: parsed.runtimeConfig.headless };
    }
    return parsed.job;
  }

  async precheckMedia(hashes: string[]): Promise<Record<string, MediaUploadResponse>> {
    const unique = [...new Set(hashes.map((h) => h.trim()).filter((h) => h.length === 64))];
    if (unique.length === 0) {
      return {};
    }
    const existing: Record<string, MediaUploadResponse> = {};
    for (let offset = 0; offset < unique.length; offset += 100) {
      const chunk = unique.slice(offset, offset + 100);
      const data = await this.requestJson<unknown>("/media/check", {
        method: "POST",
        body: { hashes: chunk },
      });
      const parsed = mediaPrecheckResponseSchema.parse(data);
      Object.assign(existing, parsed.existing);
    }
    return existing;
  }

  async reportProgress(
    jobId: string,
    input: {
      status?: "running" | "paused_auth";
      leaseSeconds?: number;
      checkpoint?: CheckpointPayload;
      progress?: Record<string, unknown>;
    },
  ): Promise<JobRecord> {
    const data = await this.requestJson<{ job: unknown }>(`/jobs/${encodeURIComponent(jobId)}/progress`, {
      method: "POST",
      body: {
        workerId: this.workerId,
        status: input.status ?? "running",
        ...(input.leaseSeconds !== undefined ? { leaseSeconds: input.leaseSeconds } : {}),
        ...(input.checkpoint ? { checkpoint: input.checkpoint } : {}),
        ...(input.progress ? { progress: input.progress } : {}),
      },
    });
    return jobRecordSchema.parse(data.job);
  }

  async completeJob(jobId: string, result: Record<string, unknown>): Promise<JobRecord> {
    const data = await this.requestJson<{ job: unknown }>(`/jobs/${encodeURIComponent(jobId)}/complete`, {
      method: "POST",
      body: {
        workerId: this.workerId,
        result,
      },
    });
    return jobRecordSchema.parse(data.job);
  }

  async failJob(
    jobId: string,
    input: {
      errorCode: string;
      errorDetail: string;
      retryable?: boolean;
    },
  ): Promise<JobRecord> {
    const data = await this.requestJson<{ job: unknown }>(`/jobs/${encodeURIComponent(jobId)}/fail`, {
      method: "POST",
      body: {
        workerId: this.workerId,
        errorCode: input.errorCode,
        errorDetail: input.errorDetail,
        retryable: input.retryable ?? false,
      },
    });
    return jobRecordSchema.parse(data.job);
  }

  async uploadMedia(input: {
    bytes: Uint8Array;
    mimeType: string;
    filename?: string;
    scope?: string;
  }): Promise<MediaUploadResponse> {
    const form = new FormData();
    if (input.scope) {
      form.set("scope", input.scope);
    }
    const copy = new Uint8Array(input.bytes.byteLength);
    copy.set(input.bytes);
    form.set(
      "file",
      new File([copy], input.filename ?? "upload.bin", { type: input.mimeType }),
    );
    const response = await this.fetchImpl(this.buildUrl("/media/upload"), {
      method: "POST",
      headers: { "x-internal-token": this.token },
      body: form,
    });
    const text = await response.text();
    if (!response.ok) {
      throw new WorkerApiError(
        response.status,
        `media_upload_${response.status}`,
        text || "Failed to upload media.",
      );
    }
    return mediaUploadResponseSchema.parse(JSON.parse(text));
  }

  async downloadMedia(mediaId: string): Promise<{ bytes: Uint8Array; mimeType: string }> {
    const response = await this.fetchImpl(this.buildUrl(`/media/${encodeURIComponent(mediaId)}`), {
      method: "GET",
      headers: { "x-internal-token": this.token },
    });
    if (!response.ok) {
      throw new WorkerApiError(
        response.status,
        `media_download_${response.status}`,
        `Failed to download media ${mediaId} (${response.status})`,
      );
    }
    const buffer = await response.arrayBuffer();
    return {
      bytes: new Uint8Array(buffer),
      mimeType: response.headers.get("content-type") || "application/octet-stream",
    };
  }

  async getCollectionBatch(batchId: string): Promise<CollectionBatchContext> {
    const data = await this.requestJson<{ batch: CollectionBatchContext }>(
      `/collection/batches/${encodeURIComponent(batchId)}`,
      { method: "GET" },
    );
    return data.batch;
  }

  async submitCollectedProduct(
    input: SubmitCollectedProductInput,
  ): Promise<SubmitCollectedProductResult> {
    return await this.requestJson<SubmitCollectedProductResult>("/collection/products", {
      method: "POST",
      body: input,
    });
  }

  async getLogisticsInboundExport(exportId: string): Promise<LogisticsInboundExportContext> {
    const data = await this.requestJson<{
      export: LogisticsInboundExportContext;
      fileContentBase64?: string;
      settings?: { shopmellHeadless: boolean };
    }>(
      `/logistics/inbound-exports/${encodeURIComponent(exportId)}`,
      { method: "GET" },
    );
    return {
      ...data.export,
      ...(data.fileContentBase64 ? { fileContentBase64: data.fileContentBase64 } : {}),
      ...(data.settings ? { settings: data.settings } : {}),
    };
  }

  async getLogisticsBindContext(bindId?: string): Promise<LogisticsBindContext> {
    const qs = bindId ? `?bindId=${encodeURIComponent(bindId)}` : "";
    return await this.requestJson<LogisticsBindContext>(`/logistics/bind-context${qs}`, {
      method: "GET",
    });
  }

  async getLogisticsProductCreation(spu: string): Promise<LogisticsProductCreationPayload | null> {
    try {
      return await this.requestJson<LogisticsProductCreationPayload>(
        `/logistics/product-creation/${encodeURIComponent(spu)}`,
        { method: "GET" },
      );
    } catch (error) {
      if (error instanceof Error && /404/.test(error.message)) {
        return null;
      }
      throw error;
    }
  }

  async prepareLogisticsSyncRun(
    runId: string,
    startFromNodeKey?: LogisticsNodeKey,
  ): Promise<LogisticsSyncPrepareResult> {
    return await this.requestJson<LogisticsSyncPrepareResult>(
      `/logistics/sync-runs/${encodeURIComponent(runId)}/prepare`,
      {
        method: "POST",
        body: startFromNodeKey ? { startFromNodeKey } : {},
      },
    );
  }

  async updateLogisticsSyncNode(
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
  }> {
    return await this.requestJson<{
      ok: boolean;
      bindCounts?: {
        totalItemCount: number;
        boundCount: number;
        alreadyBoundCount: number;
        failedCount: number;
        skippedCount: number;
      };
    }>(
      `/logistics/sync-runs/${encodeURIComponent(runId)}/node`,
      {
        method: "POST",
        body: input,
      },
    );
  }

  async ingestLogisticsSyncMiaoshou(
    runId: string,
    records?: ProcurementLogistics[],
  ): Promise<LogisticsIngestMiaoshouResult> {
    return await this.requestJson<LogisticsIngestMiaoshouResult>(
      `/logistics/sync-runs/${encodeURIComponent(runId)}/ingest-miaoshou`,
      {
        method: "POST",
        body: records ? { records } : {},
      },
    );
  }

  async prepareLogisticsRefreshRun(
    refreshId: string,
    freshRecords?: ProcurementLogistics[],
  ): Promise<LogisticsRefreshPrepareResult> {
    return await this.requestJson<LogisticsRefreshPrepareResult>(
      `/logistics/refresh-runs/${encodeURIComponent(refreshId)}/prepare`,
      {
        method: "POST",
        body: freshRecords ? { freshRecords } : {},
      },
    );
  }

  async applyLogisticsRefreshWaybills(
    refreshId: string,
    input: LogisticsRefreshApplyWaybillsInput,
  ): Promise<LogisticsRefreshApplyWaybillsResult> {
    return await this.requestJson<LogisticsRefreshApplyWaybillsResult>(
      `/logistics/refresh-runs/${encodeURIComponent(refreshId)}/apply-waybills`,
      {
        method: "POST",
        body: input,
      },
    );
  }

  async preparePublishingBatch(input: {
    idempotencyKey: string;
    body: unknown;
  }): Promise<PreparedPublishingBatch> {
    return await this.requestJson<PreparedPublishingBatch>("/publishing/batch-prepare", {
      method: "POST",
      body: input,
    });
  }

  async getPublishingAttempt(attemptId: string): Promise<PublishingAttemptContext> {
    const data = await this.requestJson<{ attempt: PublishingAttemptContext }>(
      `/publishing/attempts/${encodeURIComponent(attemptId)}`,
      { method: "GET" },
    );
    return data.attempt;
  }

  async reportPublishingStepResult(
    attemptId: string,
    input: ReportPublishingStepResultInput,
  ): Promise<ReportPublishingStepResultResponse> {
    return await this.requestJson<ReportPublishingStepResultResponse>(
      `/publishing/attempts/${encodeURIComponent(attemptId)}/step-result`,
      {
        method: "POST",
        body: input,
      },
    );
  }

  async runOpenApiPublishingAttempt(
    attemptId: string,
  ): Promise<{ attempt: Record<string, unknown> }> {
    return await this.requestJson<{ attempt: Record<string, unknown> }>(
      `/publishing/attempts/${encodeURIComponent(attemptId)}/run-openapi`,
      {
        method: "POST",
        body: {},
      },
    );
  }

  async executeSelectionRadarCommand(
    input: ExecuteSelectionRadarCommandInput,
  ): Promise<ExecuteSelectionRadarCommandResult> {
    return await this.requestJson<ExecuteSelectionRadarCommandResult>(
      "/selection/radar/execute",
      {
        method: "POST",
        body: {
          method: input.method ?? "POST",
          path: input.path,
          body: input.body,
        },
      },
    );
  }
}
