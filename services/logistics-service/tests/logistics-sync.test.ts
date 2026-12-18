import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { openAsyncServiceDatabase, type AsyncServiceDatabase } from "@commerce/service-runtime";
import { logisticsServiceDefinition } from "../src/definition.js";
import { createInboundExport, createSyncRun, getSyncRun, listBindRuns, listConnections, listInboundExports, migrateLogistics, prepareRetrySyncRun } from "../src/logistics-store.js";
import { LogisticsLoginRequiredError, runLogisticsSync } from "../src/logistics-sync.js";
import type { LogisticsAutomation, ProcurementLogistics, ShopmellOnlineFulfillResult } from "../src/logistics-types.js";

const databases: AsyncServiceDatabase[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (databases.length) await databases.pop()!.close();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("procurement logistics sync", () => {
  test("searches all inbound task history by any of the three identifiers", async () => {
    const database = await testDatabase();
    const historical = await createInboundExport(database, {
      runId: "historical", fileName: "historical.xlsx", filePath: "/tmp/historical.xlsx",
      rows: [{ orderNo: "GSU1HISTORIC", purchaseOrderNo: "3317000099999", tracking: "YT8000-OLD", carrier: "圆通速递", quantity: 1 }],
    }, new Date("2026-11-01T00:00:00Z"));
    for (let index = 0; index < 20; index++) {
      await createInboundExport(database, {
        runId: `recent-${index}`, fileName: `recent-${index}.xlsx`, filePath: `/tmp/recent-${index}.xlsx`,
        rows: [{ orderNo: `GSU1RECENT${index}`, tracking: `RECENT-${index}`, carrier: "圆通速递", quantity: 1 }],
      }, new Date("2026-12-01T00:00:00Z"));
    }
    expect((await listInboundExports(database)).map(({ exportId }) => exportId)).not.toContain(historical.exportId);
    for (const term of ["gsu1historic", " 3317000099999 ", "yt8000"]) {
      expect((await listInboundExports(database, undefined, term)).map(({ exportId }) => exportId)).toEqual([historical.exportId]);
    }
    expect(await listInboundExports(database, undefined, "%")).toEqual([]);
  });

  test("collects miaoshou logistics rows and generates an inbound Excel export for all valid orders", async () => {
    const database = await testDatabase();
    const exportDir = await mkdtemp(join(tmpdir(), "logistics-sync-export-"));
    tempDirs.push(exportDir);
    const automation = fakeAutomation([
      source({ orderNo: "GSU1AV51500MXXX", purchaseNos: ["3316617194199056286"], carrier: "xxx", tracking: "3316617194199056286", quantity: 1 }),
      source({ orderNo: "GSU1AD41W001KC3", purchaseNos: ["3317046241219065468"], carrier: "圆通速递", tracking: "YT7657350523152", quantity: 2 }),
    ]);
    const runId = (await createSyncRun(database, "manual", now())).runId;

    await runLogisticsSync(database, runId, automation, now, { exportDir });

    const run = await getSyncRun(database, runId);
    expect(run).toMatchObject({
      status: "completed",
      sourceCount: 2,
      updatedCount: 2,
      unchangedCount: 0,
      errorCount: 0,
      nodes: [
        {
          nodeKey: "collect_miaoshou",
          status: "completed",
          processedCount: 2,
          totalCount: 2,
          data: {
            validCount: 2,
            newExportCount: 2,
            skippedExistingCount: 0,
          },
        },
        { nodeKey: "sync_shopmell_orders", status: "skipped" },
        { nodeKey: "bind_shopmell_products", status: "skipped" },
        { nodeKey: "online_fulfill_shopmell", status: "skipped" },
        { nodeKey: "import_shopmell_inbound", status: "skipped" },
      ],
      inboundExport: {
        runId,
        rowCount: 2,
        importStatus: "generated",
        rows: [
          {
            orderNo: "GSU1AV51500MXXX",
            carrier: "xxx",
            tracking: "3316617194199056286",
            quantity: 1,
          },
          {
            orderNo: "GSU1AD41W001KC3",
            carrier: "圆通速递",
            tracking: "YT7657350523152",
            quantity: 2,
          },
        ],
      },
    });
  });

  test("skips orders that already exist in prior inbound exports and avoids creating empty exports", async () => {
    const database = await testDatabase();
    const exportDir = await mkdtemp(join(tmpdir(), "logistics-sync-dedup-"));
    tempDirs.push(exportDir);

    const firstRunId = (await createSyncRun(database, "manual", now())).runId;
    await runLogisticsSync(
      database,
      firstRunId,
      fakeAutomation([
        source({ orderNo: "GSU111", purchaseNos: ["3316598330070001095"], carrier: "韵达快递", tracking: "435451692240374" }),
      ]),
      now,
      { exportDir },
    );

    const secondRunId = (await createSyncRun(database, "manual", now())).runId;
    await runLogisticsSync(
      database,
      secondRunId,
      fakeAutomation([
        source({ orderNo: "GSU111", purchaseNos: ["3316598330070001095"], carrier: "韵达快递", tracking: "435451692240374" }),
        source({ orderNo: "GSU222", purchaseNos: ["3316598330070002222"], carrier: "xxx", tracking: "3316598330070002222", quantity: 3 }),
      ]),
      now,
      { exportDir },
    );

    const secondRun = await getSyncRun(database, secondRunId);
    expect(secondRun).toMatchObject({
      status: "completed",
      sourceCount: 2,
      updatedCount: 1,
      unchangedCount: 1,
      inboundExport: {
        runId: secondRunId,
        rowCount: 1,
        rows: [{ orderNo: "GSU222", carrier: "xxx", tracking: "3316598330070002222", quantity: 3 }],
      },
    });

    const thirdRunId = (await createSyncRun(database, "manual", now())).runId;
    await runLogisticsSync(
      database,
      thirdRunId,
      fakeAutomation([
        source({ orderNo: "GSU111", purchaseNos: ["3316598330070001095"] }),
        source({ orderNo: "GSU222", purchaseNos: ["3316598330070002222"] }),
      ]),
      now,
      { exportDir },
    );

    const thirdRun = await getSyncRun(database, thirdRunId);
    expect(thirdRun).toMatchObject({
      status: "completed",
      sourceCount: 2,
      updatedCount: 0,
      unchangedCount: 2,
      inboundExport: null,
    });
    expect(await listInboundExports(database)).toHaveLength(2);
  });

  test("backfills existing inbound exports into deduplication index during migration", async () => {
    const database = await testDatabase();
    await database.execute(`
      INSERT INTO logistics_inbound_exports (
        export_id, run_id, file_name, file_path, row_count, rows_json,
        import_status, import_detail, created_at, imported_at, updated_at
      ) VALUES (
        'legacy-exp', 'legacy-run', 'legacy.xlsx', '/tmp/legacy.xlsx', 1,
        '[{"orderNo":"GSULEGACY1","carrier":"xxx","tracking":"3316000000001","quantity":1}]',
        'generated', NULL, '2026-12-06T00:00:00.000Z', NULL, '2026-12-06T00:00:00.000Z'
      )
    `);
    await migrateLogistics(database);

    const exportDir = await mkdtemp(join(tmpdir(), "logistics-sync-migrate-"));
    tempDirs.push(exportDir);
    const runId = (await createSyncRun(database, "manual", now())).runId;
    await runLogisticsSync(
      database,
      runId,
      fakeAutomation([source({ orderNo: "GSULEGACY1", purchaseNos: ["3316000000001"] })]),
      now,
      { exportDir },
    );

    expect(await getSyncRun(database, runId)).toMatchObject({
      status: "completed",
      unchangedCount: 1,
      inboundExport: null,
    });
  });

  test("isolates orders missing purchase numbers while exporting valid new orders", async () => {
    const database = await testDatabase();
    const exportDir = await mkdtemp(join(tmpdir(), "logistics-sync-missing-po-"));
    tempDirs.push(exportDir);
    const automation = fakeAutomation([
      source({ orderNo: "GSU1AD15600MLA8", purchaseNos: [], tracking: "" }),
      source({ orderNo: "GSU123ABC", purchaseNos: ["3316598330070001095"], carrier: "韵达快递", tracking: "435451692240374", quantity: 1 }),
    ]);
    const runId = (await createSyncRun(database, "manual", now())).runId;

    await runLogisticsSync(database, runId, automation, now, { exportDir });

    expect(await getSyncRun(database, runId)).toMatchObject({
      status: "completed_with_errors",
      sourceCount: 2,
      updatedCount: 1,
      errorCount: 1,
      inboundExport: {
        runId,
        rowCount: 1,
        rows: [{ orderNo: "GSU123ABC", carrier: "韵达快递", tracking: "435451692240374", quantity: 1 }],
      },
      items: expect.arrayContaining([
        expect.objectContaining({ orderNo: "GSU1AD15600MLA8", status: "missing_purchase_no" }),
        expect.objectContaining({ orderNo: "GSU123ABC", status: "exported" }),
      ]),
    });
  });

  test("marks collect_miaoshou failed with captured rows on format validation failure", async () => {
    const database = await testDatabase();
    const automation = fakeAutomation([source({ orderNo: "INVALID-ORDER" })]);
    const runId = (await createSyncRun(database, "manual", now())).runId;

    await runLogisticsSync(database, runId, automation, now);

    expect(await getSyncRun(database, runId)).toMatchObject({
      status: "failed",
      errorDetail: "妙手订单号格式无效：INVALID-ORDER",
      nodes: [
        {
          nodeKey: "collect_miaoshou",
          status: "failed",
          processedCount: 1,
          totalCount: 1,
          errorDetail: "妙手订单号格式无效：INVALID-ORDER",
          data: {
            rawCount: 1,
            rows: [{ orderNo: "INVALID-ORDER" }],
          },
        },
        { nodeKey: "sync_shopmell_orders", status: "skipped" },
        { nodeKey: "bind_shopmell_products", status: "skipped" },
        { nodeKey: "online_fulfill_shopmell", status: "skipped" },
        { nodeKey: "import_shopmell_inbound", status: "skipped" },
      ],
    });
  });

  test("marks run as needs_login when miaoshou session expires", async () => {
    const database = await testDatabase();
    const automation: LogisticsAutomation = {
      connect: vi.fn(async () => "connected" as const),
      collectMiaoshou: vi.fn(async () => {
        throw new LogisticsLoginRequiredError("miaoshou");
      }),
    };
    const runId = (await createSyncRun(database, "manual", now())).runId;

    await runLogisticsSync(database, runId, automation, now);

    expect(await getSyncRun(database, runId)).toMatchObject({
      status: "needs_login",
      errorDetail: "妙手 ERP 登录已失效，请重新连接。",
    });
  });

  test("executes 5-node pipeline end-to-end inside one ShopMell session until inbound export is imported", async () => {
    const database = await testDatabase();
    const exportDir = await mkdtemp(join(tmpdir(), "logistics-pipeline-success-"));
    tempDirs.push(exportDir);

    const syncOrders = vi.fn(async () => ({
      detail: "已触发 ShopMell 同步 7 个店铺（最近30天）订单。",
      selectedStoreCount: 7,
      dateRangeLabel: "最近30天",
    }));
    const bindMetrics = { orderSearches: 1, orderSearchMs: 120, productSearchMs: 250, matchMs: 5, confirmMs: 140 };
    const bindOrderProducts = vi.fn(async (opts?: {
      orderNos?: string[];
      onMetrics?: (metrics: typeof bindMetrics) => void;
      onProgress?: (p: { processed: number; total?: number; summary?: string }) => Promise<void> | void;
    }) => {
      await opts?.onProgress?.({ processed: 1, total: 1, summary: "正在绑定 1/1…" });
      opts?.onMetrics?.(bindMetrics);
      return [
        {
          orderNo: "GSU1ORDER1",
          orderSku: "829765886774 - Black-CN36",
          spu: "829765886774",
          matchedSku0: "829765886774_heise_36",
          status: "bound" as const,
          detail: "精确匹配 829765886774_heise_36",
        },
      ];
    });
    const onlineFulfillOrders = vi.fn(async () => ({
      fulfilledOrderNos: ["GSU1ORDER1"],
      alreadyFulfilledOrderNos: [],
      failedItems: [],
      detail: "已执行线上履行 1 单。",
    }));
    const importInboundExcel = vi.fn(async () => ({ detail: "1个入库单创建成功" }));

    const automation: LogisticsAutomation = {
      connect: vi.fn(async () => "connected" as const),
      collectMiaoshou: vi.fn(async () => [
        source({ orderNo: "GSU1ORDER1", purchaseNos: ["3317224008266001095"], carrier: "xxx", tracking: "3317224008266001095" }),
      ]),
      runShopmellOrdersSession: vi.fn(async (work) => work({
        syncOrders,
        bindOrderProducts,
        onlineFulfillOrders,
        importInboundExcel,
      })),
    };

    const runId = (await createSyncRun(database, "manual", now())).runId;
    await runLogisticsSync(database, runId, automation, now, { exportDir });

    expect(syncOrders).toHaveBeenCalledOnce();
    expect(bindOrderProducts).toHaveBeenCalledWith(expect.objectContaining({ orderNos: ["GSU1ORDER1"] }));
    expect(onlineFulfillOrders).toHaveBeenCalledWith({ orderNos: ["GSU1ORDER1"] });
    expect(importInboundExcel).toHaveBeenCalledOnce();

    const run = await getSyncRun(database, runId);
    expect(run).toMatchObject({
      status: "completed",
      inboundExport: {
        importStatus: "imported",
        importDetail: "1个入库单创建成功",
      },
      nodes: [
        { nodeKey: "collect_miaoshou", status: "completed" },
        { nodeKey: "sync_shopmell_orders", status: "completed", processedCount: 7, totalCount: 7 },
        { nodeKey: "bind_shopmell_products", status: "completed", processedCount: 1, totalCount: 1, data: { metrics: bindMetrics } },
        { nodeKey: "online_fulfill_shopmell", status: "completed", processedCount: 1, totalCount: 1, summary: "已执行线上履行 1 单。" },
        { nodeKey: "import_shopmell_inbound", status: "completed", summary: "1个入库单创建成功" },
      ],
    });
    const bindRuns = await listBindRuns(database);
    expect(bindRuns).toHaveLength(1);
    expect(bindRuns[0]).toMatchObject({
      trigger: "export",
      exportId: run?.inboundExport?.exportId,
      status: "completed",
      boundCount: 1,
    });
  });

  test("blocks ShopMell Excel import when any order item fails or skips binding", async () => {
    const database = await testDatabase();
    const exportDir = await mkdtemp(join(tmpdir(), "logistics-pipeline-block-"));
    tempDirs.push(exportDir);

    const importInboundExcel = vi.fn(async () => ({ detail: "should not import" }));
    const automation: LogisticsAutomation = {
      connect: vi.fn(async () => "connected" as const),
      collectMiaoshou: vi.fn(async () => [
        source({ orderNo: "GSU1ORDER1", purchaseNos: ["3317224008266001095"] }),
      ]),
      runShopmellOrdersSession: vi.fn(async (work) => work({
        syncOrders: vi.fn(async () => ({ detail: "已同步" })),
        bindOrderProducts: vi.fn(async () => [
          {
            orderNo: "GSU1ORDER1",
            orderSku: "829765886774 - Unknown-CN36",
            status: "failed" as const,
            detail: "同货号同尺码下未匹配到颜色",
          },
        ]),
        importInboundExcel,
      })),
    };

    const runId = (await createSyncRun(database, "manual", now())).runId;
    await runLogisticsSync(database, runId, automation, now, { exportDir });

    expect(importInboundExcel).not.toHaveBeenCalled();
    const run = await getSyncRun(database, runId);
    expect(run).toMatchObject({
      status: "completed_with_errors",
      errorCount: 1,
      inboundExport: {
        importStatus: "generated",
      },
      nodes: [
        { nodeKey: "collect_miaoshou", status: "completed" },
        { nodeKey: "sync_shopmell_orders", status: "completed" },
        { nodeKey: "bind_shopmell_products", status: "failed" },
        { nodeKey: "online_fulfill_shopmell", status: "skipped" },
        { nodeKey: "import_shopmell_inbound", status: "skipped" },
      ],
    });
  });

  test("blocks inbound Excel import when online fulfillment fails", async () => {
    const database = await testDatabase();
    const exportDir = await mkdtemp(join(tmpdir(), "logistics-pipeline-fulfill-block-"));
    tempDirs.push(exportDir);

    const importInboundExcel = vi.fn(async () => ({ detail: "should not import" }));
    const automation: LogisticsAutomation = {
      connect: vi.fn(async () => "connected" as const),
      collectMiaoshou: vi.fn(async () => [
        source({ orderNo: "GSU1ORDER1", purchaseNos: ["3317224008266001095"] }),
      ]),
      runShopmellOrdersSession: vi.fn(async (work) => work({
        syncOrders: vi.fn(async () => ({ detail: "已同步" })),
        bindOrderProducts: vi.fn(async () => [
          {
            orderNo: "GSU1ORDER1",
            orderSku: "829765886774 - Black-CN36",
            spu: "829765886774",
            matchedSku0: "829765886774_heise_36",
            status: "bound" as const,
            detail: "精确匹配",
          },
        ]),
        onlineFulfillOrders: vi.fn(async () => ({
          fulfilledOrderNos: [],
          alreadyFulfilledOrderNos: [],
          failedItems: [{ orderNo: "GSU1ORDER1", detail: "线上履行失败：库存不足" }],
          detail: "已执行线上履行 0 单，失败 1 单。",
        })),
        importInboundExcel,
      })),
    };

    const runId = (await createSyncRun(database, "manual", now())).runId;
    await runLogisticsSync(database, runId, automation, now, { exportDir });

    expect(importInboundExcel).not.toHaveBeenCalled();
    const run = await getSyncRun(database, runId);
    expect(run).toMatchObject({
      status: "completed_with_errors",
      inboundExport: { importStatus: "generated" },
      nodes: [
        { nodeKey: "collect_miaoshou", status: "completed" },
        { nodeKey: "sync_shopmell_orders", status: "completed" },
        { nodeKey: "bind_shopmell_products", status: "completed" },
        { nodeKey: "online_fulfill_shopmell", status: "failed" },
        { nodeKey: "import_shopmell_inbound", status: "skipped" },
      ],
    });
  });

  test("marks ShopMell node failed, skips remaining nodes, and records needs_login when ShopMell login expires", async () => {
    const database = await testDatabase();
    const exportDir = await mkdtemp(join(tmpdir(), "logistics-pipeline-login-"));
    tempDirs.push(exportDir);

    const automation: LogisticsAutomation = {
      connect: vi.fn(async () => "connected" as const),
      collectMiaoshou: vi.fn(async () => [
        source({ orderNo: "GSU1ORDER1", purchaseNos: ["3317224008266001095"] }),
      ]),
      runShopmellOrdersSession: vi.fn(async () => {
        throw new LogisticsLoginRequiredError("shopmell");
      }),
    };

    const runId = (await createSyncRun(database, "manual", now())).runId;
    await runLogisticsSync(database, runId, automation, now, { exportDir });

    const run = await getSyncRun(database, runId);
    expect(run).toMatchObject({
      status: "needs_login",
      errorDetail: "ShopMell 登录已失效，请重新连接。",
      nodes: [
        { nodeKey: "collect_miaoshou", status: "completed" },
        { nodeKey: "sync_shopmell_orders", status: "failed" },
        { nodeKey: "bind_shopmell_products", status: "skipped" },
        { nodeKey: "online_fulfill_shopmell", status: "skipped" },
        { nodeKey: "import_shopmell_inbound", status: "skipped" },
      ],
    });
    const connections = await listConnections(database);
    expect(connections.find((c) => c.system === "shopmell")?.status).toBe("needs_login");
  });

  test("retries failed sync_shopmell_orders node without re-collecting miaoshou and finishes remaining nodes", async () => {
    const database = await testDatabase();
    const exportDir = await mkdtemp(join(tmpdir(), "logistics-pipeline-retry-sync-"));
    tempDirs.push(exportDir);

    const collectMiaoshou = vi.fn(async () => [
      source({ orderNo: "GSU1RETRY01", purchaseNos: ["3317224008266001095"], carrier: "xxx", tracking: "3317224008266001095" }),
    ]);
    const syncOrders = vi.fn(async () => ({
      detail: "已触发 ShopMell 同步 7 个店铺（最近30天）订单。",
      selectedStoreCount: 7,
      dateRangeLabel: "最近30天",
    })).mockRejectedValueOnce(new Error("ShopMell 同步店铺订单未选中任何店铺，请检查 SHEIN 店铺列表。"));
    const bindOrderProducts = vi.fn(async () => [
      {
        orderNo: "GSU1RETRY01",
        orderSku: "829765886774 - Black-CN36",
        spu: "829765886774",
        matchedSku0: "829765886774_heise_36",
        status: "bound" as const,
        detail: "精确匹配",
      },
    ]);
    const onlineFulfillOrders = vi.fn(async () => ({
      fulfilledOrderNos: ["GSU1RETRY01"],
      alreadyFulfilledOrderNos: [],
      failedItems: [],
      detail: "已执行线上履行 1 单。",
    }));
    const importInboundExcel = vi.fn(async () => ({ detail: "1个入库单创建成功" }));

    const automation: LogisticsAutomation = {
      connect: vi.fn(async () => "connected" as const),
      collectMiaoshou,
      runShopmellOrdersSession: vi.fn(async (work) => work({
        syncOrders,
        bindOrderProducts,
        onlineFulfillOrders,
        importInboundExcel,
      })),
    };

    const runId = (await createSyncRun(database, "manual", now())).runId;
    await runLogisticsSync(database, runId, automation, now, { exportDir });

    const failedRun = await getSyncRun(database, runId);
    expect(failedRun).toMatchObject({
      status: "failed",
      nodes: [
        { nodeKey: "collect_miaoshou", status: "completed" },
        { nodeKey: "sync_shopmell_orders", status: "failed" },
        { nodeKey: "bind_shopmell_products", status: "skipped" },
        { nodeKey: "online_fulfill_shopmell", status: "skipped" },
        { nodeKey: "import_shopmell_inbound", status: "skipped" },
      ],
    });
    expect(bindOrderProducts).not.toHaveBeenCalled();

    const prepared = await prepareRetrySyncRun(database, runId, "sync_shopmell_orders", now());
    expect(prepared).toEqual({ ok: true, runId, nodeKey: "sync_shopmell_orders" });

    await runLogisticsSync(database, runId, automation, now, {
      exportDir,
      startFromNodeKey: "sync_shopmell_orders",
    });

    expect(collectMiaoshou).toHaveBeenCalledTimes(1);
    expect(syncOrders).toHaveBeenCalledTimes(2);
    expect(bindOrderProducts).toHaveBeenCalledTimes(1);
    expect(onlineFulfillOrders).toHaveBeenCalledTimes(1);
    expect(importInboundExcel).toHaveBeenCalledTimes(1);

    const recoveredRun = await getSyncRun(database, runId);
    expect(recoveredRun).toMatchObject({
      status: "completed",
      errorCount: 0,
      errorDetail: null,
      inboundExport: { importStatus: "imported" },
      nodes: [
        { nodeKey: "collect_miaoshou", status: "completed" },
        { nodeKey: "sync_shopmell_orders", status: "completed", errorDetail: null },
        { nodeKey: "bind_shopmell_products", status: "completed", errorDetail: null },
        { nodeKey: "online_fulfill_shopmell", status: "completed", errorDetail: null },
        { nodeKey: "import_shopmell_inbound", status: "completed", errorDetail: null },
      ],
    });
  });

  test("retries failed online_fulfill_shopmell node without re-running prior nodes and clears block error", async () => {
    const database = await testDatabase();
    const exportDir = await mkdtemp(join(tmpdir(), "logistics-pipeline-retry-fulfill-"));
    tempDirs.push(exportDir);

    const collectMiaoshou = vi.fn(async () => [
      source({ orderNo: "GSU1RETRY02", purchaseNos: ["3317224008266001096"], carrier: "xxx", tracking: "3317224008266001096" }),
    ]);
    const syncOrders = vi.fn(async () => ({ detail: "已同步 7 个店铺。" }));
    const bindOrderProducts = vi.fn(async () => [
      {
        orderNo: "GSU1RETRY02",
        orderSku: "829765886774 - Black-CN36",
        spu: "829765886774",
        matchedSku0: "829765886774_heise_36",
        status: "bound" as const,
        detail: "精确匹配",
      },
    ]);
    const onlineFulfillOrders = vi.fn(async (): Promise<ShopmellOnlineFulfillResult> => ({
      fulfilledOrderNos: ["GSU1RETRY02"],
      alreadyFulfilledOrderNos: [],
      failedItems: [],
      detail: "已执行线上履行 1 单。",
    })).mockResolvedValueOnce({
      fulfilledOrderNos: [],
      alreadyFulfilledOrderNos: [],
      failedItems: [{ orderNo: "GSU1RETRY02", detail: "请先完成校验" }],
      detail: "已执行线上履行 0 单，失败 1 单。",
    });
    const importInboundExcel = vi.fn(async () => ({ detail: "1个入库单创建成功" }));

    const automation: LogisticsAutomation = {
      connect: vi.fn(async () => "connected" as const),
      collectMiaoshou,
      runShopmellOrdersSession: vi.fn(async (work) => work({
        syncOrders,
        bindOrderProducts,
        onlineFulfillOrders,
        importInboundExcel,
      })),
    };

    const runId = (await createSyncRun(database, "manual", now())).runId;
    await runLogisticsSync(database, runId, automation, now, { exportDir });

    expect(importInboundExcel).not.toHaveBeenCalled();

    const prepared = await prepareRetrySyncRun(database, runId, "online_fulfill_shopmell", now());
    expect(prepared).toEqual({ ok: true, runId, nodeKey: "online_fulfill_shopmell" });

    await runLogisticsSync(database, runId, automation, now, {
      exportDir,
      startFromNodeKey: "online_fulfill_shopmell",
    });

    expect(collectMiaoshou).toHaveBeenCalledTimes(1);
    expect(syncOrders).toHaveBeenCalledTimes(1);
    expect(bindOrderProducts).toHaveBeenCalledTimes(1);
    expect(onlineFulfillOrders).toHaveBeenCalledTimes(2);
    expect(importInboundExcel).toHaveBeenCalledTimes(1);

    const recoveredRun = await getSyncRun(database, runId);
    expect(recoveredRun).toMatchObject({
      status: "completed",
      errorCount: 0,
      errorDetail: null,
      inboundExport: { importStatus: "imported" },
      nodes: [
        { nodeKey: "collect_miaoshou", status: "completed" },
        { nodeKey: "sync_shopmell_orders", status: "completed" },
        { nodeKey: "bind_shopmell_products", status: "completed" },
        { nodeKey: "online_fulfill_shopmell", status: "completed", errorDetail: null },
        { nodeKey: "import_shopmell_inbound", status: "completed", errorDetail: null },
      ],
    });
  });

  test("upgrades historical 4-node failed sync run to 5 nodes on retry", async () => {
    const database = await testDatabase();
    const exportDir = await mkdtemp(join(tmpdir(), "logistics-pipeline-legacy4-"));
    tempDirs.push(exportDir);

    const runId = (await createSyncRun(database, "manual", now())).runId;
    await runLogisticsSync(
      database,
      runId,
      {
        connect: vi.fn(async () => "connected" as const),
        collectMiaoshou: vi.fn(async () => [
          source({ orderNo: "GSU1LEGACY4", purchaseNos: ["3317224008266001097"], carrier: "xxx", tracking: "3317224008266001097" }),
        ]),
        syncShopmellOrders: vi.fn(async () => {
          throw new Error("ShopMell 同步店铺订单未选中任何店铺。");
        }),
      },
      now,
      { exportDir },
    );
    // Simulate pre-online_fulfill 4-node database layout (no online_fulfill_shopmell, import at order 4).
    await database.execute(`DELETE FROM logistics_sync_nodes WHERE run_id = $1 AND node_key = 'online_fulfill_shopmell'`, [runId]);
    await database.execute(`UPDATE logistics_sync_nodes SET node_order = 4 WHERE run_id = $1 AND node_key = 'import_shopmell_inbound'`, [runId]);

    const prepared = await prepareRetrySyncRun(database, runId, "sync_shopmell_orders", now());
    expect(prepared).toEqual({ ok: true, runId, nodeKey: "sync_shopmell_orders" });

    const onlineFulfillOrders = vi.fn(async (): Promise<ShopmellOnlineFulfillResult> => ({
      fulfilledOrderNos: ["GSU1LEGACY4"],
      alreadyFulfilledOrderNos: [],
      failedItems: [],
      detail: "已执行线上履行 1 单。",
    }));
    const importInboundExcel = vi.fn(async () => ({ detail: "1个入库单创建成功" }));

    await runLogisticsSync(
      database,
      runId,
      {
        connect: vi.fn(async () => "connected" as const),
        collectMiaoshou: vi.fn(async () => []),
        runShopmellOrdersSession: vi.fn(async (work) => work({
          syncOrders: vi.fn(async () => ({ detail: "已同步 7 个店铺。" })),
          bindOrderProducts: vi.fn(async () => [{
            orderNo: "GSU1LEGACY4",
            orderSku: "829765886774 - Black-CN36",
            spu: "829765886774",
            matchedSku0: "829765886774_heise_36",
            status: "bound" as const,
            detail: "精确匹配",
          }]),
          onlineFulfillOrders,
          importInboundExcel,
        })),
      },
      now,
      { exportDir, startFromNodeKey: "sync_shopmell_orders" },
    );

    expect(onlineFulfillOrders).toHaveBeenCalledTimes(1);
    expect(importInboundExcel).toHaveBeenCalledTimes(1);
    expect(await getSyncRun(database, runId)).toMatchObject({
      status: "completed",
      inboundExport: { importStatus: "imported" },
      nodes: [
        { nodeKey: "collect_miaoshou", nodeOrder: 1, status: "completed" },
        { nodeKey: "sync_shopmell_orders", nodeOrder: 2, status: "completed" },
        { nodeKey: "bind_shopmell_products", nodeOrder: 3, status: "completed" },
        { nodeKey: "online_fulfill_shopmell", nodeOrder: 4, status: "completed" },
        { nodeKey: "import_shopmell_inbound", nodeOrder: 5, status: "completed" },
      ],
    });
  });
});

let syncDbSeq = 0;

async function testDatabase(): Promise<AsyncServiceDatabase> {
  syncDbSeq += 1;
  const database = await openAsyncServiceDatabase(logisticsServiceDefinition, {
    dataDir: `/tmp/logistics-sync-test-${syncDbSeq}`,
  });
  await migrateLogistics(database);
  databases.push(database);
  return database;
}

function source(overrides: Partial<ProcurementLogistics> = {}): ProcurementLogistics {
  return {
    orderNo: "GSU123ABC",
    purchaseNos: ["3316598330070001095"],
    quantity: 1,
    carrier: "xxx",
    tracking: "3316598330070001095",
    ...overrides,
  };
}

function fakeAutomation(rows: ProcurementLogistics[]): LogisticsAutomation {
  return {
    connect: vi.fn(async () => "connected" as const),
    collectMiaoshou: vi.fn(async () => rows),
  };
}

function now(): Date {
  return new Date("2026-11-19T04:00:00.000Z");
}
