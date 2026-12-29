import { describe, expect, it, vi } from "vitest";
import { createRealRadarExecutor } from "../src/capabilities/radar-executor.js";
import { FatalJobError, PausedAuthError } from "../src/errors.js";
import { KeyedMutex } from "../src/locks.js";
import type { JobExecutionContext, WorkerApiPort } from "../src/types.js";

function createRadarContext(overrides?: {
  executeSelectionRadarCommand?: WorkerApiPort["executeSelectionRadarCommand"];
  runMarketAnalysis?: JobExecutionContext["ziniao"]["runMarketAnalysis"];
}): JobExecutionContext {
  const executeSelectionRadarCommand =
    overrides?.executeSelectionRadarCommand
    ?? vi.fn().mockResolvedValue({ status: 200, body: { ok: true, nicheCount: 2 } });
  const runMarketAnalysis =
    overrides?.runMarketAnalysis
    ?? vi.fn().mockResolvedValue({
      popular: [{ keyword: "platform sandals", rank: 1 }],
      fastGrowing: [],
    });

  return {
    job: {
      id: "job-radar-1",
      type: "selection.radar.command",
      capability: "ziniao",
      status: "running",
      payload: {},
      checkpoint: {},
      progress: {},
      result: {},
      attempts: 1,
      maxAttempts: 3,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      completedAt: null,
      pausedAt: null,
      pauseReason: null,
      lastErrorCode: null,
      lastErrorDetail: null,
      workerId: "w-1",
      leaseExpiresAt: null,
      priority: 0,
    } as unknown as JobExecutionContext["job"],
    config: {
      apiBaseUrl: "http://127.0.0.1:3001/api",
      internalApiToken: "tok",
      workerId: "w-1",
      capabilities: ["ziniao", "1688", "shein"],
      profileDir: "/tmp/eca-radar-test",
      headless: true,
      pollIntervalMs: 1000,
      heartbeatIntervalMs: 5000,
      leaseSeconds: 60,
      leaseRenewIntervalMs: 15000,
      maxConcurrency: 1,
      ziniaoBin: "ziniao-cli",
    },
    workerApi: {
      heartbeat: vi.fn(),
      claimNextJob: vi.fn(),
      reportProgress: vi.fn(),
      completeJob: vi.fn(),
      failJob: vi.fn(),
      uploadMedia: vi.fn(),
      downloadMedia: vi.fn(),
      getCollectionBatch: vi.fn(),
      submitCollectedProduct: vi.fn(),
      getLogisticsInboundExport: vi.fn(),
      executeSelectionRadarCommand,
    },
    locks: new KeyedMutex(),
    browsers: { acquireSession: vi.fn(), closeAll: vi.fn() },
    ziniao: {
      openStore: vi.fn(),
      verifyStoreConnection: vi.fn(),
      openPublishingPage: vi.fn(),
      confirmAuthorization: vi.fn(),
      runMarketAnalysis,
    },
    signal: new AbortController().signal,
    reportProgress: vi.fn().mockResolvedValue(undefined),
  };
}

