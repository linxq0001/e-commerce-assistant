import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { close, listen } from "../../../tests/support/http-service.js";
import { createLogisticsService } from "../src/service.js";
import { LogisticsProfileInUseError } from "../src/logistics-sync.js";
import type {
  LogisticsAutomation,
  ProcurementLogistics,
  ProcurementLogisticsClient,
} from "../src/logistics-types.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

describe("procurement logistics HTTP API", () => {
  test("connects both systems and exposes a completed manual sync with inbound Excel export", async () => {
    const directory = await mkdtemp(join(tmpdir(), "logistics-service-http-"));
    const automation: LogisticsAutomation = {
      connect: vi.fn(async () => "connected" as const),
      collectMiaoshou: vi.fn(async () => [{
        orderNo: "GSU123ABC",
        purchaseNos: ["PURCHASE-1"],
        quantity: 1,
        carrier: "韵达快递",
        tracking: "TRACK-1",
      }]),
    };
    const service = await createLogisticsService({
      dataDir: directory,
      token: "test-token",
      automation,
      now: () => new Date("2026-11-19T04:00:00.000Z"),
    });
    const baseUrl = await listen(service.server);
    cleanups.push(async () => {
      await close(service.server);
      await service.close();
      await rm(directory, { recursive: true, force: true });
    });

    for (const system of ["miaoshou", "shopmell"]) {
      const response = await request(baseUrl, `/v1/connections/${system}`, { method: "POST" });
      expect(response.status).toBe(200);
    }
    const created = await request(baseUrl, "/v1/sync-runs", { method: "POST" });
    expect(created.status).toBe(202);
    const { runId } = await created.json() as { runId: string };

    let run: { status: string; updatedCount: number; inboundExport?: { exportId: string; rowCount: number } | null } | undefined;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const response = await request(baseUrl, `/v1/sync-runs/${runId}`);
      run = (await response.json() as { run: typeof run }).run;
      if (run?.status === "completed") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(run).toMatchObject({
      status: "completed",
      updatedCount: 1,
      inboundExport: { rowCount: 1 },
    });
    const search = await request(baseUrl, "/v1/inbound-exports?q=track-1");
    expect(await search.json()).toMatchObject({ items: [{ rows: [{ orderNo: "GSU123ABC" }] }] });
    const update = await request(baseUrl, "/v1/inbound-exports", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "update", autoExecute: true, rows: [{ orderNo: "GSU123ABC", carrier: "韵达快递", tracking: "TRACK-2" }] }),
    });
    expect(update.status).toBe(200);
    expect(await update.json()).toMatchObject({ export: null, autoExecuted: false, updatedOrderNos: ["GSU123ABC"], createdOrderNos: [] });

    const exportPath = `/v1/inbound-exports/${run!.inboundExport!.exportId}`;
    expect((await request(baseUrl, exportPath, { method: "DELETE" })).status).toBe(204);
    expect((await request(baseUrl, `${exportPath}/download`)).status).toBe(404);
    expect((await request(baseUrl, "/v1/inbound-exports?q=GSU123ABC").then((response) => response.json()))).toEqual({ items: [] });
    expect(await request(baseUrl, `/v1/sync-runs/${runId}`).then((response) => response.json()))
      .toMatchObject({ run: { status: "completed", inboundExport: null } });
    const resync = await request(baseUrl, "/v1/sync-runs", { method: "POST" });
    expect(resync.status).toBe(202);
    const { runId: resyncId } = await resync.json() as { runId: string };
    await vi.waitFor(async () => {
      const response = await request(baseUrl, `/v1/sync-runs/${resyncId}`);
      expect(await response.json()).toMatchObject({ run: { status: "completed", inboundExport: { rowCount: 1 } } });
    });
    const revised = await request(baseUrl, "/v1/inbound-exports", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "update", rows: [{ orderNo: "GSU123ABC", carrier: "韵达快递", tracking: "TRACK-3" }] }),
    });
    expect(revised.status).toBe(200);
    expect(await revised.json()).toMatchObject({ updatedOrderNos: ["GSU123ABC"], createdOrderNos: [] });
  });

  test("falls back to visible login when headless check needs login and reports profile lock as 409", async () => {
    const directory = await mkdtemp(join(tmpdir(), "logistics-service-connect-"));
    const automation: LogisticsAutomation = {
      connect: vi.fn(async (system, visible) => {
        if (system === "shopmell") {
          throw new LogisticsProfileInUseError("shopmell", "ShopMell 浏览器正在使用中，请稍后再试。");
        }
        return visible ? "connected" : "needs_login";
      }),
      collectMiaoshou: vi.fn(async () => []),
    };
    const service = await createLogisticsService({
      dataDir: directory,
      token: "test-token",
      automation,
    });
    const baseUrl = await listen(service.server);
    cleanups.push(async () => {
      await close(service.server);
      await service.close();
      await rm(directory, { recursive: true, force: true });
    });

    const miaoshou = await request(baseUrl, "/v1/connections/miaoshou", { method: "POST" });
    expect(miaoshou.status).toBe(200);
    expect(automation.connect).toHaveBeenNthCalledWith(1, "miaoshou", false);
    expect(automation.connect).toHaveBeenNthCalledWith(2, "miaoshou", true);

    const shopmell = await request(baseUrl, "/v1/connections/shopmell", { method: "POST" });
    expect(shopmell.status).toBe(409);
    await expect(shopmell.json()).resolves.toMatchObject({
      code: "profile_in_use",
      detail: "ShopMell 浏览器正在使用中，请稍后再试。",
    });
  });

  test("deduplicates exported orders across sync runs, serves Excel download, and supports one-click ShopMell import", async () => {
    const directory = await mkdtemp(join(tmpdir(), "logistics-service-export-"));
    const currentRows: ProcurementLogistics[] = [{
      orderNo: "GSU1AV51500MXXX",
      purchaseNos: ["3316617194199056286"],
      quantity: 1,
      carrier: "xxx",
      tracking: "3316617194199056286",
    }];
    const importMock = vi.fn(async () => ({ detail: "导入成功 1 条。" }))
      .mockRejectedValueOnce(new Error("ShopMell 暂时超时，请稍后重试。"));
    const automation: LogisticsAutomation = {
      connect: vi.fn(async () => "connected" as const),
      collectMiaoshou: vi.fn(async () => currentRows),
      importShopmellInboundExcel: importMock,
    };
    const service = await createLogisticsService({
      dataDir: directory,
      token: "test-token",
      automation,
      now: () => new Date("2026-12-07T08:00:00.000Z"),
    });
    const baseUrl = await listen(service.server);
    cleanups.push(async () => {
      await close(service.server);
      await service.close();
      await rm(directory, { recursive: true, force: true });
    });

    const created = await request(baseUrl, "/v1/sync-runs", { method: "POST" });
    expect(created.status).toBe(202);
    const { runId } = await created.json() as { runId: string };

    let exportId: string | undefined;
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const runResponse = await request(baseUrl, `/v1/sync-runs/${runId}`);
      const { run } = await runResponse.json() as {
        run: { status: string; inboundExport?: { exportId: string } | null };
      };
      if (run.status === "failed" && run.inboundExport) {
        exportId = run.inboundExport.exportId;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(exportId).toBeDefined();

    // Second sync with the same order should skip creating a duplicate export.
    const secondCreated = await request(baseUrl, "/v1/sync-runs", { method: "POST" });
    const { runId: secondRunId } = await secondCreated.json() as { runId: string };
    let secondRun: { status: string; unchangedCount: number; inboundExport: unknown } | undefined;
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const runResponse = await request(baseUrl, `/v1/sync-runs/${secondRunId}`);
      const body = await runResponse.json() as { run: typeof secondRun };
      if (body.run?.status === "completed") {
        secondRun = body.run;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(secondRun).toMatchObject({ status: "completed", unchangedCount: 1, inboundExport: null });

    const listResponse = await request(baseUrl, "/v1/inbound-exports");
    expect(listResponse.status).toBe(200);
    await expect(listResponse.json()).resolves.toMatchObject({
      items: [{ exportId, rowCount: 1, importStatus: "import_failed" }],
    });

    const download = await request(baseUrl, `/v1/inbound-exports/${exportId}/download`);
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toContain("spreadsheetml.sheet");
    const fileBytes = new Uint8Array(await download.arrayBuffer());
    expect(fileBytes[0]).toBe(0x50);
    expect(fileBytes[1]).toBe(0x4b);

    const startImport = () => request(baseUrl, `/v1/inbound-exports/${exportId}/import`, { method: "POST" });
    let finishImport!: () => void;
    const importInProgress = new Promise<void>((resolve) => { finishImport = resolve; });
    importMock.mockImplementationOnce(async () => {
      await importInProgress;
      return { detail: "导入成功 1 条。" };
    });
    const importing = startImport();
    try {
      await vi.waitFor(() => expect(importMock).toHaveBeenCalledTimes(2));
      expect((await startImport()).status).toBe(409);
      expect((await request(baseUrl, `/v1/inbound-exports/${exportId}`, { method: "DELETE" })).status).toBe(409);
    } finally {
      finishImport();
    }
    const imported = await importing;
    expect(imported.status).toBe(200);
    await expect(imported.json()).resolves.toMatchObject({
      detail: "导入成功 1 条。",
      export: { exportId, importStatus: "imported" },
    });
    expect(importMock).toHaveBeenCalledTimes(2);
    expect((await request(baseUrl, `/v1/inbound-exports/${exportId}`, { method: "DELETE" })).status).toBe(204);
    const resync = await request(baseUrl, "/v1/sync-runs", { method: "POST" });
    const { runId: resyncId } = await resync.json() as { runId: string };
    await vi.waitFor(async () => {
      const response = await request(baseUrl, `/v1/sync-runs/${resyncId}`);
      expect(await response.json()).toMatchObject({ run: { status: "completed", unchangedCount: 1, inboundExport: null } });
    });
    expect(importMock).toHaveBeenCalledTimes(2);
  });

  test("exposes manual and scheduled /v1/refresh-runs endpoints and updates downloadable Excel", async () => {
    const directory = await mkdtemp(join(tmpdir(), "logistics-service-refresh-http-"));
    let phase: "initial" | "shipped" = "initial";
    const logisticsClient: ProcurementLogisticsClient = {
      mode: "openapi",
      collectPendingInbound: vi.fn(async () => [{
        orderNo: "GSU1HTTP01",
        purchaseNos: ["3316617194199056286"],
        quantity: 1,
        carrier: "xxx",
        tracking: "3316617194199056286",
      }]),
      queryByOrders: vi.fn(async () => new Map([[
        "GSU1HTTP01",
        phase === "initial"
          ? {
              orderNo: "GSU1HTTP01",
              purchaseNos: ["3316617194199056286"],
              quantity: 1,
              carrier: "xxx",
              tracking: "3316617194199056286",
            }
          : {
              orderNo: "GSU1HTTP01",
              purchaseNos: ["3316617194199056286"],
              quantity: 1,
              carrier: "圆通速递",
              tracking: "YT9988776655",
            },
      ]])),
    };
    const automation: LogisticsAutomation = {
      connect: vi.fn(async () => "connected" as const),
      collectMiaoshou: vi.fn(async () => []),
      syncShopmellWaybills: vi.fn(async () => []),
    };
    const service = await createLogisticsService({
      dataDir: directory,
      token: "test-token",
      automation,
      logisticsClient,
      schedulerPollIntervalMs: 0,
      now: () => new Date("2026-12-07T12:00:00.000Z"),
    });
    const baseUrl = await listen(service.server);
    cleanups.push(async () => {
      await close(service.server);
      await service.close();
      await rm(directory, { recursive: true, force: true });
    });

    const syncRes = await request(baseUrl, "/v1/sync-runs", { method: "POST" });
    const { runId } = await syncRes.json() as { runId: string };
    let exportId: string | undefined;
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const runResponse = await request(baseUrl, `/v1/sync-runs/${runId}`);
      const { run } = await runResponse.json() as {
        run: { status: string; inboundExport?: { exportId: string } | null };
      };
      if (run.status === "completed" && run.inboundExport) {
        exportId = run.inboundExport.exportId;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(exportId).toBeDefined();

    phase = "shipped";
    const refreshRes = await request(baseUrl, "/v1/refresh-runs", { method: "POST" });
    expect(refreshRes.status).toBe(202);

    let completedRefresh: { status: string; updatedOrderCount: number } | undefined;
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const listRes = await request(baseUrl, "/v1/refresh-runs");
      expect(listRes.status).toBe(200);
      const body = await listRes.json() as {
        items: Array<{ status: string; updatedOrderCount: number }>;
        miaoshouSourceMode: string;
      };
      expect(body.miaoshouSourceMode).toBe("openapi");
      if (body.items[0]?.status === "completed") {
        completedRefresh = body.items[0];
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(completedRefresh).toMatchObject({ status: "completed", updatedOrderCount: 1 });

    const download = await request(baseUrl, `/v1/inbound-exports/${exportId}/download`);
    const bytes = new Uint8Array(await download.arrayBuffer());
    const sheetXml = strFromU8(unzipSync(bytes)["xl/worksheets/sheet1.xml"]!);
    expect(sheetXml).toContain("圆通速递");
    expect(sheetXml).toContain("YT9988776655");
  });

  test("exposes /v1/bind-runs and per-export /bind separately from pure /import", async () => {
    const directory = await mkdtemp(join(tmpdir(), "logistics-service-bind-http-"));
    const bindMock = vi.fn(async (opts?: { orderNos?: string[] }) => [{
      orderNo: opts?.orderNos?.[0] ?? "GSU1BIND0001",
      orderSku: "829765886774 - Black-CN36",
      spu: "829765886774",
      matchedSku0: "829765886774_heise_36",
      matchedSpsku: "S407Y5QE27",
      status: "bound" as const,
      detail: "精确匹配 829765886774_heise_36",
    }]).mockResolvedValueOnce([{
      orderNo: "GSU1BIND0001",
      orderSku: "829765886774 - Black-CN36",
      spu: "829765886774",
      status: "failed" as const,
      detail: "首次绑定失败，保留待导入用于单步重试",
    }] as never);
    const automation: LogisticsAutomation = {
      connect: vi.fn(async () => "connected" as const),
      collectMiaoshou: vi.fn(async () => [{
        orderNo: "GSU1BIND0001",
        purchaseNos: ["3316617194199056286"],
        quantity: 1,
        carrier: "xxx",
        tracking: "3316617194199056286",
      }]),
      bindShopmellOrderProducts: bindMock,
      importShopmellInboundExcel: vi.fn(async () => ({ detail: "纯导入成功。" })),
    };
    const service = await createLogisticsService({
      dataDir: directory,
      token: "test-token",
      automation,
      now: () => new Date("2026-12-07T14:00:00.000Z"),
    });
    const baseUrl = await listen(service.server);
    cleanups.push(async () => {
      await close(service.server);
      await service.close();
      await rm(directory, { recursive: true, force: true });
    });

    const emptyBindRes = await request(baseUrl, "/v1/bind-runs", { method: "POST" });
    expect(emptyBindRes.status).toBe(409);
    await expect(emptyBindRes.json()).resolves.toMatchObject({ code: "no_inbound_orders" });

    const syncRes = await request(baseUrl, "/v1/sync-runs", { method: "POST" });
    const { runId } = await syncRes.json() as { runId: string };
    let exportId: string | undefined;
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const runResponse = await request(baseUrl, `/v1/sync-runs/${runId}`);
      const { run } = await runResponse.json() as {
        run: { status: string; inboundExport?: { exportId: string } | null };
      };
      if (run.status === "completed_with_errors" && run.inboundExport) {
        exportId = run.inboundExport.exportId;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(exportId).toBeDefined();

    const bindRes = await request(baseUrl, "/v1/bind-runs", { method: "POST" });
    expect(bindRes.status).toBe(202);
    const { bindId: manualBindId } = await bindRes.json() as { bindId: string };
    let completedBind: { bindId: string; status: string; boundCount: number; items: Array<{ matchedSku0: string }> } | undefined;
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const listRes = await request(baseUrl, "/v1/bind-runs");
      expect(listRes.status).toBe(200);
      const body = await listRes.json() as { items: Array<typeof completedBind> };
      const match = body.items.find((item) => item?.bindId === manualBindId);
      if (match?.status === "completed") {
        completedBind = match;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(completedBind).toMatchObject({
      status: "completed",
      boundCount: 1,
      items: [{ matchedSku0: "829765886774_heise_36" }],
    });
    expect(automation.bindShopmellOrderProducts).toHaveBeenCalledWith({ orderNos: ["GSU1BIND0001"] });

    const exportBindRes = await request(baseUrl, `/v1/inbound-exports/${exportId}/bind`, { method: "POST" });
    expect(exportBindRes.status).toBe(202);
    const { bindId: exportBindId } = await exportBindRes.json() as { bindId: string };
    let completedExportBind: { bindId: string; trigger: string; exportId: string | null; status: string } | undefined;
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const listRes = await request(baseUrl, "/v1/bind-runs");
      const body = await listRes.json() as { items: Array<typeof completedExportBind> };
      const match = body.items.find((item) => item?.bindId === exportBindId);
      if (match?.status === "completed") {
        completedExportBind = match;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(completedExportBind).toMatchObject({
      bindId: exportBindId,
      trigger: "export",
      exportId,
      status: "completed",
    });
    expect(automation.bindShopmellOrderProducts).toHaveBeenLastCalledWith({
      orderNos: ["GSU1BIND0001"],
      historicalColorSlugs: new Map([["829765886774::black", "heise"]]),
    });

    const importRes = await request(baseUrl, `/v1/inbound-exports/${exportId}/import`, { method: "POST" });
    expect(importRes.status).toBe(200);
    await expect(importRes.json()).resolves.toMatchObject({
      detail: "纯导入成功。",
      export: { exportId, importStatus: "imported" },
    });

    const bindAfterImportedRes = await request(baseUrl, "/v1/bind-runs", { method: "POST" });
    expect(bindAfterImportedRes.status).toBe(409);
    await expect(bindAfterImportedRes.json()).resolves.toMatchObject({ code: "no_inbound_orders" });

    const exportBindAfterImportedRes = await request(baseUrl, `/v1/inbound-exports/${exportId}/bind`, { method: "POST" });
    expect(exportBindAfterImportedRes.status).toBe(409);
    await expect(exportBindAfterImportedRes.json()).resolves.toMatchObject({ code: "already_imported" });
  });

  test("defaults /v1/settings shopmellHeadless to true and persists updates", async () => {
    const directory = await mkdtemp(join(tmpdir(), "logistics-service-settings-"));
    const service = await createLogisticsService({
      dataDir: directory,
      token: "test-token",
      automation: {
        connect: vi.fn(async () => "connected" as const),
        collectMiaoshou: vi.fn(async () => []),
      },
      now: () => new Date("2026-12-08T08:00:00.000Z"),
    });
    const baseUrl = await listen(service.server);
    cleanups.push(async () => {
      await close(service.server);
      await service.close();
      await rm(directory, { recursive: true, force: true });
    });

    const initialRes = await request(baseUrl, "/v1/settings");
    expect(initialRes.status).toBe(200);
    await expect(initialRes.json()).resolves.toEqual({ shopmellHeadless: true });

    const invalidRes = await request(baseUrl, "/v1/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ shopmellHeadless: "yes" }),
    });
    expect(invalidRes.status).toBe(400);

    const updatedRes = await request(baseUrl, "/v1/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ shopmellHeadless: false }),
    });
    expect(updatedRes.status).toBe(200);
    await expect(updatedRes.json()).resolves.toEqual({ shopmellHeadless: false });

    const reloadedRes = await request(baseUrl, "/v1/settings");
    expect(reloadedRes.status).toBe(200);
    await expect(reloadedRes.json()).resolves.toEqual({ shopmellHeadless: false });
  });

  test("retries failed sync node via POST /v1/sync-runs/:runId/retry and completes remaining nodes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "logistics-service-retry-http-"));
    const collectMock = vi.fn(async () => [{
      orderNo: "GSU1HTTPRETRY",
      purchaseNos: ["3316617194199056999"],
      quantity: 1,
      carrier: "xxx",
      tracking: "3316617194199056999",
    }]);
    const syncOrdersMock = vi.fn(async () => ({
      detail: "已触发 ShopMell 同步 7 个店铺（最近30天）订单。",
      selectedStoreCount: 7,
      dateRangeLabel: "最近30天",
    })).mockRejectedValueOnce(new Error("ShopMell 同步店铺订单未选中任何店铺。"));
    const bindMock = vi.fn(async () => [{
      orderNo: "GSU1HTTPRETRY",
      orderSku: "829765886774 - Black-CN36",
      spu: "829765886774",
      matchedSku0: "829765886774_heise_36",
      status: "bound" as const,
      detail: "精确匹配",
    }]);
    const fulfillMock = vi.fn(async () => ({
      fulfilledOrderNos: ["GSU1HTTPRETRY"],
      alreadyFulfilledOrderNos: [],
      failedItems: [],
      detail: "已执行线上履行 1 单。",
    }));
    const importMock = vi.fn(async () => ({ detail: "1个入库单创建成功" }));

    const service = await createLogisticsService({
      dataDir: directory,
      token: "test-token",
      automation: {
        connect: vi.fn(async () => "connected" as const),
        collectMiaoshou: collectMock,
        runShopmellOrdersSession: vi.fn(async (work) => work({
          syncOrders: syncOrdersMock,
          bindOrderProducts: bindMock,
          onlineFulfillOrders: fulfillMock,
          importInboundExcel: importMock,
        })),
      },
      now: () => new Date("2026-12-09T01:30:00.000Z"),
    });
    const baseUrl = await listen(service.server);
    cleanups.push(async () => {
      await close(service.server);
      await service.close();
      await rm(directory, { recursive: true, force: true });
    });

    const createdRes = await request(baseUrl, "/v1/sync-runs", { method: "POST" });
    expect(createdRes.status).toBe(202);
    const { runId } = await createdRes.json() as { runId: string };

    let failedRun: { status: string; nodes?: Array<{ nodeKey: string; status: string }> } | undefined;
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const res = await request(baseUrl, `/v1/sync-runs/${runId}`);
      const body = await res.json() as { run: typeof failedRun };
      if (body.run?.status === "failed") {
        failedRun = body.run;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(failedRun?.status).toBe("failed");

    const notFailedRes = await request(baseUrl, `/v1/sync-runs/${runId}/retry`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nodeKey: "collect_miaoshou" }),
    });
    expect(notFailedRes.status).toBe(409);

    const retryRes = await request(baseUrl, `/v1/sync-runs/${runId}/retry`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nodeKey: "sync_shopmell_orders" }),
    });
    expect(retryRes.status).toBe(202);

    let completedRun: {
      status: string;
      inboundExport?: { importStatus: string } | null;
      nodes?: Array<{ nodeKey: string; status: string }>;
    } | undefined;
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const res = await request(baseUrl, `/v1/sync-runs/${runId}`);
      const body = await res.json() as { run: typeof completedRun };
      if (body.run?.status === "completed") {
        completedRun = body.run;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(completedRun).toMatchObject({
      status: "completed",
      inboundExport: { importStatus: "imported" },
      nodes: [
        { nodeKey: "collect_miaoshou", status: "completed" },
        { nodeKey: "sync_shopmell_orders", status: "completed" },
        { nodeKey: "bind_shopmell_products", status: "completed" },
        { nodeKey: "online_fulfill_shopmell", status: "completed" },
        { nodeKey: "import_shopmell_inbound", status: "completed" },
      ],
    });
    expect(collectMock).toHaveBeenCalledTimes(1);
    expect(syncOrdersMock).toHaveBeenCalledTimes(2);
    expect(bindMock).toHaveBeenCalledTimes(1);
    expect(fulfillMock).toHaveBeenCalledTimes(1);
    expect(importMock).toHaveBeenCalledTimes(1);
  });
});

function request(baseUrl: string, path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: "Bearer test-token", ...init?.headers },
  });
}
