import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { afterEach, describe, expect, test, vi } from "vitest";
import { openAsyncServiceDatabase, type AsyncServiceDatabase } from "@commerce/service-runtime";
import { logisticsServiceDefinition } from "../src/definition.js";
import { createLogisticsRefreshController } from "../src/logistics-schedule.js";
import { runLogisticsRefresh } from "../src/logistics-refresh.js";
import {
  createRefreshRun,
  createSyncRun,
  findLink,
  getInboundExport,
  getRefreshRun,
  markInboundExportStatus,
  migrateLogistics,
  updateInboundExportRows,
} from "../src/logistics-store.js";
import { LogisticsLoginRequiredError, runLogisticsSync } from "../src/logistics-sync.js";
import type {
  LogisticsAutomation,
  ProcurementLogistics,
  ProcurementLogisticsClient,
} from "../src/logistics-types.js";

const databases: AsyncServiceDatabase[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (databases.length) await databases.pop()!.close();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("scheduled inbound logistics refresh and ShopMell writeback", () => {
  test("only one concurrent importer can claim a record and imported records stay closed", async () => {
    const database = await testDatabase();
    const exportDir = await mkdtemp(join(tmpdir(), "logistics-claim-"));
    tempDirs.push(exportDir);
    const now = new Date();
    const { runId } = await createSyncRun(database, "manual", now);
    await runLogisticsSync(database, runId, fakeAutomation(), () => now, {
      exportDir, logisticsClient: fakeClient([
        { orderNo: "GSU1CLAIM", purchaseNos: ["3316000000001"], quantity: 1, carrier: "xxx", tracking: "3316000000001" },
      ]),
    });
    const { exportId } = (await getInboundExportByOrder(database, "GSU1CLAIM"))!;
    const claim = () => markInboundExportStatus(database, exportId, "importing", null, now);
    expect((await Promise.all([claim(), claim()])).filter(Boolean)).toHaveLength(1);
    await markInboundExportStatus(database, exportId, "imported", null, now);
    expect(await claim()).toBe(false);
    expect((await getInboundExport(database, exportId))?.importStatus).toBe("imported");
  });

  test("keeps confirmed records when saving the next export fails", async () => {
    const database = await testDatabase();
    const exportDir = await mkdtemp(join(tmpdir(), "logistics-partial-"));
    tempDirs.push(exportDir);
    let clock = new Date("2026-12-07T08:00:00Z");
    const now = () => clock;
    const rows = ["GSU1OLD", "GSU1OK", "GSU1CHECK"].map((orderNo, index) => ({
      orderNo, purchaseNos: ["331600000000" + index], quantity: 1, carrier: "xxx", tracking: "331600000000" + index,
    }));
    for (const batch of [rows.slice(0, 1), rows.slice(1)]) {
      const { runId } = await createSyncRun(database, "manual", clock);
      await runLogisticsSync(database, runId, fakeAutomation(), now, { exportDir, logisticsClient: fakeClient(batch) });
      const record = (await getInboundExportByOrder(database, batch[0]!.orderNo))!;
      await markInboundExportStatus(database, record.exportId, "imported", null, clock);
      clock = new Date(clock.getTime() + 60000);
    }
    const execute = database.execute.bind(database);
    let failed = false;
    vi.spyOn(database, "execute").mockImplementation(async (sql, params) => {
      const rowsJson = String(params?.[0]);
      if (!failed && sql.includes("SET rows_json") && rowsJson.includes("GSU1OLD") && rowsJson.includes('"shopmellSyncStatus":"synced"')) {
        failed = true;
        throw new Error("write failed");
      }
      return execute(sql, params);
    });
    const { refreshId } = await createRefreshRun(database, "manual", clock);
    const logisticsClient = fakeClient(rows.map((row) => ({ ...row, carrier: "韵达", tracking: "YD" + row.tracking })));
    await runLogisticsRefresh(database, refreshId, {
      now, logisticsClient,
      automation: fakeAutomation({ syncShopmellWaybills: async (items) => items.map(({ orderNo }) => ({
        orderNo, status: orderNo === "GSU1CHECK" ? "ambiguous" as const : "synced" as const,
      })) }),
    });
    const saved = (await getInboundExportByOrder(database, "GSU1OK"))!;
    expect(saved.rows.map((row) => row.shopmellSyncStatus).sort()).toEqual(["ambiguous", "synced"]);
    expect(await getRefreshRun(database, refreshId)).toMatchObject({ status: "failed", shopmellUpdatedCount: 1 });
    const retry = await createRefreshRun(database, "manual", clock);
    const syncShopmellWaybills = vi.fn(async () => []);
    await runLogisticsRefresh(database, retry.refreshId, {
      now, logisticsClient, automation: fakeAutomation({ syncShopmellWaybills }),
    });
    expect(syncShopmellWaybills).toHaveBeenCalledWith([expect.objectContaining({ orderNo: "GSU1OLD" })]);
  });

  test("updates both generated and imported export records, rewrites Excel files, and writes back imported ShopMell plans", async () => {
    const database = await testDatabase();
    const exportDir = await mkdtemp(join(tmpdir(), "logistics-refresh-"));
    tempDirs.push(exportDir);
    let clock = new Date("2026-12-07T08:00:00.000Z");

    const syncClient = fakeClient([
      { orderNo: "GSU1GEN", purchaseNos: ["3316000000001"], quantity: 1, carrier: "xxx", tracking: "3316000000001" },
    ]);
    const syncRun1 = (await createSyncRun(database, "manual", clock)).runId;
    await runLogisticsSync(database, syncRun1, fakeAutomation(), () => clock, { exportDir, logisticsClient: syncClient });

    const syncClient2 = fakeClient([
      { orderNo: "GSU1IMP", purchaseNos: ["3316000000002"], quantity: 2, carrier: "xxx", tracking: "3316000000002" },
    ]);
    clock = new Date("2026-12-07T08:10:00.000Z");
    const syncRun2 = (await createSyncRun(database, "manual", clock)).runId;
    await runLogisticsSync(database, syncRun2, fakeAutomation(), () => clock, { exportDir, logisticsClient: syncClient2 });

    const generatedExport = (await getInboundExportByOrder(database, "GSU1GEN"))!;
    const importedExport = (await getInboundExportByOrder(database, "GSU1IMP"))!;
    await markInboundExportStatus(database, importedExport.exportId, "imported", "已导入", clock);

    clock = new Date("2026-12-07T09:15:00.000Z");
    const syncShopmellWaybills = vi.fn(async (items) => items.map((item: { orderNo: string }) => ({
      orderNo: item.orderNo,
      planNo: "SPF2612070001",
      status: "synced" as const,
      detail: "已更新 ShopMell 运单",
    })));
    const refreshClient = fakeClient([
      { orderNo: "GSU1GEN", purchaseNos: ["3316000000001"], quantity: 1, carrier: "圆通速递", tracking: "YT111111" },
      { orderNo: "GSU1IMP", purchaseNos: ["3316000000002"], quantity: 2, carrier: "韵达快递", tracking: "YD222222" },
    ]);

    const { refreshId } = await createRefreshRun(database, "scheduled", clock);
    await runLogisticsRefresh(database, refreshId, {
      logisticsClient: refreshClient,
      automation: fakeAutomation({ syncShopmellWaybills }),
      now: () => clock,
    });

    expect(await getRefreshRun(database, refreshId)).toMatchObject({
      status: "completed",
      checkedExportCount: 2,
      checkedOrderCount: 2,
      updatedOrderCount: 2,
      shopmellUpdatedCount: 1,
      errorCount: 0,
    });

    // Only imported export order should be written back to ShopMell.
    expect(syncShopmellWaybills).toHaveBeenCalledTimes(1);
    expect(syncShopmellWaybills).toHaveBeenCalledWith([
      {
        orderNo: "GSU1IMP",
        purchaseOrderNo: "3316000000002",
        previousTracking: "3316000000002",
        planNo: null,
        carrier: "韵达快递",
        tracking: "YD222222",
      },
    ]);

    const updatedGen = (await getInboundExport(database, generatedExport.exportId))!;
    expect(updatedGen.rows[0]).toMatchObject({
      orderNo: "GSU1GEN",
      carrier: "圆通速递",
      tracking: "YT111111",
      purchaseOrderNo: "3316000000001",
    });
    const sheetGen = readSheetXml(await readFile(updatedGen.filePath));
    expect(sheetGen).toContain("圆通速递");
    expect(sheetGen).toContain("YT111111");

    const updatedImp = (await getInboundExport(database, importedExport.exportId))!;
    expect(updatedImp.rows[0]).toMatchObject({
      orderNo: "GSU1IMP",
      carrier: "韵达快递",
      tracking: "YD222222",
      shopmellPlanNo: "SPF2612070001",
      shopmellSyncStatus: "synced",
    });
    expect(await findLink(database, "GSU1IMP")).toMatchObject({
      orderNo: "GSU1IMP",
      purchaseOrderNo: "3316000000002",
      planNo: "SPF2612070001",
    });
  });

  test.each(["failed", "not_editable"] as const)("retries ShopMell status %s without a new tracking number", async (priorStatus) => {
    const database = await testDatabase();
    const exportDir = await mkdtemp(join(tmpdir(), "logistics-refresh-edges-"));
    tempDirs.push(exportDir);
    let clock = new Date("2026-12-07T08:00:00.000Z");

    const syncRunId = (await createSyncRun(database, "manual", clock)).runId;
    await runLogisticsSync(
      database,
      syncRunId,
      fakeAutomation(),
      () => clock,
      {
        exportDir,
        logisticsClient: fakeClient([
          { orderNo: "GSU1LOCK", purchaseNos: ["3316000000010"], quantity: 1, carrier: "xxx", tracking: "3316000000010" },
          { orderNo: "GSU1AUTH", purchaseNos: ["3316000000011"], quantity: 1, carrier: "xxx", tracking: "3316000000011" },
        ]),
      },
    );
    const exp = (await getInboundExportByOrder(database, "GSU1LOCK"))!;
    await markInboundExportStatus(database, exp.exportId, "imported", "已导入", clock);

    // 1st refresh: ShopMell login expired.
    clock = new Date("2026-12-07T09:00:00.000Z");
    const refresh1 = (await createRefreshRun(database, "scheduled", clock)).refreshId;
    await runLogisticsRefresh(database, refresh1, {
      logisticsClient: fakeClient([
        { orderNo: "GSU1LOCK", purchaseNos: ["3316000000010"], quantity: 1, carrier: "中通快递", tracking: "ZT100" },
        { orderNo: "GSU1AUTH", purchaseNos: ["3316000000011"], quantity: 1, carrier: "申通快递", tracking: "ST200" },
      ]),
      automation: fakeAutomation({
        syncShopmellWaybills: vi.fn(async () => {
          throw new LogisticsLoginRequiredError("shopmell");
        }),
      }),
      now: () => clock,
    });
    expect(await getRefreshRun(database, refresh1)).toMatchObject({
      status: "needs_login",
      updatedOrderCount: 2,
      shopmellUpdatedCount: 0,
    });

    // 2nd refresh: Miaoshou returns xxx placeholder for GSU1AUTH (must NOT downgrade ST200!),
    // ShopMell reconnects; only GSU1AUTH can be updated this time.
    clock = new Date("2026-12-07T10:00:00.000Z");
    const sync2 = vi.fn(async (items) => items.map((item: { orderNo: string }) => (
      item.orderNo === "GSU1LOCK"
        ? { orderNo: "GSU1LOCK", planNo: "SPF-LOCK", status: "failed" as const, detail: "暂未找到运单编辑入口" }
        : { orderNo: "GSU1AUTH", planNo: "SPF-AUTH", status: "synced" as const, detail: "已更新" }
    )));
    const refresh2 = (await createRefreshRun(database, "manual", clock)).refreshId;
    await runLogisticsRefresh(database, refresh2, {
      logisticsClient: fakeClient([
        { orderNo: "GSU1LOCK", purchaseNos: ["3316000000010"], quantity: 1, carrier: "中通快递", tracking: "ZT100" },
        { orderNo: "GSU1AUTH", purchaseNos: ["3316000000011"], quantity: 1, carrier: "xxx", tracking: "3316000000011" },
      ]),
      automation: fakeAutomation({ syncShopmellWaybills: sync2 }),
      now: () => clock,
    });
    expect(await getRefreshRun(database, refresh2)).toMatchObject({
      status: "completed_with_errors",
      updatedOrderCount: 0,
      shopmellUpdatedCount: 1,
    });
    const after2 = (await getInboundExport(database, exp.exportId))!;
    expect(after2.rows.find((row) => row.orderNo === "GSU1AUTH")).toMatchObject({
      carrier: "申通快递",
      tracking: "ST200",
      shopmellSyncStatus: "synced",
    });
    expect(after2.rows.find((row) => row.orderNo === "GSU1LOCK")?.shopmellSyncStatus).toBe("failed");
    if (priorStatus === "not_editable") {
      await updateInboundExportRows(database, exp.exportId, after2.rows.map((row) => row.orderNo === "GSU1LOCK"
        ? { ...row, shopmellSyncStatus: priorStatus }
        : row), clock, clock);
    }

    // No tracking change is needed to retry the pending writeback.
    clock = new Date("2026-12-07T11:00:00.000Z");
    const sync3 = vi.fn(async () => [{ orderNo: "GSU1LOCK", planNo: "SPF-LOCK", status: "synced" as const }]);
    const refresh3 = (await createRefreshRun(database, "scheduled", clock)).refreshId;
    await runLogisticsRefresh(database, refresh3, {
      logisticsClient: fakeClient([
        { orderNo: "GSU1LOCK", purchaseNos: ["3316000000010"], quantity: 1, carrier: "中通快递", tracking: "ZT100" },
      ]),
      automation: fakeAutomation({ syncShopmellWaybills: sync3 }),
      now: () => clock,
    });
    expect(sync3).toHaveBeenCalledWith([expect.objectContaining({ orderNo: "GSU1LOCK", tracking: "ZT100" })]);
    expect(await getRefreshRun(database, refresh3)).toMatchObject({ updatedOrderCount: 0, shopmellUpdatedCount: 1 });
  });

  test("hourly scheduler triggers only after 1 hour interval and drains cleanly on close", async () => {
    const database = await testDatabase();
    const exportDir = await mkdtemp(join(tmpdir(), "logistics-schedule-"));
    tempDirs.push(exportDir);
    let clock = new Date("2026-12-07T08:00:00.000Z");

    const syncRunId = (await createSyncRun(database, "manual", clock)).runId;
    await runLogisticsSync(
      database,
      syncRunId,
      fakeAutomation(),
      () => clock,
      {
        exportDir,
        logisticsClient: fakeClient([
          { orderNo: "GSU1SCH", purchaseNos: ["3316000000099"], quantity: 1, carrier: "xxx", tracking: "3316000000099" },
        ]),
      },
    );

    const client = fakeClient([
      { orderNo: "GSU1SCH", purchaseNos: ["3316000000099"], quantity: 1, carrier: "极兔速递", tracking: "JT999" },
    ]);
    const controller = createLogisticsRefreshController({
      database: () => database,
      logisticsClient: client,
      automation: fakeAutomation(),
      now: () => clock,
      refreshIntervalMs: 60 * 60_000,
    });

    // First tick runs immediately when no refresh history exists.
    expect(await controller.tick()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 25));

    // Tick 30 minutes later should skip.
    clock = new Date("2026-12-07T08:30:00.000Z");
    expect(await controller.tick()).toBe(false);

    // Tick 1 hour later should run again.
    clock = new Date("2026-12-07T09:00:00.000Z");
    expect(await controller.tick()).toBe(true);
    await controller.close();
    expect(await controller.tick()).toBe(false);
  });

  test("persists shared shopmell_plan_no links and propagates sibling planNo within the same export", async () => {
    const database = await testDatabase();
    const exportDir = await mkdtemp(join(tmpdir(), "logistics-refresh-shared-po-"));
    tempDirs.push(exportDir);
    let clock = new Date("2026-12-08T05:00:00.000Z");

    const syncRunId = (await createSyncRun(database, "manual", clock)).runId;
    await runLogisticsSync(
      database,
      syncRunId,
      fakeAutomation(),
      () => clock,
      {
        exportDir,
        logisticsClient: fakeClient([
          { orderNo: "GSU1SHARED1", purchaseNos: ["3317046061274001095"], quantity: 1, carrier: "xxx", tracking: "3317046061274001095" },
          { orderNo: "GSU1SHARED2", purchaseNos: ["3317046061274001095"], quantity: 1, carrier: "xxx", tracking: "3317046061274001095" },
        ]),
      },
    );
    const exp = (await getInboundExportByOrder(database, "GSU1SHARED1"))!;
    await markInboundExportStatus(database, exp.exportId, "imported", "已导入", clock);

    clock = new Date("2026-12-08T06:00:00.000Z");
    const syncShopmellWaybills = vi.fn(async (items) => items.map((item: { orderNo: string }) => (
      item.orderNo === "GSU1SHARED1"
        ? { orderNo: item.orderNo, planNo: "SPF261208234262", status: "synced" as const, detail: "已回写" }
        : { orderNo: item.orderNo, status: "failed" as const, detail: "首次未找到" }
    )));
    const refresh1 = (await createRefreshRun(database, "manual", clock)).refreshId;
    await runLogisticsRefresh(database, refresh1, {
      logisticsClient: fakeClient([
        { orderNo: "GSU1SHARED1", purchaseNos: ["3317046061274001095"], quantity: 1, carrier: "韵达快递", tracking: "435477406611908" },
        { orderNo: "GSU1SHARED2", purchaseNos: ["3317046061274001095"], quantity: 1, carrier: "韵达快递", tracking: "435477406611908" },
      ]),
      automation: fakeAutomation({ syncShopmellWaybills }),
      now: () => clock,
    });

    // Retry should propagate SPF261208234262 to sibling GSU1SHARED2 and persist both links without UNIQUE conflict.
    clock = new Date("2026-12-08T06:05:00.000Z");
    const syncRetry = vi.fn(async (items) => items.map((item: { orderNo: string; planNo?: string | null }) => ({
      orderNo: item.orderNo,
      planNo: item.planNo ?? "SPF261208234262",
      status: "synced" as const,
      detail: "已回写",
    })));
    const refresh2 = (await createRefreshRun(database, "manual", clock)).refreshId;
    await runLogisticsRefresh(database, refresh2, {
      logisticsClient: fakeClient([
        { orderNo: "GSU1SHARED1", purchaseNos: ["3317046061274001095"], quantity: 1, carrier: "韵达快递", tracking: "435477406611908" },
        { orderNo: "GSU1SHARED2", purchaseNos: ["3317046061274001095"], quantity: 1, carrier: "韵达快递", tracking: "435477406611908" },
      ]),
      automation: fakeAutomation({ syncShopmellWaybills: syncRetry }),
      now: () => clock,
    });

    expect(syncRetry).toHaveBeenCalledWith([
      expect.objectContaining({
        orderNo: "GSU1SHARED2",
        planNo: "SPF261208234262",
      }),
    ]);
    expect(await findLink(database, "GSU1SHARED1")).toMatchObject({ planNo: "SPF261208234262" });
    expect(await findLink(database, "GSU1SHARED2")).toMatchObject({ planNo: "SPF261208234262" });
  });
});

