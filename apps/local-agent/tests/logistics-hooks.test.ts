import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createRealLogisticsHooks } from "../src/capabilities/logistics-hooks.js";
import { PausedAuthError } from "../src/errors.js";
import { KeyedMutex } from "../src/locks.js";
import {
  buildHistoricalColorSlugMap,
  matchShopmellCandidate,
  parseOrderItemSpec,
} from "../src/logistics/shopmell-product-matcher.js";
import { LogisticsLoginRequiredError, type LogisticsAutomation } from "../src/logistics/types.js";
import type { JobExecutionContext, WorkerApiPort } from "../src/types.js";

function createTestContext(
  profileDir: string,
  overrides: Partial<WorkerApiPort> = {},
): JobExecutionContext {
  const workerApi = {
    heartbeat: vi.fn(),
    claimNextJob: vi.fn(),
    reportProgress: vi.fn().mockResolvedValue({}),
    completeJob: vi.fn(),
    failJob: vi.fn(),
    uploadMedia: vi.fn(),
    downloadMedia: vi.fn(),
    getCollectionBatch: vi.fn(),
    submitCollectedProduct: vi.fn(),
    getLogisticsInboundExport: vi.fn().mockResolvedValue({
      exportId: "exp-1",
      runId: "run-1",
      fileName: "inbound.xlsx",
      rowCount: 1,
      importStatus: "generated",
      rows: [{ orderNo: "GSU-1", carrier: "YTO", tracking: "YT1", quantity: 1 }],
      fileContentBase64: Buffer.from("fake-xlsx-bytes").toString("base64"),
      settings: { shopmellHeadless: true },
    }),
    getLogisticsBindContext: vi.fn().mockResolvedValue({
      settings: { shopmellHeadless: true },
      historicalColorPairs: [{ orderSku: "SPU100-黑色-38", matchedSku0: "SPU100_black_38" }],
    }),
    prepareLogisticsSyncRun: vi.fn().mockResolvedValue({
      started: true,
      run: null,
      settings: { shopmellHeadless: true },
      historicalColorPairs: [],
      miaoshouSourceMode: "browser",
    }),
    updateLogisticsSyncNode: vi.fn().mockResolvedValue({ ok: true }),
    ingestLogisticsSyncMiaoshou: vi.fn().mockResolvedValue({
      counts: {
        sourceCount: 1,
        linkedCount: 0,
        updatedCount: 0,
        unchangedCount: 0,
        pendingCount: 1,
        errorCount: 0,
      },
      export: {
        exportId: "exp-1",
        fileName: "inbound.xlsx",
        rowCount: 1,
        rows: [{ orderNo: "GSU-1", carrier: "YTO", tracking: "YT1", quantity: 1 }],
        fileContentBase64: Buffer.from("fake-xlsx-bytes").toString("base64"),
      },
    }),
    prepareLogisticsRefreshRun: vi.fn().mockResolvedValue({
      needsBrowserMiaoshou: false,
      settings: { shopmellHeadless: true },
      counts: {
        checkedExportCount: 1,
        checkedOrderCount: 1,
        updatedOrderCount: 1,
        shopmellUpdatedCount: 0,
        errorCount: 0,
      },
      shopmellUpdates: [
        { orderNo: "GSU-1", carrier: "SF", tracking: "SF2", previousTracking: "YT1" },
      ],
    }),
    applyLogisticsRefreshWaybills: vi.fn().mockResolvedValue({
      shopmellUpdatedCount: 1,
      errorCount: 0,
    }),
    ...overrides,
  } as unknown as WorkerApiPort;

  return {
    job: {
      id: "job-1",
      type: "logistics.sync_run",
      capability: "shopmell",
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
      capabilities: ["shopmell"],
      profileDir,
      headless: true,
      pollIntervalMs: 1000,
      heartbeatIntervalMs: 5000,
      leaseSeconds: 60,
      leaseRenewIntervalMs: 15000,
      maxConcurrency: 1,
      ziniaoBin: "ziniao-cli",
    },
    workerApi,
    locks: new KeyedMutex(),
    browsers: { acquireSession: vi.fn(), closeAll: vi.fn().mockResolvedValue(undefined) },
    ziniao: {
      openStore: vi.fn(),
      verifyStoreConnection: vi.fn(),
      openPublishingPage: vi.fn(),
      confirmAuthorization: vi.fn(),
      runMarketAnalysis: vi.fn(),
    },
    signal: new AbortController().signal,
    reportProgress: vi.fn().mockResolvedValue(undefined),
  };
}

