import {
  jobClaimResponseSchema,
  jobRecordSchema,
  mediaUploadResponseSchema,
  type CheckpointPayload,
  type JobRecord,
  type MediaUploadResponse,
} from "@commerce/contracts";
import type { LocalAgentConfig } from "./config.js";
import type {
  CollectionBatchContext,
  LogisticsInboundExportContext,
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

  constructor(options: WorkerClientOptions) {
    this.baseUrl = options.config.apiBaseUrl.replace(/\/+$/, "");
    this.token = options.config.internalApiToken;
    this.workerId = options.config.workerId;
    this.capabilities = options.config.capabilities;
    this.leaseSeconds = options.config.leaseSeconds;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private buildUrl(path: string): string {
    return `${this.baseUrl}/api/worker${path}`;
  }

  private async requestJson<T>(
    path: string,
    init: { method: "GET" | "POST"; body?: unknown },
  ): Promise<T> {
    const headers: Record<string, string> = {
      "x-internal-token": this.token,
    };
    let serializedBody: string | undefined;
    if (init.body !== undefined) {
      headers["content-type"] = "application/json";
      serializedBody = JSON.stringify(init.body);
    }

    const response = await this.fetchImpl(this.buildUrl(path), {
      method: init.method,
      headers,
      ...(serializedBody !== undefined ? { body: serializedBody } : {}),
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
    await this.requestJson("/heartbeat", {
      method: "POST",
      body: {
        workerId: this.workerId,
        capabilities: this.capabilities,
        status: input.status,
        ...(input.metadata ? { metadata: input.metadata } : {}),
      },
    });
  }

  async claimNextJob(): Promise<JobRecord | null> {
    const data = await this.requestJson<unknown>("/jobs/claim", {
      method: "POST",
      body: {
        workerId: this.workerId,
        capabilities: this.capabilities,
        leaseSeconds: this.leaseSeconds,
      },
    });
    const parsed = jobClaimResponseSchema.parse(data);
    return parsed.job;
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

  async getLogisticsInboundExport(exportId: string): Promise<LogisticsInboundExportContext> {
    const data = await this.requestJson<{ export: LogisticsInboundExportContext }>(
      `/logistics/inbound-exports/${encodeURIComponent(exportId)}`,
      { method: "GET" },
    );
    return data.export;
  }
}