let refreshDbSeq = 0;

async function testDatabase(): Promise<AsyncServiceDatabase> {
  refreshDbSeq += 1;
  const database = await openAsyncServiceDatabase(logisticsServiceDefinition, {
    dataDir: `/tmp/logistics-refresh-test-${refreshDbSeq}`,
  });
  await migrateLogistics(database);
  databases.push(database);
  return database;
}

async function getInboundExportByOrder(database: AsyncServiceDatabase, orderNo: string) {
  const row = await database.queryOne<{ exportId: string }>(
    `SELECT export_id AS "exportId" FROM logistics_inbound_export_orders WHERE order_no = $1`,
    [orderNo],
  );
  return row ? getInboundExport(database, row.exportId) : undefined;
}

function fakeAutomation(overrides: Partial<LogisticsAutomation> = {}): LogisticsAutomation {
  return {
    connect: vi.fn(async () => "connected" as const),
    collectMiaoshou: vi.fn(async () => []),
    ...overrides,
  };
}

function fakeClient(rows: ProcurementLogistics[]): ProcurementLogisticsClient {
  return {
    mode: "openapi",
    collectPendingInbound: vi.fn(async () => rows),
    queryByOrders: vi.fn(async () => new Map(rows.map((row) => [row.orderNo, row]))),
  };
}

function readSheetXml(bytes: Uint8Array): string {
  const files = unzipSync(bytes);
  return strFromU8(files["xl/worksheets/sheet1.xml"]!);
}