describe("shopmell-product-matcher", () => {
  it("matches deterministic color synonyms and sizes", async () => {
    const order = parseOrderItemSpec("SPU123456-黑色-38");
    expect(order).not.toBeNull();
    const res = await matchShopmellCandidate(order!, [
      { sku0: "SPU123456_black_38", spsku: "SP-BLK-38", specText: "Black;38" },
      { sku0: "SPU123456_white_38", spsku: "SP-WHT-38", specText: "White;38" },
    ]);
    expect(res.status).toBe("matched");
    if (res.status === "matched") {
      expect(res.candidate.spsku).toBe("SP-BLK-38");
    }
  });

  it("builds historical color slug map for unambiguous pairs", () => {
    const map = buildHistoricalColorSlugMap([
      { orderSku: "SPU100-米白-37", matchedSku0: "SPU100_cream_37" },
      { orderSku: "SPU100-米白-38", matchedSku0: "SPU100_cream_38" },
    ]);
    expect(map.get("spu100::米白")).toBe("cream");
  });
});

describe("createRealLogisticsHooks", () => {
  it("connects system and pauses with PausedAuthError when login required", async () => {
    const dir = await mkdtemp(join(tmpdir(), "eca-logistics-test-"));
    try {
      const connect = vi
        .fn()
        .mockResolvedValueOnce("needs_login")
        .mockResolvedValueOnce("needs_login");
      const hooks = createRealLogisticsHooks({
        createAutomation: () => ({ connect, collectMiaoshou: vi.fn() }),
      });
      await expect(
        hooks.onConnectSystem!(createTestContext(dir), { system: "shopmell" }),
      ).rejects.toBeInstanceOf(PausedAuthError);

      connect.mockReset().mockResolvedValue("connected");
      const res = await hooks.onConnectSystem!(createTestContext(dir), { system: "shopmell" });
      expect(res.status).toBe("connected");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("runs import, bind, sync, and refresh hooks end-to-end with fake automation", async () => {
    const dir = await mkdtemp(join(tmpdir(), "eca-logistics-e2e-"));
    try {
      const automation: LogisticsAutomation = {
        connect: vi.fn().mockResolvedValue("connected"),
        collectMiaoshou: vi.fn().mockResolvedValue([
          {
            orderNo: "GSU-1",
            purchaseNos: ["PO-1"],
            quantity: 1,
            carrier: "YTO",
            tracking: "YT1",
          },
        ]),
        importShopmellInboundExcel: vi.fn().mockResolvedValue({ detail: "imported 1" }),
        syncShopmellOrders: vi.fn().mockResolvedValue({ detail: "synced orders" }),
        bindShopmellOrderProducts: vi.fn().mockResolvedValue([
          {
            orderNo: "GSU-1",
            orderSku: "SPU100-黑色-38",
            spu: "SPU100",
            matchedSku0: "SPU100_black_38",
            matchedSpsku: "SP-1",
            status: "bound",
            detail: "matched",
          },
        ]),
        onlineFulfillShopmellOrders: vi.fn().mockResolvedValue({
          fulfilledOrderNos: ["GSU-1"],
          alreadyFulfilledOrderNos: [],
          failedItems: [],
          detail: "fulfilled 1",
        }),
        syncShopmellWaybills: vi.fn().mockResolvedValue([
          { orderNo: "GSU-1", status: "synced", planNo: "PLAN-1", detail: "ok" },
        ]),
      };
      const hooks = createRealLogisticsHooks({ createAutomation: () => automation });
      const ctx = createTestContext(dir);

      const imported = await hooks.onImportInbound!(ctx, { exportId: "exp-1" });
      expect(imported.importStatus).toBe("imported");
      expect(automation.importShopmellInboundExcel).toHaveBeenCalledOnce();

      const bound = await hooks.onBindRun!(ctx, { bindId: "bind-1", orderNos: ["GSU-1"] });
      expect(bound.status).toBe("completed");
      expect(bound.fulfillSummary).toBe("fulfilled 1");

      const synced = await hooks.onSyncRun!(ctx, { runId: "run-1" });
      expect(synced.status).toBe("completed");
      expect(ctx.workerApi.updateLogisticsSyncNode).toHaveBeenCalled();

      const refreshed = await hooks.onRefreshRun!(ctx, { refreshId: "ref-1" });
      expect(refreshed.status).toBe("completed");
      expect(refreshed.shopmellUpdatedCount).toBe(1);
      expect(ctx.workerApi.applyLogisticsRefreshWaybills).toHaveBeenCalledWith("ref-1", {
        results: [{ orderNo: "GSU-1", status: "synced", planNo: "PLAN-1", detail: "ok" }],
      });

      // Login error during refresh records needs_login failure and throws PausedAuthError
      (automation.syncShopmellWaybills as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
        new LogisticsLoginRequiredError("shopmell", "need login"),
      );
      await expect(
        hooks.onRefreshRun!(ctx, { refreshId: "ref-2" }),
      ).rejects.toBeInstanceOf(PausedAuthError);
      expect(ctx.workerApi.applyLogisticsRefreshWaybills).toHaveBeenCalledWith("ref-2", {
        failure: {
          orderNos: ["GSU-1"],
          status: "needs_login",
          detail: "need login",
        },
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
