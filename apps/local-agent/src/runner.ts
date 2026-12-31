import { ZodError } from "zod";
import type { JobRecord, WorkerCapability } from "@commerce/contracts";
import type { LocalAgentConfig } from "./config.js";
import { FatalJobError, PausedAuthError, RetryableJobError } from "./errors.js";
import { KeyedMutex } from "./locks.js";
import type { JobHandlerRegistry } from "./registry.js";
import type {
  BrowserSessionProvider,
  JobExecutionContext,
  WorkerApiPort,
  ZiniaoBridge,
} from "./types.js";

export interface LocalAgentLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

const defaultLogger: LocalAgentLogger = {
  info(message, meta) {
    console.log(JSON.stringify({ level: "info", message, ...(meta ?? {}) }));
  },
  warn(message, meta) {
    console.warn(JSON.stringify({ level: "warn", message, ...(meta ?? {}) }));
  },
  error(message, meta) {
    console.error(JSON.stringify({ level: "error", message, ...(meta ?? {}) }));
  },
};

export interface LocalAgentRunnerOptions {
  config: LocalAgentConfig;
  workerApi: WorkerApiPort;
  registry: JobHandlerRegistry;
  browsers: BrowserSessionProvider;
  ziniao: ZiniaoBridge;
  locks?: KeyedMutex;
  logger?: LocalAgentLogger;
}

export type SingleJobOutcome =
  | { claimed: false }
  | { claimed: true; jobId: string; status: "succeeded" | "paused_auth" | "failed" };

const CLOAK_DEPENDENT_CAPABILITIES = new Set<WorkerCapability>([
  "1688",
  "aliexpress",
  "shein",
  "cloak",
]);

const DEFAULT_LONG_POLL_WAIT_MS = 15_000;

export class LocalAgentRunner {
  private readonly config: LocalAgentConfig;
  private readonly workerApi: WorkerApiPort;
  private readonly registry: JobHandlerRegistry;
  private readonly browsers: BrowserSessionProvider;
  private readonly ziniao: ZiniaoBridge;
  private readonly locks: KeyedMutex;
  private readonly logger: LocalAgentLogger;

  private readonly activeJobs = new Map<string, Promise<void>>();
  private abortController: AbortController | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private lastCloakCapability: WorkerCapability | undefined;
  private running = false;

  constructor(options: LocalAgentRunnerOptions) {
    this.config = options.config;
    this.workerApi = options.workerApi;
    this.registry = options.registry;
    this.browsers = options.browsers;
    this.ziniao = options.ziniao;
    this.locks = options.locks ?? new KeyedMutex();
    this.logger = options.logger ?? defaultLogger;
  }

  get activeCount(): number {
    return this.activeJobs.size;
  }

  private syncRuntimeConfig(): void {
    const rc = this.workerApi.getLatestRuntimeConfig?.();
    if (typeof rc?.headless === "boolean" && this.config.headless !== rc.headless) {
      this.logger.info("runtime headless mode updated", {
        previous: this.config.headless,
        next: rc.headless,
      });
      this.config.headless = rc.headless;
    }
  }

  async sendHeartbeat(status?: "idle" | "busy" | "draining"): Promise<void> {
    const resolvedStatus =
      status ?? (this.activeJobs.size > 0 ? "busy" : "idle");
    await this.workerApi.heartbeat({
      status: resolvedStatus,
      metadata: {
        activeJobs: this.activeJobs.size,
        activeLocks: this.locks.activeKeys(),
        headless: this.config.headless,
        pid: process.pid,
      },
    });
    this.syncRuntimeConfig();
  }

  private resolveClaimableCapabilities(): WorkerCapability[] {
    if (!this.locks.isLocked?.("browser:cloak")) {
      return [...this.config.capabilities];
    }
    return this.config.capabilities.filter((cap) => !CLOAK_DEPENDENT_CAPABILITIES.has(cap));
  }