describe("createRealRadarExecutor", () => {
  it("runs live_store refresh via ziniao.runMarketAnalysis using externalStoreId and forwards liveAnalysis to cloud", async () => {
    const executor = createRealRadarExecutor();
    const ctx = createRadarContext();
    const result = await executor.executeCommand(ctx, {
      method: "POST",
      path: "/v2/radar/signals/refresh",
      body: {
        strategyPackId: "shein-us-women-shoes",
        mode: "live_store",
        storeId: "b56259dc-9675-4aa9-80f4-e1b35058be7d",
        externalStoreId: "27931722547941",
      },
    });

    expect(ctx.ziniao.runMarketAnalysis).toHaveBeenCalledOnce();
    expect(ctx.ziniao.runMarketAnalysis).toHaveBeenCalledWith({
      externalStoreId: "27931722547941",
      storeId: "b56259dc-9675-4aa9-80f4-e1b35058be7d",
      mode: "keywords",
      query: {
        strategyPackId: "shein-us-women-shoes",
        mode: "live_store",
        storeId: "b56259dc-9675-4aa9-80f4-e1b35058be7d",
        externalStoreId: "27931722547941",
      },
    });
    expect(ctx.workerApi.executeSelectionRadarCommand).toHaveBeenCalledWith({
      method: "POST",
      path: "/v2/radar/signals/refresh",
      body: {
        strategyPackId: "shein-us-women-shoes",
        mode: "live_store",
        storeId: "b56259dc-9675-4aa9-80f4-e1b35058be7d",
        externalStoreId: "27931722547941",
        liveAnalysis: { popular: [{ keyword: "platform sandals", rank: 1 }], fastGrowing: [] },
      },
    });
    expect(result.status).toBe("completed");
    expect(result.httpStatus).toBe(200);
    expect(result.data).toEqual({ ok: true, nicheCount: 2 });
  });

  it("forwards dispatch, pull, push, and watchlist/inspect directly to cloud worker API", async () => {
    const executor = createRealRadarExecutor();
    for (const path of [
      "/v2/radar/niches/dispatch",
      "/v2/radar/runs/pull",
      "/v2/radar/runs/push",
      "/v2/radar/watchlist/inspect",
    ]) {
      const ctx = createRadarContext();
      const result = await executor.executeCommand(ctx, {
        method: "POST",
        path,
        body: { strategyPackId: "shein-us-women-shoes" },
      });
      expect(ctx.ziniao.runMarketAnalysis).not.toHaveBeenCalled();
      expect(ctx.workerApi.executeSelectionRadarCommand).toHaveBeenCalledWith({
        method: "POST",
        path,
        body: { strategyPackId: "shein-us-women-shoes" },
      });
      expect(result.status).toBe("completed");
    }
  });

  it("maps auth/ziniao errors to PausedAuthError and 400 errors to FatalJobError", async () => {
    const executor = createRealRadarExecutor();
    const authCtx = createRadarContext({
      executeSelectionRadarCommand: vi.fn().mockResolvedValue({
        status: 401,
        body: { code: "login_required", detail: "need login" },
      }),
    });
    await expect(
      executor.executeCommand(authCtx, {
        method: "POST",
        path: "/v2/radar/watchlist/inspect",
        body: {},
      }),
    ).rejects.toBeInstanceOf(PausedAuthError);

    const ziniaoErrCtx = createRadarContext({
      runMarketAnalysis: vi.fn().mockRejectedValue(new Error("ziniao login required")),
    });
    await expect(
      executor.executeCommand(ziniaoErrCtx, {
        method: "POST",
        path: "/v2/radar/signals/refresh",
        body: { mode: "live_store", storeId: "zn-1" },
      }),
    ).rejects.toBeInstanceOf(PausedAuthError);

    const fatalCtx = createRadarContext({
      executeSelectionRadarCommand: vi.fn().mockResolvedValue({
        status: 400,
        body: { code: "invalid_request", detail: "missing offers" },
      }),
    });
    await expect(
      executor.executeCommand(fatalCtx, {
        method: "POST",
        path: "/v2/radar/runs/push",
        body: {},
      }),
    ).rejects.toBeInstanceOf(FatalJobError);
  });

  it("does not misclassify ZClaw timeout errors mentioning ziniao-cli as PausedAuthError", async () => {
    const executor = createRealRadarExecutor();
    const timeoutCtx = createRadarContext({
      runMarketAnalysis: vi.fn().mockRejectedValue(
        new Error("ziniao-cli page exec failed: ZClaw 工具调用失败 [TIMEOUT]: ZClaw request timed out"),
      ),
    });

    await expect(
      executor.executeCommand(timeoutCtx, {
        method: "POST",
        path: "/v2/radar/signals/refresh",
        body: { mode: "live_store", storeId: "store-1", externalStoreId: "27931722547941" },
      }),
    ).rejects.not.toBeInstanceOf(PausedAuthError);
  });
});
