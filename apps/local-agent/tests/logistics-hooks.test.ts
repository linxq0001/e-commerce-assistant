import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createRealLogisticsHooks } from "../src/capabilities/logistics-hooks.js";
import {
  createBrowserLogisticsAutomation,
  uniqueWaybillPlan,
} from "../src/logistics/browser-automation.js";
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
      importStatus: "importing",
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
      expect(bound.fulfillSummary).toBeUndefined();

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

  it("serializes logistics browser lifecycle with the browser:cloak lock", async () => {
    const locks = new KeyedMutex();
    const events: string[] = [];
    let releaseHolder!: () => void;
    const holderDone = new Promise<void>((resolve) => {
      releaseHolder = resolve;
    });

    const holder = locks.runExclusive("browser:cloak", async () => {
      events.push("holder:start");
      await holderDone;
      events.push("holder:end");
    });

    const fakePage = {
      isClosed: () => false,
      bringToFront: vi.fn().mockResolvedValue(undefined),
      goto: vi.fn().mockResolvedValue(undefined),
      url: () => "https://erp.shopmell.com/#/wms/put-in",
      locator: () => ({
        count: async () => 1,
        first: () => ({ isVisible: async () => true }),
      }),
    };
    const fakeContext = {
      pages: () => [fakePage],
      newPage: vi.fn().mockResolvedValue(fakePage),
      cookies: vi.fn().mockResolvedValue([]),
      close: vi.fn().mockImplementation(async () => {
        events.push("logistics:close");
      }),
    };

    const automation = createBrowserLogisticsAutomation(
      {
        async open() {
          events.push("logistics:open");
          return fakeContext as never;
        },
      },
      {
        headlessCheckMs: 50,
        runExclusive: (fn) => locks.runExclusive("browser:cloak", fn),
      },
    );

    const connectPromise = automation.connect("shopmell", false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(events).toEqual(["holder:start"]);

    releaseHolder();
    await holder;
    await connectPromise;

    expect(events).toEqual([
      "holder:start",
      "holder:end",
      "logistics:open",
      "logistics:close",
    ]);
  });

  it("skips ingestLogisticsSyncMiaoshou when existingExport is already present on retry", async () => {
    const dir = await mkdtemp(join(tmpdir(), "eca-logistics-retry-"));
    try {
      const existingExport = {
        exportId: "exp-existing",
        fileName: "existing.xlsx",
        rowCount: 1,
        rows: [{ orderNo: "GSU-1", carrier: "YTO", tracking: "YT1", quantity: 1 }],
        fileContentBase64: Buffer.from("fake-xlsx-bytes").toString("base64"),
      };
      const automation: LogisticsAutomation = {
        connect: vi.fn().mockResolvedValue("connected"),
        collectMiaoshou: vi.fn().mockResolvedValue([]),
        syncShopmellOrders: vi.fn().mockResolvedValue({ detail: "synced" }),
        bindShopmellOrderProducts: vi.fn().mockResolvedValue([
          {
            orderNo: "GSU-1",
            itemIndex: 0,
            orderSku: "SPU-1",
            spec: "38",
            status: "already_bound",
            detail: "ok",
          },
        ]),
        onlineFulfillShopmellOrders: vi.fn().mockResolvedValue({
          fulfilledOrderNos: ["GSU-1"],
          alreadyFulfilledOrderNos: [],
          failedItems: [],
          detail: "fulfilled",
        }),
        importShopmellInboundExcel: vi.fn().mockResolvedValue({
          fileName: "existing.xlsx",
          rowCount: 1,
          detail: "imported",
        }),
      };
      const hooks = createRealLogisticsHooks({ createAutomation: () => automation });
      const ctx = createTestContext(dir, {
        prepareLogisticsSyncRun: vi.fn().mockResolvedValue({
          started: true,
          run: { sourceCount: 5, nodes: [{ nodeKey: "sync_shopmell_orders", status: "completed" }] },
          settings: { shopmellHeadless: true },
          historicalColorPairs: [],
          miaoshouSourceMode: "openapi",
          existingExport,
        }),
      });

      const result = await hooks.onSyncRun!(ctx, { runId: "run-retry" });
      expect(result.status).toBe("completed");
      expect(ctx.workerApi.ingestLogisticsSyncMiaoshou).not.toHaveBeenCalled();
      expect(automation.collectMiaoshou).not.toHaveBeenCalled();
      expect(automation.syncShopmellOrders).not.toHaveBeenCalled();
      expect(result.sourceCount).toBe(5);
      expect(automation.importShopmellInboundExcel).toHaveBeenCalledOnce();
      expect(ctx.workerApi.updateLogisticsSyncNode).toHaveBeenCalledWith(
        "run-retry",
        expect.objectContaining({
          nodeKey: "online_fulfill_shopmell",
          status: "completed",
          data: expect.objectContaining({
            verifiedByShopmell: true,
            fulfilledOrderNos: ["GSU-1"],
          }),
        }),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("skips online fulfill and inbound import when any item fails binding in onSyncRun", async () => {
    const dir = await mkdtemp(join(tmpdir(), "eca-logistics-partial-bind-"));
    try {
      const onlineFulfill = vi.fn().mockResolvedValue({
        fulfilledOrderNos: ["GSU-OK"],
        alreadyFulfilledOrderNos: [],
        failedItems: [],
        detail: "fulfilled 1",
      });
      const importInbound = vi.fn().mockResolvedValue({
        fileName: "inbound.xlsx",
        rowCount: 2,
        detail: "imported",
      });
      const automation: LogisticsAutomation = {
        connect: vi.fn().mockResolvedValue("connected"),
        collectMiaoshou: vi.fn().mockResolvedValue([]),
        syncShopmellOrders: vi.fn().mockResolvedValue({ detail: "synced" }),
        bindShopmellOrderProducts: vi.fn().mockResolvedValue([
          { orderNo: "GSU-PARTIAL", itemIndex: 0, orderSku: "A", spec: "38", status: "bound", detail: "ok" },
          { orderNo: "GSU-PARTIAL", itemIndex: 1, orderSku: "B", spec: "39", status: "failed", detail: "no match" },
          { orderNo: "GSU-OK", itemIndex: 0, orderSku: "C", spec: "38", status: "already_bound", detail: "ok" },
        ]),
        onlineFulfillShopmellOrders: onlineFulfill,
        importShopmellInboundExcel: importInbound,
      };
      const hooks = createRealLogisticsHooks({ createAutomation: () => automation });
      const ctx = createTestContext(dir);

      await hooks.onSyncRun!(ctx, { runId: "run-partial" });
      expect(onlineFulfill).not.toHaveBeenCalled();
      expect(importInbound).not.toHaveBeenCalled();
      expect(ctx.workerApi.updateLogisticsSyncNode).toHaveBeenCalledWith(
        "run-partial",
        expect.objectContaining({
          nodeKey: "online_fulfill_shopmell",
          status: "skipped",
          summary: "存在未绑定成功的订单，已跳过线上履行。",
        }),
      );
      expect(ctx.workerApi.updateLogisticsSyncNode).toHaveBeenCalledWith(
        "run-partial",
        expect.objectContaining({
          nodeKey: "import_shopmell_inbound",
          status: "skipped",
          summary: "存在未绑定成功的订单，已跳过导入入库单。",
        }),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("never fulfills during manual binding", async () => {
    const dir = await mkdtemp(join(tmpdir(), "eca-logistics-bind-gate-"));
    try {
      const onlineFulfill = vi.fn().mockResolvedValue({
        fulfilledOrderNos: ["GSU-1", "GSU-2"],
        alreadyFulfilledOrderNos: [],
        failedItems: [],
        detail: "fulfilled 2",
      });
      const partialAutomation: LogisticsAutomation = {
        connect: vi.fn().mockResolvedValue("connected"),
        collectMiaoshou: vi.fn().mockResolvedValue([]),
        syncShopmellOrders: vi.fn().mockResolvedValue({ detail: "synced" }),
        bindShopmellOrderProducts: vi.fn().mockResolvedValue([
          { orderNo: "GSU-1", itemIndex: 0, orderSku: "A", spec: "38", status: "bound", detail: "ok" },
          { orderNo: "GSU-2", itemIndex: 0, orderSku: "B", spec: "39", status: "failed", detail: "no match" },
        ]),
        onlineFulfillShopmellOrders: onlineFulfill,
      };
      const ctx = createTestContext(dir);
      const partialHooks = createRealLogisticsHooks({ createAutomation: () => partialAutomation });
      const partialRes = (await partialHooks.onBindRun!(ctx, {
        bindId: "bind-partial",
        orderNos: ["GSU-1", "GSU-2"],
      })) as { status: string; fulfillSummary?: string };
      expect(onlineFulfill).not.toHaveBeenCalled();
      expect(partialRes.status).toBe("completed_with_errors");
      expect(partialRes.fulfillSummary).toBeUndefined();

      const okAutomation: LogisticsAutomation = {
        ...partialAutomation,
        bindShopmellOrderProducts: vi.fn().mockResolvedValue([
          { orderNo: "GSU-1", itemIndex: 0, orderSku: "A", spec: "38", status: "bound", detail: "ok" },
          { orderNo: "GSU-2", itemIndex: 0, orderSku: "B", spec: "39", status: "already_bound", detail: "ok" },
        ]),
      };
      const okHooks = createRealLogisticsHooks({ createAutomation: () => okAutomation });
      const okRes = (await okHooks.onBindRun!(ctx, {
        bindId: "bind-ok",
        orderNos: ["GSU-1", "GSU-2"],
      })) as { status: string; fulfillSummary?: string };
      expect(onlineFulfill).not.toHaveBeenCalled();
      expect(okRes.status).toBe("completed");
      expect(okRes.fulfillSummary).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each(["skipped", "missing", "failedFulfill", "unconfirmed"])("blocks import after %s", async (scenario) => {
    const dir = await mkdtemp(join(tmpdir(), "eca-logistics-stop-"));
    try {
      const automation: LogisticsAutomation = {
        connect: vi.fn(),
        collectMiaoshou: vi.fn().mockResolvedValue([]),
        syncShopmellOrders: vi.fn().mockResolvedValue({ detail: "ok" }),
        bindShopmellOrderProducts: vi.fn().mockResolvedValue(scenario === "missing" ? [] : [
          { orderNo: "GSU-1", status: scenario === "skipped" ? "skipped" : "bound" },
        ]),
        onlineFulfillShopmellOrders: vi.fn().mockResolvedValue({
          fulfilledOrderNos: [], alreadyFulfilledOrderNos: [],
          failedItems: scenario === "failedFulfill" ? [{ orderNo: "GSU-1" }] : [], detail: "partial",
        }),
        importShopmellInboundExcel: vi.fn(),
      };
      const ctx = createTestContext(dir);
      const hooks = createRealLogisticsHooks({ createAutomation: () => automation });
      const result = await hooks.onSyncRun!(ctx, { runId: "run" });
      expect(result.status).toBe("completed_with_errors");
      expect(automation.importShopmellInboundExcel).not.toHaveBeenCalled();
      expect(ctx.workerApi.updateLogisticsSyncNode).toHaveBeenCalledWith("run", expect.objectContaining({
        nodeKey: scenario === "skipped" || scenario === "missing" ? "bind_shopmell_products" : "online_fulfill_shopmell",
        status: "failed",
      }));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("marks the active sync node as failed when a step throws", async () => {
    const dir = await mkdtemp(join(tmpdir(), "eca-logistics-node-fail-"));
    try {
      const automation: LogisticsAutomation = {
        connect: vi.fn().mockResolvedValue("connected"),
        collectMiaoshou: vi.fn().mockResolvedValue([]),
        syncShopmellOrders: vi.fn().mockResolvedValue({ detail: "synced" }),
        bindShopmellOrderProducts: vi.fn().mockResolvedValue([
          { orderNo: "GSU-1", itemIndex: 0, orderSku: "A", spec: "38", status: "bound", detail: "ok" },
        ]),
        onlineFulfillShopmellOrders: vi.fn().mockRejectedValue(new Error("dialog exploded")),
        importShopmellInboundExcel: vi.fn(),
      };
      const hooks = createRealLogisticsHooks({ createAutomation: () => automation });
      const ctx = createTestContext(dir);

      await expect(hooks.onSyncRun!(ctx, { runId: "run-fail" })).rejects.toThrow("dialog exploded");
      expect(ctx.workerApi.updateLogisticsSyncNode).toHaveBeenCalledWith("run-fail", {
        nodeKey: "online_fulfill_shopmell",
        status: "failed",
        summary: "dialog exploded",
        errorDetail: "dialog exploded",
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("never chooses the newest plan when multiple SPF ids match", () => {
    const row = { planNo: "SPF1", text: "2026-12-24 10:00:00", index: 0 };
    expect(uniqueWaybillPlan([row, { ...row, index: 1 }])).toEqual(row);
    expect(uniqueWaybillPlan([row, { planNo: "SPF2", text: "2026-12-25 12:00:00", index: 1 }])).toBeUndefined();
    expect(uniqueWaybillPlan([{ ...row, planNo: "" }])).toBeUndefined();
  });
});
