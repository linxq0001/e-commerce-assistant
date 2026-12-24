import { mkdtempSync, rmSync, unlinkSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { listPersistedJobs, openAsyncServiceDatabase } from "@commerce/service-runtime";
import { processCloudLogisticsJobs } from "../src/cloud-job-consumer.js";
import { logisticsServiceDefinition } from "../src/definition.js";
import { createLogisticsService } from "../src/service.js";
import type { LogisticsAutomation, ProcurementLogisticsClient } from "../src/logistics-types.js";

describe("logistics-service cloud mode and local worker", () => {
  const token = "logistics-cloud-test-token";
  let dataDir = "";
  let baseUrl = "";
  let service: Awaited<ReturnType<typeof createLogisticsService>> | undefined;

  const mockClient: ProcurementLogisticsClient = {
    mode: "openapi",
    async collectPendingInbound() {
      return [];
    },
    async queryByOrders() {
      return new Map();
    },
  };

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "logistics-cloud-test-"));
    service = await createLogisticsService({
      mode: "cloud",
      dataDir,
      token,
      logisticsClient: mockClient,
      schedulerPollIntervalMs: 0,
    });
    await new Promise<void>((resolve) => {
      service!.server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = service.server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await service?.close();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  test("enqueues ShopMell operations in cloud mode, persists Excel bytes, and consumes jobs in worker", async () => {
    const authHeaders = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    };

    const connectRes = await fetch(`${baseUrl}/v1/connections/shopmell`, {
      method: "POST",
      headers: authHeaders,
    });
    expect(connectRes.status).toBe(202);
    const connectBody = await connectRes.json() as { queued: boolean; requiredCapabilities: string[] };
    expect(connectBody).toMatchObject({ queued: true, requiredCapabilities: ["shopmell"] });

    const createExportRes = await fetch(`${baseUrl}/v1/inbound-exports`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        rows: [
          {
            orderNo: "GSU19543U000999",
            purchaseOrderNo: "PO1234567890",
            carrier: "YTO",
            tracking: "YT1234567890",
            quantity: 2,
          },
        ],
      }),
    });
    expect(createExportRes.status).toBe(201);
    const createdExport = (await createExportRes.json() as { export: { exportId: string; fileName: string } }).export;

    // Delete local file to simulate VPS-created file downloaded/imported on Mac worker from DB file_content.
    unlinkSync(join(dataDir, "exports", createdExport.fileName));

    const downloadRes = await fetch(`${baseUrl}/v1/inbound-exports/${createdExport.exportId}/download`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(downloadRes.status).toBe(200);
    expect((await downloadRes.arrayBuffer()).byteLength).toBeGreaterThan(200);

    const bindRes = await fetch(`${baseUrl}/v1/inbound-exports/${createdExport.exportId}/bind`, {
      method: "POST",
      headers: authHeaders,
    });
    expect(bindRes.status).toBe(202);

    const importRes = await fetch(`${baseUrl}/v1/inbound-exports/${createdExport.exportId}/import`, {
      method: "POST",
      headers: authHeaders,
    });
    expect(importRes.status).toBe(202);

    const db = await openAsyncServiceDatabase(logisticsServiceDefinition, { dataDir });
    try {
      const queuedJobs = await listPersistedJobs(db, { status: "queued" });
      expect(queuedJobs.map((j) => j.kind)).toEqual(
        expect.arrayContaining([
          "logistics.connect_system",
          "logistics.bind_run",
          "logistics.import_inbound",
        ]),
      );

      const bindMock = vi.fn(async () => [
        { orderNo: "GSU19543U000999", orderSku: "SKU1", status: "bound" as const, detail: "ok" },
      ]);
      const importMock = vi.fn(async (filePath: string) => ({
        detail: `imported:${filePath}`,
      }));
      const workerAutomation: LogisticsAutomation = {
        connect: vi.fn(async () => "connected" as const),
        collectMiaoshou: vi.fn(async () => []),
        bindShopmellOrderProducts: bindMock,
        importShopmellInboundExcel: importMock,
      };

      const workerDataDir = mkdtempSync(join(tmpdir(), "logistics-worker-test-"));
      try {
        while (
          await processCloudLogisticsJobs(db, {
            dataDir: workerDataDir,
            automation: workerAutomation,
            logisticsClient: mockClient,
            now: () => new Date("2026-12-23T12:00:00Z"),
            workerId: "mac-logistics-01",
            capabilities: ["shopmell"],
          })
        ) {
          // drain queue
        }
        expect(bindMock).toHaveBeenCalledTimes(1);
        expect(importMock).toHaveBeenCalledTimes(1);
      } finally {
        rmSync(workerDataDir, { recursive: true, force: true });
      }

      const completedJobs = await listPersistedJobs(db, { status: "completed" });
      expect(completedJobs).toHaveLength(3);
    } finally {
      await db.close();
    }
  });
});
