import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { openAsyncServiceDatabase } from "@commerce/service-runtime";
import { logisticsServiceDefinition } from "../src/definition.js";
import { createLogisticsServiceExtension } from "../src/logistics-routes.js";
import {
  getInboundExport,
  listBindRuns,
  listConnections,
  listInboundExports,
  listSyncRuns,
  migrateLogistics,
} from "../src/logistics-store.js";
import { LogisticsLoginRequiredError } from "../src/logistics-sync.js";
import type { LogisticsAutomation } from "../src/logistics-types.js";
import {
  createManualInboundExport,
  normalizeManualInboundRows,
} from "../src/manual-inbound-export.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

describe("manual inbound export", () => {
  test("normalizes valid rows and fills xxx + purchaseOrderNo placeholder when logistics is blank", () => {
    const result = normalizeManualInboundRows([
      {
        orderNo: " GSU100001 ",
        purchaseOrderNo: " 3316617194199056286 ",
        carrier: "",
        tracking: "",
        quantity: 2,
      },
      {
        orderNo: "GSU100002",
        carrier: "圆通速递",
        tracking: "YT9988776655",
      },
    ]);

    expect(result).toEqual({
      ok: true,
      rows: [
        {
          orderNo: "GSU100001",
          purchaseOrderNo: "3316617194199056286",
          carrier: "xxx",
          tracking: "3316617194199056286",
          quantity: 2,
        },
        {
          orderNo: "GSU100002",
          carrier: "圆通速递",
          tracking: "YT9988776655",
          quantity: 1,
        },
      ],
    });
  });

  test("rejects incomplete rows, invalid quantities, and duplicate orderNos within the same batch", () => {
    expect(normalizeManualInboundRows([])).toMatchObject({ ok: false, code: "empty_rows" });
    expect(normalizeManualInboundRows([{ orderNo: "GSU1" }])).toMatchObject({
      ok: false,
      code: "missing_logistics_info",
    });
    expect(normalizeManualInboundRows([{ orderNo: "GSU1", carrier: "圆通速递" }])).toMatchObject({
      ok: false,
      code: "missing_tracking",
    });
    expect(normalizeManualInboundRows([{ orderNo: "GSU1", tracking: "YT123" }])).toMatchObject({
      ok: false,
      code: "missing_carrier",
    });
    expect(
      normalizeManualInboundRows([
        { orderNo: "GSU1", carrier: "圆通速递", tracking: "YT123", quantity: 0 },
      ]),
    ).toMatchObject({ ok: false, code: "invalid_quantity" });
    expect(
      normalizeManualInboundRows([
        { orderNo: "GSU1", carrier: "圆通速递", tracking: "YT123" },
        { orderNo: "GSU1", carrier: "中通快递", tracking: "ZT456" },
      ]),
    ).toMatchObject({ ok: false, code: "duplicate_order_in_batch" });
  });

  test("writes a 4-column Excel workbook, updates existing orderNos in-place, and splits mixed batches", async () => {
    const directory = await mkdtemp(join(tmpdir(), "logistics-manual-inbound-"));
    const exportDir = join(directory, "exports");
    const database = await openAsyncServiceDatabase(
      logisticsServiceDefinition,
      { dataDir: directory },
      migrateLogistics,
    );
    cleanups.push(async () => {
      await database.close();
      await rm(directory, { recursive: true, force: true });
    });

    const first = await createManualInboundExport(database, {
      exportDir,
      rows: [
        {
          orderNo: "GSU1MANUAL01",
          purchaseOrderNo: "3316617194199056286",
          carrier: "",
          tracking: "",
          quantity: 3,
        },
        {
          orderNo: "GSU1MANUAL02",
          carrier: "中通快递",
          tracking: "788800001234",
          quantity: 1,
        },
      ],
      now: new Date("2026-12-09T08:00:00.000Z"),
    });

    expect(first.ok).toBe(true);
    if (!first.ok || !first.export) return;
    expect(first.export.runId.startsWith("manual-")).toBe(true);
    expect(first.export.fileName).toMatch(/^shopmell-inbound-manual-[a-f0-9]{8}\.xlsx$/);
    expect(first.export.rowCount).toBe(2);
    expect(first.export.importStatus).toBe("generated");
    expect(first.createdOrderNos).toEqual(["GSU1MANUAL01", "GSU1MANUAL02"]);
    expect(first.updatedOrderNos).toEqual([]);

    const stored = await getInboundExport(database, first.export.exportId);
    expect(stored).toBeDefined();
    const workbookBytes = new Uint8Array(await readFile(stored!.filePath));
    const sheetXml = strFromU8(unzipSync(workbookBytes)["xl/worksheets/sheet1.xml"]!);
    expect(sheetXml).toContain("GSU1MANUAL01");
    expect(sheetXml).toContain("3316617194199056286");
    expect(sheetXml).toContain("中通快递");
    expect(sheetXml).toContain("788800001234");

    // Re-submitting an already entered orderNo updates the existing inbound export in-place
    const updated = await createManualInboundExport(database, {
      exportDir,
      rows: [{ orderNo: "GSU1MANUAL01", carrier: "韵达快递", tracking: "YD111", quantity: 5 }],
      now: new Date("2026-12-09T08:05:00.000Z"),
    });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.export).toBeUndefined();
    expect(updated.createdOrderNos).toEqual([]);
    expect(updated.updatedOrderNos).toEqual(["GSU1MANUAL01"]);
    expect(updated.updatedExports).toHaveLength(1);
    expect(updated.updatedExports[0]!.exportId).toBe(first.export.exportId);
    expect(updated.updatedExports[0]!.rows.find((row) => row.orderNo === "GSU1MANUAL01")).toMatchObject({
      orderNo: "GSU1MANUAL01",
      purchaseOrderNo: "3316617194199056286",
      carrier: "韵达快递",
      tracking: "YD111",
      quantity: 5,
      previousTracking: "3316617194199056286",
    });

    // Verify Excel workbook on disk was rewritten with updated logistics
    const updatedWorkbookBytes = new Uint8Array(await readFile(stored!.filePath));
    const updatedSheetXml = strFromU8(unzipSync(updatedWorkbookBytes)["xl/worksheets/sheet1.xml"]!);
    expect(updatedSheetXml).toContain("韵达快递");
    expect(updatedSheetXml).toContain("YD111");

    const updateOnly = await createManualInboundExport(database, {
      exportDir, updateOnly: true,
      rows: [{ orderNo: "GSU1MANUAL01", carrier: "韵达快递", tracking: "SHOULD-NOT-CHANGE" },
        { orderNo: "GSUUNKNOWN", carrier: "韵达快递", tracking: "YD999" }],
      now: new Date("2026-12-09T08:06:00.000Z"),
    });
    expect(updateOnly).toMatchObject({ ok: false, status: 409, code: "inbound_orders_not_found", detail: expect.stringContaining("GSUUNKNOWN") });
    expect((await listInboundExports(database)).flatMap(({ rows }) => rows).find(({ orderNo }) => orderNo === "GSU1MANUAL01")?.tracking).toBe("YD111");
    expect((await listInboundExports(database)).flatMap(({ rows }) => rows).some(({ orderNo }) => orderNo === "GSUUNKNOWN")).toBe(false);

    const noChange = await createManualInboundExport(database, {
      exportDir, updateOnly: true,
      rows: [{ orderNo: "GSU1MANUAL01", carrier: "韵达快递", tracking: "YD111", quantity: 5 }],
      now: new Date("2026-12-09T08:07:00.000Z"),
    });
    expect(noChange).toMatchObject({ ok: true, updatedOrderNos: [], createdOrderNos: [], unchangedOrderNos: ["GSU1MANUAL01"] });

    // Re-submitting identical orderNo + logistics info is rejected as duplicate (cannot re-add)
    const duplicate = await createManualInboundExport(database, {
      exportDir,
      rows: [{ orderNo: "GSU1MANUAL01", carrier: "韵达快递", tracking: "YD111", quantity: 5 }],
      now: new Date("2026-12-09T08:08:00.000Z"),
    });
    expect(duplicate).toMatchObject({
      ok: false,
      status: 409,
      code: "duplicate_order_logistics",
      duplicateOrderNos: ["GSU1MANUAL01"],
    });

    // Mixed batch: 1 existing order (modified) + 1 existing order (identical) + 1 brand-new order
    const mixed = await createManualInboundExport(database, {
      exportDir,
      rows: [
        { orderNo: "GSU1MANUAL01", carrier: "韵达快递", tracking: "YD111", quantity: 5 },
        { orderNo: "GSU1MANUAL02", carrier: "顺丰速运", tracking: "SF9999", quantity: 2 },
        { orderNo: "GSU1MANUAL03", carrier: "申通快递", tracking: "ST3333", quantity: 4 },
      ],
      now: new Date("2026-12-09T08:10:00.000Z"),
    });
    expect(mixed.ok).toBe(true);
    if (!mixed.ok) return;
    expect(mixed.unchangedOrderNos).toEqual(["GSU1MANUAL01"]);
    expect(mixed.updatedOrderNos).toEqual(["GSU1MANUAL02"]);
    expect(mixed.createdOrderNos).toEqual(["GSU1MANUAL03"]);
    expect(mixed.export?.rowCount).toBe(1);
    expect(mixed.export?.rows[0]).toMatchObject({
      orderNo: "GSU1MANUAL03",
      carrier: "申通快递",
      tracking: "ST3333",
      quantity: 4,
    });

    const allExports = await listInboundExports(database);
    expect(allExports).toHaveLength(2);
  });

  test("directly imports generated Excel into ShopMell without running sync, bind, or fulfill steps", async () => {
    const directory = await mkdtemp(join(tmpdir(), "logistics-manual-direct-import-"));
    const exportDir = join(directory, "exports");
    const database = await openAsyncServiceDatabase(
      logisticsServiceDefinition,
      { dataDir: directory },
      migrateLogistics,
    );
    cleanups.push(async () => {
      await database.close();
      await rm(directory, { recursive: true, force: true });
    });

    const nowDate = new Date("2026-12-09T09:00:00.000Z");
    const calls: string[] = [];
    let importedFilePath: string | undefined;

    const automation: LogisticsAutomation = {
      async connect() {
        return "connected";
      },
      async collectMiaoshou() {
        throw new Error("should not call collectMiaoshou");
      },
      async syncShopmellOrders() {
        throw new Error("should not call syncShopmellOrders");
      },
      async bindShopmellOrderProducts() {
        throw new Error("should not call bindShopmellOrderProducts");
      },
      async onlineFulfillShopmellOrders() {
        throw new Error("should not call onlineFulfillShopmellOrders");
      },
      async importShopmellInboundExcel(filePath) {
        calls.push("import");
        importedFilePath = filePath;
        return { detail: "直接导入成功 2 条入库单。" };
      },
    };

    const extension = createLogisticsServiceExtension(automation, () => nowDate, { dataDir: directory });
    await extension.migrateDatabase!(database);

    const created = await createManualInboundExport(database, {
      exportDir,
      rows: [
        { orderNo: "GSU1DIRECT01", carrier: "圆通速递", tracking: "YT1001", quantity: 1 },
        { orderNo: "GSU1DIRECT02", purchaseOrderNo: "3316617194199056299", carrier: "", tracking: "", quantity: 2 },
      ],
      now: nowDate,
    });
    expect(created.ok).toBe(true);
    if (!created.ok || !created.export) return;

    const triggered = await extension.controller.triggerDirectImport(created.export.exportId);
    expect(triggered.ok).toBe(true);
    if (triggered.ok) {
      expect(triggered.export.importStatus).toBe("importing");
    }

    await extension.controller.close();

    expect(calls).toEqual(["import"]);
    expect(importedFilePath).toContain(created.export.fileName);

    const updatedExport = await getInboundExport(database, created.export.exportId);
    expect(updatedExport?.importStatus).toBe("imported");
    expect(updatedExport?.importDetail).toBe("直接导入成功 2 条入库单。");

    expect(await listSyncRuns(database)).toHaveLength(0);
    expect(await listBindRuns(database)).toHaveLength(0);
  });

  test("marks import_failed and needs_login when direct import encounters expired ShopMell session", async () => {
    const directory = await mkdtemp(join(tmpdir(), "logistics-manual-direct-login-"));
    const exportDir = join(directory, "exports");
    const database = await openAsyncServiceDatabase(
      logisticsServiceDefinition,
      { dataDir: directory },
      migrateLogistics,
    );
    cleanups.push(async () => {
      await database.close();
      await rm(directory, { recursive: true, force: true });
    });

    const nowDate = new Date("2026-12-09T09:30:00.000Z");
    const automation: LogisticsAutomation = {
      async connect() {
        return "connected";
      },
      async collectMiaoshou() {
        return [];
      },
      async importShopmellInboundExcel() {
        throw new LogisticsLoginRequiredError("shopmell");
      },
    };

    const extension = createLogisticsServiceExtension(automation, () => nowDate, { dataDir: directory });
    await extension.migrateDatabase!(database);

    const created = await createManualInboundExport(database, {
      exportDir,
      rows: [{ orderNo: "GSU1LOGIN01", carrier: "中通快递", tracking: "ZT888", quantity: 1 }],
      now: nowDate,
    });
    expect(created.ok).toBe(true);
    if (!created.ok || !created.export) return;

    const triggered = await extension.controller.triggerDirectImport(created.export.exportId);
    expect(triggered.ok).toBe(true);
    await extension.controller.close();

    const updatedExport = await getInboundExport(database, created.export.exportId);
    expect(updatedExport?.importStatus).toBe("import_failed");
    expect(updatedExport?.importDetail).toContain("ShopMell 登录已失效");

    const connections = await listConnections(database) as Array<{ system: string; status: string }>;
    expect(connections.find((item) => item.system === "shopmell")?.status).toBe("needs_login");
  });
});
