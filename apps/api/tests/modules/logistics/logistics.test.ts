import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApiApp } from "../../../src/app.js";
import { countJobsByStatus, listJobs, resumePausedJob } from "../../../src/jobs/queue.js";
import { platformJobs } from "../../../src/db/schema/platform.js";
import { buildInboundWorkbookBytes } from "../../../src/modules/logistics/inbound-excel.js";
import { signMiaoshouOpenApiRequest } from "../../../src/modules/logistics/miaoshou-openapi.js";
import { createIsolatedTestDatabase } from "../../helpers/test-db.js";

describe("logistics Hono module", () => {
  let mediaDir = "";
  let exportDir = "";
  let dbHandle: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;

  beforeAll(async () => {
    mediaDir = await mkdtemp(join(tmpdir(), "eca-logi-media-"));
    exportDir = await mkdtemp(join(tmpdir(), "eca-logi-export-"));
    dbHandle = await createIsolatedTestDatabase("eca_logistics_test");
  });

  afterAll(async () => {
    await dbHandle?.cleanup();
    if (mediaDir) await rm(mediaDir, { recursive: true, force: true });
    if (exportDir) await rm(exportDir, { recursive: true, force: true });
  });

  test("signs Miaoshou requests and generates XLSX workbooks with inline strings", () => {
    const sig = signMiaoshouOpenApiRequest({
      appKey: "key-1",
      appSecret: "secret-1",
      path: "/open/v1/order/package/fetch/search_package_list",
      timestampSec: 1700000000,
      bodyText: '{"page":1}',
    });
    expect(sig).toMatch(/^[0-9a-f]{64}$/);

    const bytes = buildInboundWorkbookBytes([
      { orderNo: "GSH123456789012345", carrier: "圆通速递", tracking: "YT1234567890123", quantity: 2 },
    ]);
    // Standard ZIP/XLSX magic bytes 'PK\x03\x04'
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    expect(bytes.byteLength).toBeGreaterThan(500);
  });

  test("manages settings, connections, manual inbound exports, download, import/bind/sync/refresh jobs", async () => {
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      logisticsExportDir: exportDir,
      miaoshouOpenApiConfig: {
        baseUrl: "https://openapi-erp.91miaoshou.com",
        appKey: "ak-test",
        appSecret: "sec-test",
      },
      now: () => new Date("2026-10-10T08:00:00.000Z"),
    });

    const offline = await app.request("/api/logistics/sync-runs", { method: "POST" });
    expect(offline.status).toBe(503);
    expect(await offline.json()).toMatchObject({ code: "logistics_agent_offline" });
    await dbHandle.ctx.pool.query(`INSERT INTO platform.workers(worker_id, capabilities, status)
      VALUES ('test', ARRAY['shopmell'], 'idle')`);

    // 1. Settings
    const getSettingsRes = await app.request("/api/logistics/settings");
    expect(getSettingsRes.status).toBe(200);
    expect(await getSettingsRes.json()).toEqual({ shopmellHeadless: true });

    const putSettingsRes = await app.request("/api/logistics/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ shopmellHeadless: false }),
    });
    expect(putSettingsRes.status).toBe(200);
    expect(await putSettingsRes.json()).toEqual({ shopmellHeadless: false });

    // 2. Connections
    const connListRes = await app.request("/api/logistics/connections");
    expect(connListRes.status).toBe(200);
    expect(await connListRes.json()).toMatchObject({
      items: [
        { system: "miaoshou", status: "not_connected" },
        { system: "shopmell", status: "not_connected" },
      ],
    });

    const connectMiaoshouRes = await app.request("/api/logistics/connections/miaoshou", { method: "POST" });
    expect(connectMiaoshouRes.status).toBe(200);
    expect(await connectMiaoshouRes.json()).toEqual({ system: "miaoshou", status: "connected" });

    const connectShopmellRes = await app.request("/api/logistics/connections/shopmell", { method: "POST" });
    expect(connectShopmellRes.status).toBe(202);
    expect(await connectShopmellRes.json()).toMatchObject({
      queued: true,
      system: "shopmell",
      capability: "shopmell",
    });

    // 3. Manual inbound export create + duplicate guard + search + download
    const createExportRes = await app.request("/api/logistics/inbound-exports", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        rows: [
          {
            orderNo: "GSH-ORDER-001",
            carrier: "顺丰速运",
            tracking: "SF100200300400",
            quantity: 3,
            purchaseOrderNo: "PO-9001",
          },
        ],
      }),
    });
    expect(createExportRes.status).toBe(201);
    const createdBody = (await createExportRes.json()) as {
      export: { exportId: string; rowCount: number; importStatus: string };
      createdOrderNos: string[];
    };
    expect(createdBody.createdOrderNos).toEqual(["GSH-ORDER-001"]);
    const exportId = createdBody.export.exportId;

    const dupRes = await app.request("/api/logistics/inbound-exports", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        rows: [
          {
            orderNo: "GSH-ORDER-001",
            carrier: "顺丰速运",
            tracking: "SF100200300400",
            quantity: 3,
            purchaseOrderNo: "PO-9001",
          },
        ],
      }),
    });
    expect(dupRes.status).toBe(409);

    const createExistingDiffRes = await app.request("/api/logistics/inbound-exports", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        mode: "create",
        rows: [
          {
            orderNo: "GSH-ORDER-001",
            carrier: "中通快递",
            tracking: "ZTO999888777",
            quantity: 3,
            purchaseOrderNo: "PO-9001",
          },
        ],
      }),
    });
    expect(createExistingDiffRes.status).toBe(409);
    const createExistingDiffBody = (await createExistingDiffRes.json()) as {
      code?: string;
      duplicateOrderNos?: string[];
    };
    expect(createExistingDiffBody.code).toBe("duplicate_order_logistics");
    expect(createExistingDiffBody.duplicateOrderNos).toEqual(["GSH-ORDER-001"]);

    const searchRes = await app.request("/api/logistics/inbound-exports?q=SF100200");
    expect(searchRes.status).toBe(200);
    const searchBody = (await searchRes.json()) as { items: Array<{ exportId: string }> };
    expect(searchBody.items).toHaveLength(1);
    expect(searchBody.items[0]?.exportId).toBe(exportId);

    const updateExistingRes = await app.request("/api/logistics/inbound-exports", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        mode: "update",
        rows: [
          {
            orderNo: "GSH-ORDER-001",
            carrier: "中通快递",
            tracking: "ZTO999888777",
            quantity: 3,
            purchaseOrderNo: "PO-9001",
          },
        ],
      }),
    });
    expect(updateExistingRes.status).toBe(200);
    const updateExistingBody = (await updateExistingRes.json()) as {
      updatedOrderNos: string[];
    };
    expect(updateExistingBody.updatedOrderNos).toEqual(["GSH-ORDER-001"]);

    const downloadRes = await app.request(`/api/logistics/inbound-exports/${exportId}/download`);
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get("content-type")).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    const downloadedBytes = new Uint8Array(await downloadRes.arrayBuffer());
    expect(downloadedBytes[0]).toBe(0x50);
    expect(downloadedBytes[1]).toBe(0x4b);

    // 4. Enqueue bind and import jobs + busy delete guard
    const bindRes = await app.request(`/api/logistics/inbound-exports/${exportId}/bind`, {
      method: "POST",
    });
    expect(bindRes.status).toBe(202);
    expect(await bindRes.json()).toMatchObject({
      reused: false,
      run: { trigger: "export", exportId, status: "queued" },
    });

    const conflict = await app.request(`/api/logistics/inbound-exports/${exportId}/import`, { method: "POST" });
    expect(conflict.status).toBe(409);
    await dbHandle.ctx.pool.query("UPDATE logistics.logistics_bind_runs SET status = 'completed'");
    const importRes = await app.request(`/api/logistics/inbound-exports/${exportId}/import`, {
      method: "POST",
    });
    expect(importRes.status).toBe(202);
    expect(await importRes.json()).toMatchObject({
      queued: true,
      export: { exportId, importStatus: "importing" },
    });

    const busyDeleteRes = await app.request(`/api/logistics/inbound-exports/${exportId}`, {
      method: "DELETE",
    });
    expect(busyDeleteRes.status).toBe(409);

    await dbHandle.ctx.pool.query("UPDATE logistics.logistics_inbound_exports SET import_status = 'imported'");
    // Create a second idle export and delete it cleanly
    const secondExportRes = await app.request("/api/logistics/inbound-exports", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        rows: [{ orderNo: "GSH-ORDER-002", purchaseOrderNo: "PO-9002", quantity: 1 }],
      }),
    });
    expect(secondExportRes.status).toBe(201);
    const secondId = ((await secondExportRes.json()) as { export: { exportId: string } }).export.exportId;
    const deletedRes = await app.request(`/api/logistics/inbound-exports/${secondId}`, {
      method: "DELETE",
    });
    expect(deletedRes.status).toBe(204);

    // 5. Sync & Refresh runs
    await dbHandle.ctx.pool.query("UPDATE logistics.logistics_inbound_exports SET import_status = 'imported'");
    const [syncRes, other] = (await Promise.all([1, 2].map(() =>
      app.request("/api/logistics/sync-runs", { method: "POST" }),
    ))).sort((a, b) => b.status - a.status);
    expect(other!.status).toBe(200);
    expect(syncRes!.status).toBe(202);
    const syncBody = (await syncRes!.json()) as { runId: string; reused: boolean };
    expect(syncBody.reused).toBe(false);

    const getSyncRes = await app.request(`/api/logistics/sync-runs/${syncBody.runId}`);
    expect(getSyncRes.status).toBe(200);
    expect(await getSyncRes.json()).toMatchObject({ run: { runId: syncBody.runId, status: "queued" } });

    await dbHandle.ctx.pool.query("UPDATE logistics.logistics_sync_runs SET status = 'completed'");
    const refreshPostRes = await app.request("/api/logistics/refresh-runs", { method: "POST" });
    expect(refreshPostRes.status).toBe(202);

    const refreshListRes = await app.request("/api/logistics/refresh-runs");
    expect(refreshListRes.status).toBe(200);
    expect(await refreshListRes.json()).toMatchObject({
      miaoshouSourceMode: "openapi",
    });

    // Verify queued jobs in platform.jobs all carry capability "shopmell"
    const jobs = await dbHandle.ctx.db.select().from(platformJobs);
    expect(jobs.filter((job) => job.type === "logistics.sync_run")).toHaveLength(1);
    expect(jobs.length).toBeGreaterThanOrEqual(5);
    expect(jobs.every((job) => job.capability === "shopmell")).toBe(true);

    await dbHandle.ctx.pool.query("UPDATE platform.jobs SET status = 'paused_auth' WHERE type IN ('logistics.sync_run','logistics.refresh_run')");
    const paused = await listJobs(dbHandle.ctx.db, { status: "paused_auth" });
    expect(paused.map((job) => job.type)).toEqual(["logistics.refresh_run"]);
    expect((await countJobsByStatus(dbHandle.ctx.db)).paused_auth).toBe(1);
    await expect(resumePausedJob(dbHandle.ctx.db, jobs.find((job) => job.type === "logistics.sync_run")!.id)).rejects.toMatchObject({ status: 409 });
    const attempts = await Promise.allSettled([1, 2].map(() => resumePausedJob(dbHandle.ctx.db, paused[0]!.id)));
    expect(attempts.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
  });
});