  /**
   * Claims and executes at most one job. Useful for deterministic tests and cron-style execution.
   */
  async runOnce(): Promise<SingleJobOutcome> {
    const capabilities = this.resolveClaimableCapabilities();
    if (capabilities.length === 0) {
      return { claimed: false };
    }
    const job = await this.workerApi.claimNextJob({
      capabilities,
      ...(this.lastCloakCapability && capabilities.includes(this.lastCloakCapability)
        ? { preferredCapability: this.lastCloakCapability }
        : {}),
    });
    this.syncRuntimeConfig();
    if (!job) {
      return { claimed: false };
    }
    const signal = this.abortController?.signal ?? new AbortController().signal;
    const status = await this.executeClaimedJob(job, signal);
    return { claimed: true, jobId: job.id, status };
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.abortController = new AbortController();

    this.logger.info("local-agent starting", {
      workerId: this.config.workerId,
      capabilities: this.config.capabilities,
      maxConcurrency: this.config.maxConcurrency,
    });

    await this.sendHeartbeat("idle").catch((error) => {
      this.logger.warn("initial heartbeat failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    });

    this.heartbeatTimer = setInterval(() => {
      void this.sendHeartbeat().catch((error) => {
        this.logger.warn("periodic heartbeat failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }, this.config.heartbeatIntervalMs);

    while (this.running && !this.abortController.signal.aborted) {
      if (this.activeJobs.size >= this.config.maxConcurrency) {
        await this.sleep(250);
        continue;
      }

      const capabilities = this.resolveClaimableCapabilities();
      if (capabilities.length === 0) {
        await this.sleep(Math.min(this.config.pollIntervalMs, 500));
        continue;
      }

      let job: JobRecord | null = null;
      try {
        job = await this.workerApi.claimNextJob({
          capabilities,
          waitMs: DEFAULT_LONG_POLL_WAIT_MS,
          ...(this.lastCloakCapability && capabilities.includes(this.lastCloakCapability)
            ? { preferredCapability: this.lastCloakCapability }
            : {}),
        });
        this.syncRuntimeConfig();
      } catch (error) {
        this.logger.warn("claimNextJob failed", {
          error: error instanceof Error ? error.message : String(error),
        });
        await this.sleep(this.config.pollIntervalMs);
        continue;
      }

      if (!job) {
        // Long-poll already waited; short pause prevents tight spin if server does not hold.
        await this.sleep(Math.min(this.config.pollIntervalMs, 1_000));
        continue;
      }

      if (CLOAK_DEPENDENT_CAPABILITIES.has(job.capability)) {
        this.lastCloakCapability = job.capability;
      }

      const signal = this.abortController.signal;
      const task = this.executeClaimedJob(job, signal)
        .then(() => undefined)
        .catch((error) => {
          this.logger.error("claimed job lifecycle error", {
            jobId: job.id,
            type: job.type,
            error: error instanceof Error ? error.message : String(error),
          });
        })
        .finally(() => {
          this.activeJobs.delete(job.id);
        });
      this.activeJobs.set(job.id, task);
    }
  }

  async stop(): Promise<void> {
    if (!this.running && this.activeJobs.size === 0) {
      return;
    }
    this.running = false;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    await this.sendHeartbeat("draining").catch(() => undefined);
    this.abortController?.abort();
    await Promise.allSettled(Array.from(this.activeJobs.values()));
    await this.browsers.closeAll().catch(() => undefined);
    this.logger.info("local-agent stopped", { workerId: this.config.workerId });
  }

  private async executeClaimedJob(
    job: JobRecord,
    signal: AbortSignal,
  ): Promise<"succeeded" | "paused_auth" | "failed"> {
    const handler = this.registry.get(job.type);
    if (!handler) {
      await this.workerApi.failJob(job.id, {
        errorCode: "unsupported_job_type",
        errorDetail: `No local-agent handler registered for job type '${job.type}'.`,
        retryable: false,
      });
      return "failed";
    }

    const leaseRenewIntervalMs = Math.max(
      1_000,
      this.config.leaseRenewIntervalMs && this.config.leaseRenewIntervalMs > 0
        ? this.config.leaseRenewIntervalMs
        : Math.floor((this.config.leaseSeconds * 1000) / 3),
    );
    let renewTimer: NodeJS.Timeout | null = null;
    let leaseRenewalStopped = false;
    let inFlightRenewal: Promise<void> | null = null;
    const startLeaseRenewal = () => {
      renewTimer = setInterval(() => {
        if (leaseRenewalStopped || inFlightRenewal) {
          return;
        }
        inFlightRenewal = this.workerApi
          .reportProgress(job.id, {
            status: "running",
            leaseSeconds: this.config.leaseSeconds,
          })
          .then(
            () => undefined,
            () => undefined,
          )
          .finally(() => {
            inFlightRenewal = null;
          });
      }, leaseRenewIntervalMs);
    };

    const stopLeaseRenewal = async (): Promise<void> => {
      leaseRenewalStopped = true;
      if (renewTimer) {
        clearInterval(renewTimer);
        renewTimer = null;
      }
      if (inFlightRenewal) {
        await inFlightRenewal;
      }
    };

    const ctx: JobExecutionContext = {
      job,
      config: this.config,
      workerApi: this.workerApi,
      locks: this.locks,
      browsers: this.browsers,
      ziniao: this.ziniao,
      signal,
      reportProgress: async (progress) => {
        await this.workerApi.reportProgress(job.id, {
          status: "running",
          leaseSeconds: this.config.leaseSeconds,
          progress,
        });
      },
    };

    startLeaseRenewal();
    let result: Record<string, unknown>;
    try {
      this.logger.info("job claimed", {
        jobId: job.id,
        type: job.type,
        capability: job.capability,
        attempt: job.attempts,
      });

      result = await handler.execute(ctx);
      await stopLeaseRenewal();
    } catch (error) {
      await stopLeaseRenewal();

      if (error instanceof PausedAuthError) {
        let screenshotMediaId: string | undefined;
        if (error.screenshotBytes && error.screenshotBytes.byteLength > 0) {
          try {
            const uploaded = await this.workerApi.uploadMedia({
              bytes: error.screenshotBytes,
              mimeType: error.screenshotMimeType,
              filename: error.screenshotFilename,
              scope: "checkpoints",
            });
            screenshotMediaId = uploaded.mediaId;
          } catch (uploadError) {
            this.logger.warn("failed to upload checkpoint screenshot", {
              jobId: job.id,
              error: uploadError instanceof Error ? uploadError.message : String(uploadError),
            });
          }
        }
        const checkpoint = error.toCheckpoint(screenshotMediaId);
        await this.workerApi.reportProgress(job.id, {
          status: "paused_auth",
          checkpoint,
        });
        this.logger.warn("job paused for auth", {
          jobId: job.id,
          type: job.type,
          code: error.code,
          screenshotMediaId: screenshotMediaId ?? null,
        });
        return "paused_auth";
      }

      if (error instanceof ZodError) {
        await this.workerApi.failJob(job.id, {
          errorCode: "invalid_job_payload",
          errorDetail: error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
          retryable: false,
        });
        return "failed";
      }

      if (error instanceof FatalJobError) {
        await this.workerApi.failJob(job.id, {
          errorCode: error.code,
          errorDetail: error.message,
          retryable: false,
        });
        return "failed";
      }

      if (error instanceof RetryableJobError) {
        await this.workerApi.failJob(job.id, {
          errorCode: error.code,
          errorDetail: error.message,
          retryable: true,
        });
        return "failed";
      }

      const detail = error instanceof Error ? error.message : String(error);
      this.logger.error("job failed unexpectedly", {
        jobId: job.id,
        type: job.type,
        error: detail,
      });
      await this.workerApi.failJob(job.id, {
        errorCode: "unhandled_worker_error",
        errorDetail: detail,
        retryable: true,
      });
      return "failed";
    }

    await this.workerApi.completeJob(job.id, result);
    this.logger.info("job succeeded", { jobId: job.id, type: job.type });
    return "succeeded";
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      this.abortController?.signal.addEventListener("abort", onAbort, { once: true });
    });
  }
}
