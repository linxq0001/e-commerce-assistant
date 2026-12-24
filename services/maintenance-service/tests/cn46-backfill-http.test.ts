import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { openAsyncServiceDatabase } from "@commerce/service-runtime";
import { maintenanceServiceDefinition } from "../src/definition.js";
import { close, listen } from "../../../tests/support/http-service.js";
import {
  createMaintenanceService,
  type StoreMaintenanceGateway,
} from "../src/service.js";
import type {
  Cn46BackfillPlan,
  MaintenanceSubmissionResult,
  OnlineColorSnapshot,
  OnlineProductSnapshot,
} from "../src/maintenance-types.js";
import { MaintenanceRequestError } from "../src/maintenance-errors.js";
import {
  createTask,
  listPendingProducts,
  listTasks,
  migrateMaintenance,
  recordStoreScan,
  requestTaskStop,
  setStoreStatus,
  setTaskStatus,
  stopUnattendedTasks,
  taskStatus,
  type TaskStatus,
} from "../src/maintenance-store.js";
import { createStoreMaintenanceGateway } from "../src/store-service-client.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
  vi.unstubAllGlobals();
});

describe("CN46 backfill HTTP API", () => {
  test("stops unfinished tasks on service startup instead of resuming browser work", async () => {
    const database = await openMaintenanceTestDb();
    try {
      await migrateMaintenance(database);
      const store05 = store("store-05", "鞋05", "鞋05");
      const task = await createTask(database, "startup-unattended", [store05], new Date());
      await recordStoreScan(database, task.taskId, store05.storeId, {
        expectedCount: 1,
        scannedAt: "2026-10-07T00:00:00.000Z",
        items: [product("SPU-STARTUP", "ITEM-STARTUP")],
      }, new Date());

      await stopUnattendedTasks(database, new Date());

      expect(await taskStatus(database, task.taskId)).toBe("stopped");
      expect(await listPendingProducts(database, task.taskId, store05.storeId)).toEqual([]);
    } finally {
      await database.close();
    }
  });

  test("accepts OpenAPI-authorized stores without Ziniao binding for CN46 backfill", async () => {
    const openApiStore = {
      storeId: "store-openapi-05",
      name: "鞋05",
      platform: "shein-us-marketplace",
      openApiReady: true,
      connectionStatus: "connected",
    };
    const gateway: StoreMaintenanceGateway = {
      listStores: vi.fn(async () => [openApiStore]),
      listOnlineProducts: vi.fn(async () => ({
        expectedCount: 0,
        scannedAt: "2026-10-06T02:00:00.000Z",
        items: [],
      })),
      readOnlineProduct: vi.fn(async () => {
        throw new Error("unexpected readOnlineProduct call");
      }),
      submitCn46Backfill: vi.fn(async () => {
        throw new Error("unexpected submitCn46Backfill call");
      }),
    };
    const harness = await startService(gateway);

    const created = await request(harness.baseUrl, "/v1/cn46-backfills", {
      method: "POST",
      headers: { "idempotency-key": "openapi-without-ziniao" },
      body: JSON.stringify({ storeNames: ["鞋05"] }),
    });
    expect(created.status).toBe(202);
    const taskId = (await created.json() as { task: { taskId: string } }).task.taskId;
    const task = await waitForTask(harness.baseUrl, taskId);
    expect(task).toMatchObject({ status: "completed" });
    expect(gateway.listOnlineProducts).toHaveBeenCalledWith("store-openapi-05");
  });

  test("stopping a task also stops legacy active tasks for the same store", async () => {
    const database = await openMaintenanceTestDb();
    try {
      await migrateMaintenance(database);
      const store05 = store("store-05", "鞋05", "鞋05");
      const store04 = store("store-04", "鞋04", "鞋04");
      const first = await createTask(database, "stop-overlap-first", [store05], new Date());
      const legacy = await createTask(database, "stop-overlap-legacy", [store04], new Date());
      await database.execute(`
        INSERT INTO maintenance_task_stores (task_id, store_id, name, store_order, status)
        VALUES ($1, $2, $3, 1, 'queued')
      `, [legacy.taskId, store05.storeId, store05.name]);

      expect(await requestTaskStop(database, first.taskId, new Date())).toBe("stop_requested");
      expect(await taskStatus(database, first.taskId)).toBe("stop_requested");
      expect(await taskStatus(database, legacy.taskId)).toBe("stop_requested");
    } finally {
      await database.close();
    }
  });

  test("allows different stores to run while reusing an active task for the same store", async () => {
    const database = await openMaintenanceTestDb();
    try {
      await migrateMaintenance(database);
      const store05 = store("store-05", "鞋05", "鞋05");
      const store04 = store("store-04", "鞋04", "鞋04");

      const first = await createTask(database, "store-lock-first", [store05], new Date());
      const sameStore = await createTask(database, "store-lock-same", [store05], new Date());
      const otherStore = await createTask(database, "store-lock-other", [store04], new Date());

      expect(sameStore.taskId).toBe(first.taskId);
      expect(otherStore.taskId).not.toBe(first.taskId);

      await setStoreStatus(database, first.taskId, store05.storeId, "completed");
      const nextSameStore = await createTask(database, "store-lock-next", [store05], new Date());
      expect(nextSameStore.taskId).not.toBe(first.taskId);
    } finally {
      await database.close();
    }
  });

  test.each<TaskStatus>(["completed", "failed", "stopped"])(
    "ignores stale queued products left by a %s task",
    async (terminalStatus) => {
      const database = await openMaintenanceTestDb();
      try {
        await migrateMaintenance(database);
        const maintenanceStore = store("store-05", "鞋05", "鞋05");
        const first = await createTask(database, `stale-${terminalStatus}-first`, [maintenanceStore], new Date());
        await recordStoreScan(database, first.taskId, maintenanceStore.storeId, {
          expectedCount: 1,
          scannedAt: "2026-10-06T02:00:00.000Z",
          items: [product("SPU-STALE", "ITEM-STALE")],
        }, new Date());
        await setTaskStatus(database, first.taskId, terminalStatus, new Date());

        const second = await createTask(database, `stale-${terminalStatus}-second`, [maintenanceStore], new Date());
        await recordStoreScan(database, second.taskId, maintenanceStore.storeId, {
          expectedCount: 1,
          scannedAt: "2026-10-06T02:01:00.000Z",
          items: [product("SPU-STALE", "ITEM-STALE")],
        }, new Date());

        expect(await listPendingProducts(database, second.taskId, maintenanceStore.storeId))
          .toEqual([expect.objectContaining({ spu: "SPU-STALE", status: "queued" })]);
      } finally {
        await database.close();
      }
    },
  );

  test("resolves the configured short store names from the real store and Ziniao names", async () => {
    const stores = [
      store("store-05", "女鞋-005", "鞋05"),
      store("store-04", "女鞋-004", "鞋04"),
      store("store-03", "女鞋-003", "鞋03"),
      store("store-02", "女鞋-002", "女鞋-002"),
      store("store-01", "女鞋-001", "女鞋-001"),
    ];
    const gateway = {
      listStores: vi.fn(async () => stores),
      listOnlineProducts: vi.fn(async (storeId: string) => {
        void storeId;
        return {
          expectedCount: 0,
          scannedAt: "2026-10-06T02:00:00.000Z",
          items: [],
        };
      }),
      readOnlineProduct: vi.fn(),
      submitCn46Backfill: vi.fn(),
    } satisfies StoreMaintenanceGateway;
    const harness = await startService(gateway);

    const created = await request(harness.baseUrl, "/v1/cn46-backfills", {
      method: "POST",
      headers: { "idempotency-key": "real-store-names" },
      body: JSON.stringify({ storeNames: ["鞋05", "鞋04", "鞋03", "鞋02", "鞋01"] }),
    });

    expect(created.status).toBe(202);
    const taskId = (await created.json() as { task: { taskId: string } }).task.taskId;
    await waitForTask(harness.baseUrl, taskId);
    expect(gateway.listOnlineProducts.mock.calls.map(([storeId]) => storeId)).toEqual([
      "store-05", "store-04", "store-03", "store-02", "store-01",
    ]);
  });

  test("rejects an ambiguous short store name", async () => {
    const gateway = {
      listStores: vi.fn(async () => [
        store("store-05-a", "女鞋-005", "鞋05"),
        store("store-05-b", "鞋05", "另一个店铺"),
      ]),
      listOnlineProducts: vi.fn(),
      readOnlineProduct: vi.fn(),
      submitCn46Backfill: vi.fn(),
    } satisfies StoreMaintenanceGateway;
    const harness = await startService(gateway);

    const response = await request(harness.baseUrl, "/v1/cn46-backfills", {
      method: "POST",
      headers: { "idempotency-key": "ambiguous-store-name" },
      body: JSON.stringify({ storeNames: ["鞋05"] }),
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "ambiguous_store" });
    expect(gateway.listOnlineProducts).not.toHaveBeenCalled();
  });

  test("reads the Ziniao store name from the store service", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      items: [{
        storeId: "store-05",
        name: "女鞋-005",
        platform: "shein-us-marketplace",
        connectionStatus: "connected",
        browserBindings: {
          ziniao: { externalStoreId: "27901406274756", externalStoreName: "鞋05" },
        },
      }],
    }), { status: 200, headers: { "content-type": "application/json" } })));
    const gateway = createStoreMaintenanceGateway({
      baseUrl: "http://store-service.test",
      token: "store-secret",
    });

    await expect(gateway.listStores()).resolves.toEqual([{
      storeId: "store-05",
      name: "女鞋-005",
      browserStoreName: "鞋05",
      platform: "shein-us-marketplace",
      browserProvider: "ziniao",
      connectionStatus: "connected",
    }]);
  });

  test("processes stores in order and reports reviewing, skipped, and successful products", async () => {
    const submitted: unknown[] = [];
    const gateway = gatewayFixture({
      products: {
        "鞋05": [product("SPU-05-A", "ITEM-05-A"), product("SPU-05-B", "ITEM-05-B")],
        "鞋04": [product("SPU-04-A", "ITEM-04-A")],
        "鞋03": [product("SPU-03-A", "ITEM-03-A")],
      },
      snapshots: {
        "SPU-05-A": snapshot("SPU-05-A", "ITEM-05-A", [
          color("黑色", "SKC-BLACK", "18.20", [
            warehouse("西仓", 8), warehouse("东仓", 8),
          ], { weightGrams: 420, length: 30, width: 18, height: 11 }),
          color("白色", "SKC-WHITE", "19.30", [warehouse("东仓", 3)]),
        ]),
        "SPU-05-B": snapshot("SPU-05-B", "ITEM-05-B", [color("黑色", "SKC-EXISTING")], ["CN32", "CN46"]),
        "SPU-04-A": snapshot("SPU-04-A", "ITEM-04-A", [color("红色", "SKC-MISSING", "", [warehouse("西仓", 1)])]),
        "SPU-03-A": snapshot("SPU-03-A", "ITEM-03-A", [color("银色", "SKC-SILVER")]),
      },
      submit: vi.fn(async (_storeId, plan) => {
        submitted.push(plan);
        return plan.spu === "SPU-05-A"
          ? { state: "reviewing" as const, reason: "提交成功，等待审核中" }
          : {
              state: "succeeded" as const,
              reason: "平台确认修改成功。",
              verification: {
                productStatus: "online" as const,
                colors: [{
                  color: "银色",
                  skc: "SKC-SILVER",
                  price: "16.50",
                  package: [500, 25, 15, 10],
                  warehouse: { name: "西仓", inventory: "1" },
                }],
              },
            };
      }),
    });
    const harness = await startService(gateway);

    const created = await request(harness.baseUrl, "/v1/cn46-backfills", {
      method: "POST",
      headers: { "idempotency-key": "backfill-2026-10-06" },
      body: JSON.stringify({ storeNames: ["鞋05", "鞋04", "鞋03", "鞋02", "鞋01"] }),
    });
    expect(created.status).toBe(202);
    const taskId = (await created.json() as { task: { taskId: string } }).task.taskId;
    const task = await waitForTask(harness.baseUrl, taskId);

    expect(gateway.listOnlineProducts).toHaveBeenCalledTimes(5);
    expect(gateway.listOnlineProducts.mock.calls.map(([storeId]) => storeId)).toEqual([
      "store-05", "store-04", "store-03", "store-02", "store-01",
    ]);
    expect(submitted[0]).toEqual({
      spu: "SPU-05-A",
      itemCode: "ITEM-05-A",
      sourceSize: "CN32",
      targetSize: "CN46",
      colors: [
        {
          color: "黑色", skc: "SKC-BLACK", price: "99",
          package: { weightGrams: 420, dimensionsCm: { length: 30, width: 18, height: 11 }, unit: "cm" },
          warehouse: { name: "西仓", inventory: 1 },
        },
        {
          color: "白色", skc: "SKC-WHITE", price: "99",
          package: { weightGrams: 500, dimensionsCm: { length: 25, width: 15, height: 10 }, unit: "cm" },
          warehouse: { name: "东仓", inventory: 1 },
        },
      ],
    });
    expect(submitted[1]).toMatchObject({
      spu: "SPU-04-A",
      itemCode: "ITEM-04-A",
      colors: [expect.objectContaining({ color: "红色", skc: "SKC-MISSING", price: "99" })],
    });
    expect(submitted[2]).toMatchObject({
      spu: "SPU-03-A",
      itemCode: "ITEM-03-A",
      colors: [expect.objectContaining({
        color: "银色",
        skc: "SKC-SILVER",
        price: "99",
        warehouse: { name: "西仓", inventory: 1 },
      })],
    });
    expect(task).toMatchObject({
      status: "completed",
      totals: { succeeded: 2, reviewing: 1, skipped: 1, failed: 0, resultUnknown: 0 },
      stores: [
        { name: "鞋05", order: 0, status: "completed", totals: { reviewing: 1, skipped: 1 } },
        { name: "鞋04", order: 1, status: "completed", totals: { succeeded: 1 } },
        { name: "鞋03", order: 2, status: "completed" },
        { name: "鞋02", order: 3, status: "completed" },
        { name: "鞋01", order: 4, status: "completed" },
      ],
    });
    expect(task.products).toEqual(expect.arrayContaining([
      expect.objectContaining({ spu: "SPU-05-A", status: "reviewing" }),
      expect.objectContaining({ spu: "SPU-05-B", status: "skipped", reasonCode: "cn46_already_present" }),
      expect.objectContaining({ spu: "SPU-04-A", status: "succeeded" }),
      expect.objectContaining({
        spu: "SPU-03-A",
        status: "succeeded",
        receipt: "平台确认修改成功。",
        verification: expect.objectContaining({ productStatus: "online" }),
      }),
    ]));
  });

  test("halts the task after a product page failure instead of opening the next product", async () => {
    const submit = vi.fn(async () => ({ state: "failed" as const, reason: "cn46-option-missing" }));
    const gateway = gatewayFixture({
      products: {
        "鞋05": [product("SPU-FAIL-1", "ITEM-FAIL-1"), product("SPU-FAIL-2", "ITEM-FAIL-2")],
      },
      snapshots: {
        "SPU-FAIL-1": snapshot("SPU-FAIL-1", "ITEM-FAIL-1", [color("黑色", "SKC-FAIL-1")]),
        "SPU-FAIL-2": snapshot("SPU-FAIL-2", "ITEM-FAIL-2", [color("白色", "SKC-FAIL-2")]),
      },
      submit,
    });
    const harness = await startService(gateway);
    const created = await request(harness.baseUrl, "/v1/cn46-backfills", {
      method: "POST",
      headers: { "idempotency-key": "halt-after-page-failure" },
      body: JSON.stringify({ storeNames: ["鞋05"] }),
    });
    const taskId = (await created.json() as { task: { taskId: string } }).task.taskId;
    const task = await waitForTask(harness.baseUrl, taskId);

    expect(submit).toHaveBeenCalledTimes(1);
    expect(gateway.readOnlineProduct).toHaveBeenCalledTimes(2);
    expect(task).toMatchObject({
      status: "failed",
      stores: [expect.objectContaining({ status: "failed" })],
      products: [
        expect.objectContaining({
          spu: "SPU-FAIL-1",
          status: "failed",
          reasonCode: "platform_submission_failed",
          reason: "cn46-option-missing",
        }),
        expect.objectContaining({
          spu: "SPU-FAIL-2",
          status: "stopped",
          reasonCode: "task_halted_after_product_failure",
        }),
      ],
    });
  });

  test("reuses an idempotent task and never retries an unknown submission result", async () => {
    const submit = vi.fn(async () => ({ state: "result_unknown" as const, reason: "页面断开" }));
    const gateway = gatewayFixture({
      products: { "鞋05": [product("SPU-UNKNOWN", "ITEM-UNKNOWN")] },
      snapshots: { "SPU-UNKNOWN": snapshot("SPU-UNKNOWN", "ITEM-UNKNOWN", [color("黑色", "SKC-UNKNOWN")]) },
      submit,
    });
    const harness = await startService(gateway);
    const create = () => request(harness.baseUrl, "/v1/cn46-backfills", {
      method: "POST",
      headers: { "idempotency-key": "same-task" },
      body: JSON.stringify({ storeNames: ["鞋05"] }),
    });

    const first = await create();
    const firstId = (await first.json() as { task: { taskId: string } }).task.taskId;
    const unknown = await waitForTask(harness.baseUrl, firstId);
    expect(unknown).toMatchObject({
      status: "completed",
      totals: { resultUnknown: 1 },
      products: [expect.objectContaining({ status: "result_unknown", reason: "页面断开" })],
    });

    const second = await create();
    expect(second.status).toBe(200);
    expect((await second.json() as { task: { taskId: string } }).task.taskId).toBe(firstId);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  test("uses a read-only check to recognize review after an uncertain submission receipt", async () => {
    const submit = vi.fn(async () => ({ state: "result_unknown" as const, reason: "回执读取失败" }));
    const online = snapshot("SPU-READBACK", "ITEM-READBACK", [color("黑色", "SKC-READBACK")]);
    const gateway = gatewayFixture({
      products: { "鞋05": [product("SPU-READBACK", "ITEM-READBACK")] },
      snapshots: { "SPU-READBACK": online },
      submit,
    });
    gateway.readOnlineProduct
      .mockResolvedValueOnce(online)
      .mockResolvedValueOnce(online)
      .mockResolvedValueOnce({ ...online, productStatus: "reviewing" as const });
    const harness = await startService(gateway);
    const created = await request(harness.baseUrl, "/v1/cn46-backfills", {
      method: "POST",
      headers: { "idempotency-key": "unknown-readback" },
      body: JSON.stringify({ storeNames: ["鞋05"] }),
    });
    const taskId = (await created.json() as { task: { taskId: string } }).task.taskId;
    const task = await waitForTask(harness.baseUrl, taskId);

    expect(task).toMatchObject({
      totals: { reviewing: 1, resultUnknown: 0 },
      products: [expect.objectContaining({
        status: "reviewing",
        reasonCode: "platform_reviewing_after_submission",
      })],
    });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(gateway.readOnlineProduct).toHaveBeenCalledTimes(3);
  });

  test("keeps a submission unknown when the store request disconnects after submission starts", async () => {
    const submit = vi.fn()
      .mockRejectedValueOnce(new MaintenanceRequestError(
        "store_service_unavailable",
        "店铺服务连接中断。",
        503,
        true,
      ))
      .mockResolvedValue({ state: "succeeded" as const });
    const gateway = gatewayFixture({
      products: { "鞋05": [product("SPU-DISCONNECTED", "ITEM-DISCONNECTED")] },
      snapshots: {
        "SPU-DISCONNECTED": snapshot(
          "SPU-DISCONNECTED",
          "ITEM-DISCONNECTED",
          [color("黑色", "SKC-DISCONNECTED")],
        ),
      },
      submit,
    });
    const harness = await startService(gateway);
    const created = await request(harness.baseUrl, "/v1/cn46-backfills", {
      method: "POST",
      headers: { "idempotency-key": "submission-disconnected" },
      body: JSON.stringify({ storeNames: ["鞋05"] }),
    });
    const taskId = (await created.json() as { task: { taskId: string } }).task.taskId;
    const task = await waitForTask(harness.baseUrl, taskId);

    expect(task).toMatchObject({
      status: "completed",
      totals: { resultUnknown: 1, succeeded: 0 },
      products: [expect.objectContaining({
        status: "result_unknown",
        reasonCode: "submission_result_unknown",
        reason: "店铺服务连接中断。",
      })],
    });
    expect(submit).toHaveBeenCalledTimes(1);
  });

  test("reuses the active task when another request uses a different idempotency key", async () => {
    let finishFirstSubmission!: (result: MaintenanceSubmissionResult) => void;
    const firstSubmission = new Promise<MaintenanceSubmissionResult>((resolve) => {
      finishFirstSubmission = resolve;
    });
    const submit = vi.fn(async () => firstSubmission);
    const gateway = gatewayFixture({
      products: { "鞋05": [product("SPU-OVERLAP", "ITEM-OVERLAP")] },
      snapshots: {
        "SPU-OVERLAP": snapshot("SPU-OVERLAP", "ITEM-OVERLAP", [color("黑色", "SKC-OVERLAP")]),
      },
      submit,
    });
    const harness = await startService(gateway);
    const create = async (key: string) => {
      const response = await request(harness.baseUrl, "/v1/cn46-backfills", {
        method: "POST",
        headers: { "idempotency-key": key },
        body: JSON.stringify({ storeNames: ["鞋05"] }),
      });
      return (await response.json() as { task: { taskId: string } }).task.taskId;
    };

    const firstTaskId = await create("overlap-first");
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    const secondTaskId = await create("overlap-second");
    expect(secondTaskId).toBe(firstTaskId);
    expect(submit).toHaveBeenCalledTimes(1);

    finishFirstSubmission({ state: "reviewing", reason: "提交成功，等待审核中" });
    const firstTask = await waitForTask(harness.baseUrl, firstTaskId);
    expect(firstTask).toMatchObject({ totals: { reviewing: 1 } });
  });

  test("stops after an in-flight submission finishes and never starts the next product", async () => {
    let finishSubmission!: (result: MaintenanceSubmissionResult) => void;
    const inFlight = new Promise<MaintenanceSubmissionResult>((resolve) => {
      finishSubmission = resolve;
    });
    const submit = vi.fn(async () => inFlight);
    const gateway = gatewayFixture({
      products: {
        "鞋05": [product("SPU-STOP-1", "ITEM-STOP-1"), product("SPU-STOP-2", "ITEM-STOP-2")],
      },
      snapshots: {
        "SPU-STOP-1": snapshot("SPU-STOP-1", "ITEM-STOP-1", [color("黑色", "SKC-STOP-1")]),
        "SPU-STOP-2": snapshot("SPU-STOP-2", "ITEM-STOP-2", [color("银色", "SKC-STOP-2")]),
      },
      submit,
    });
    const harness = await startService(gateway);
    const created = await request(harness.baseUrl, "/v1/cn46-backfills", {
      method: "POST",
      headers: { "idempotency-key": "stop-running-task" },
      body: JSON.stringify({ storeNames: ["鞋05"] }),
    });
    const taskId = (await created.json() as { task: { taskId: string } }).task.taskId;
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));

    const stopping = await request(harness.baseUrl, `/v1/cn46-backfills/${taskId}/stop`, { method: "POST" });
    expect(stopping.status).toBe(200);
    expect(await stopping.json()).toMatchObject({ task: { status: "stop_requested" } });

    finishSubmission({ state: "succeeded", reason: "平台确认修改成功。" });
    const stopped = await waitForTask(harness.baseUrl, taskId);
    expect(stopped).toMatchObject({
      status: "stopped",
      totals: { succeeded: 1, stopped: 1, pending: 0 },
      products: [
        expect.objectContaining({ spu: "SPU-STOP-1", status: "succeeded" }),
        expect.objectContaining({ spu: "SPU-STOP-2", status: "stopped", reasonCode: "task_stopped" }),
      ],
    });
    expect(submit).toHaveBeenCalledTimes(1);

    const repeated = await request(harness.baseUrl, `/v1/cn46-backfills/${taskId}/stop`, { method: "POST" });
    expect(await repeated.json()).toMatchObject({ task: { status: "stopped" } });
  });

  test("waits for an explicit resume after the store disconnects", async () => {
    let allowResume = false;
    const submitted = vi.fn(async () => ({ state: "reviewing" as const }));
    const gateway = gatewayFixture({
      products: { "鞋05": [product("SPU-RESUME", "ITEM-RESUME")] },
      snapshots: { "SPU-RESUME": snapshot("SPU-RESUME", "ITEM-RESUME", [color("黑色", "SKC-RESUME")]) },
      submit: submitted,
    });
    gateway.readOnlineProduct.mockImplementation(async (_storeId, item) => {
      if (!allowResume) {
        throw new MaintenanceRequestError(
          "store_connection_required",
          "请恢复鞋05的紫鸟连接。",
          409,
          true,
        );
      }
      return snapshot(item.spu, "ITEM-RESUME", [color("黑色", "SKC-RESUME")]);
    });
    const harness = await startService(gateway);
    const created = await request(harness.baseUrl, "/v1/cn46-backfills", {
      method: "POST",
      headers: { "idempotency-key": "resume-task" },
      body: JSON.stringify({ storeNames: ["鞋05"] }),
    });
    const taskId = (await created.json() as { task: { taskId: string } }).task.taskId;

    await vi.waitFor(async () => {
      const response = await request(harness.baseUrl, `/v1/cn46-backfills/${taskId}`);
      const current = (await response.json() as { task: { status: string } }).task;
      expect(current.status).toBe("waiting_connection");
    });
    expect(gateway.readOnlineProduct).toHaveBeenCalledTimes(1);

    await request(harness.baseUrl, `/v1/cn46-backfills/${taskId}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(gateway.readOnlineProduct).toHaveBeenCalledTimes(1);

    allowResume = true;
    const resumed = await request(harness.baseUrl, "/v1/cn46-backfills", {
      method: "POST",
      headers: { "idempotency-key": "resume-task-explicit" },
      body: JSON.stringify({ storeNames: ["鞋05"] }),
    });
    expect((await resumed.json() as { task: { taskId: string } }).task.taskId).toBe(taskId);
    const completed = await waitForTask(harness.baseUrl, taskId);

    expect(completed).toMatchObject({
      status: "completed",
      totals: { reviewing: 1, failed: 0 },
      products: [expect.objectContaining({ spu: "SPU-RESUME", status: "reviewing" })],
    });
    expect(submitted).toHaveBeenCalledTimes(1);
  });

  test("skips the whole product when an online color has no SKC", async () => {
    const submit = vi.fn(async () => ({ state: "succeeded" as const }));
    const gateway = gatewayFixture({
      products: { "鞋05": [product("SPU-NO-SKC", "ITEM-NO-SKC")] },
      snapshots: { "SPU-NO-SKC": snapshot("SPU-NO-SKC", "ITEM-NO-SKC", [color("黑色", "")]) },
      submit,
    });
    const harness = await startService(gateway);
    const created = await request(harness.baseUrl, "/v1/cn46-backfills", {
      method: "POST",
      headers: { "idempotency-key": "missing-skc" },
      body: JSON.stringify({ storeNames: ["鞋05"] }),
    });
    const taskId = (await created.json() as { task: { taskId: string } }).task.taskId;
    const task = await waitForTask(harness.baseUrl, taskId);

    expect(task).toMatchObject({
      totals: { skipped: 1 },
      products: [expect.objectContaining({ status: "skipped", reasonCode: "skc_missing" })],
    });
    expect(submit).not.toHaveBeenCalled();
  });

  test("copies package data from the first complete existing size while keeping the CN32 warehouse", async () => {
    const submit = vi.fn(async () => ({ state: "succeeded" as const }));
    const source = color("黑色", "SKC-OTHER-SIZE", "16.50", [warehouse("西仓", 4)]);
    source.cn32!.package = {
      dimensionsCm: {},
      unit: "cm" as const,
    };
    source.sizePackages = [
      { size: "CN32", package: source.cn32!.package },
      {
        size: "CN36",
        package: {
          weightGrams: 630,
          dimensionsCm: { length: 29, width: 17, height: 12 },
          unit: "cm" as const,
        },
      },
      {
        size: "CN37",
        package: {
          weightGrams: 710,
          dimensionsCm: { length: 32, width: 20, height: 14 },
          unit: "cm" as const,
        },
      },
    ];
    const gateway = gatewayFixture({
      products: { "鞋05": [product("SPU-OTHER-SIZE", "ITEM-OTHER-SIZE")] },
      snapshots: {
        "SPU-OTHER-SIZE": snapshot("SPU-OTHER-SIZE", "ITEM-OTHER-SIZE", [source]),
      },
      submit,
    });
    const harness = await startService(gateway);
    const created = await request(harness.baseUrl, "/v1/cn46-backfills", {
      method: "POST",
      headers: { "idempotency-key": "package-from-other-size" },
      body: JSON.stringify({ storeNames: ["鞋05"] }),
    });
    const taskId = (await created.json() as { task: { taskId: string } }).task.taskId;
    await waitForTask(harness.baseUrl, taskId);

    expect(submit).toHaveBeenCalledWith("store-05", expect.objectContaining({
      colors: [expect.objectContaining({
        price: "99",
        package: {
          weightGrams: 630,
          dimensionsCm: { length: 29, width: 17, height: 12 },
          unit: "cm",
        },
        warehouse: { name: "西仓", inventory: 1 },
      })],
    }));
  });

  test("skips the whole product when no existing size has complete package data", async () => {
    const submit = vi.fn(async () => ({ state: "succeeded" as const }));
    const source = color("黑色", "SKC-NO-PACKAGE");
    source.sizePackages = [{
      size: "CN36",
      package: {
        weightGrams: 500,
        dimensionsCm: { length: 25, width: 15 },
        unit: "cm" as const,
      },
    }];
    delete source.cn32!.package;
    const gateway = gatewayFixture({
      products: { "鞋05": [product("SPU-NO-PACKAGE", "ITEM-NO-PACKAGE")] },
      snapshots: {
        "SPU-NO-PACKAGE": snapshot("SPU-NO-PACKAGE", "ITEM-NO-PACKAGE", [source]),
      },
      submit,
    });
    const harness = await startService(gateway);
    const created = await request(harness.baseUrl, "/v1/cn46-backfills", {
      method: "POST",
      headers: { "idempotency-key": "no-complete-package-size" },
      body: JSON.stringify({ storeNames: ["鞋05"] }),
    });
    const taskId = (await created.json() as { task: { taskId: string } }).task.taskId;
    const task = await waitForTask(harness.baseUrl, taskId);

    expect(task).toMatchObject({
      totals: { skipped: 1 },
      products: [expect.objectContaining({
        status: "skipped",
        reasonCode: "package_source_missing",
      })],
    });
    expect(submit).not.toHaveBeenCalled();
  });

  test("lists recent tasks newest first so the CN46 console can recover after reload", async () => {
    const database = await openMaintenanceTestDb();
    try {
      await migrateMaintenance(database);
      const store05 = store("store-05", "鞋05", "鞋05");
      const first = await createTask(database, "list-first", [store05], new Date("2026-10-06T01:00:00.000Z"));
      await setTaskStatus(database, first.taskId, "completed", new Date("2026-10-06T01:05:00.000Z"));
      const second = await createTask(database, "list-second", [store05], new Date("2026-10-06T02:00:00.000Z"));

      const tasks = await listTasks(database, 10);
      expect(tasks.map((item) => item.taskId)).toEqual([second.taskId, first.taskId]);
    } finally {
      await database.close();
    }
  });
});

let maintenanceDbSeq = 0;

async function openMaintenanceTestDb() {
  maintenanceDbSeq += 1;
  return openAsyncServiceDatabase(maintenanceServiceDefinition, {
    dataDir: `/tmp/maintenance-http-test-${maintenanceDbSeq}`,
  });
}

function gatewayFixture(options: {
  products: Record<string, Array<{ spu: string; itemCode: string }>>;
  snapshots: Record<string, OnlineProductSnapshot>;
  submit: (storeId: string, plan: Cn46BackfillPlan) => Promise<MaintenanceSubmissionResult>;
}) {
  const stores = ["鞋05", "鞋04", "鞋03", "鞋02", "鞋01"].map((name) => ({
    storeId: `store-${name.slice(-2)}`,
    name,
    platform: "shein-us-marketplace",
    browserProvider: "ziniao" as const,
    connectionStatus: "connected" as const,
  }));
  return {
    listStores: vi.fn(async () => stores),
    listOnlineProducts: vi.fn(async (storeId: string) => {
      const name = stores.find((store) => store.storeId === storeId)!.name;
      const items = options.products[name] ?? [];
      return { expectedCount: items.length, scannedAt: "2026-10-06T02:00:00.000Z", items };
    }),
    readOnlineProduct: vi.fn(async (_storeId: string, product: { spu: string }) => options.snapshots[product.spu]!),
    submitCn46Backfill: options.submit,
  } satisfies StoreMaintenanceGateway;
}

function product(spu: string, itemCode: string) {
  return { spu, itemCode };
}

function snapshot(
  spu: string,
  itemCode: string,
  colors: ReturnType<typeof color>[],
  sizes = ["CN32", "CN36", "CN37"],
): OnlineProductSnapshot {
  return { spu, itemCode, productStatus: "online" as const, sizes, colors };
}

function color(
  name: string,
  skc: string,
  price = "16.50",
  warehouses = [warehouse("西仓", 1)],
  packageValue = { weightGrams: 500, length: 25, width: 15, height: 10 },
): OnlineColorSnapshot {
  return {
    color: name,
    skc,
    status: "online" as const,
    cn32: {
      price,
      package: {
        weightGrams: packageValue.weightGrams,
        dimensionsCm: {
          length: packageValue.length,
          width: packageValue.width,
          height: packageValue.height,
        },
        unit: "cm" as const,
      },
      warehouses,
    },
  };
}

function warehouse(name: string, inventory: number) {
  return { name, inventory };
}

function store(storeId: string, name: string, browserStoreName: string) {
  return {
    storeId,
    name,
    browserStoreName,
    platform: "shein-us-marketplace",
    browserProvider: "ziniao" as const,
    connectionStatus: "connected" as const,
  };
}

async function startService(gateway: StoreMaintenanceGateway) {
  const dataDir = await mkdtemp(join(tmpdir(), "maintenance-service-"));
  const service = await createMaintenanceService({
    dataDir,
    token: "maintenance-secret",
    storeGateway: gateway,
    now: () => new Date("2026-10-06T02:00:00.000Z"),
  });
  const baseUrl = await listen(service.server);
  resources.push({ close: async () => {
    await close(service.server);
    await service.close();
    await rm(dataDir, { recursive: true, force: true });
  } });
  return { baseUrl };
}

async function waitForTask(baseUrl: string, taskId: string) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const response = await request(baseUrl, `/v1/cn46-backfills/${taskId}`);
    const task = (await response.json() as { task: { status: string } }).task;
    if (["completed", "failed", "stopped"].includes(task.status)) return task as Record<string, unknown>;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("CN46 backfill task did not finish.");
}

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: "Bearer maintenance-secret", "content-type": "application/json", ...init?.headers },
  });
}
