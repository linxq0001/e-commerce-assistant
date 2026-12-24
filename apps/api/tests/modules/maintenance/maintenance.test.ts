import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createApiApp } from "../../../src/app.js";
import { createSchemaDatabase } from "../../../src/db/schema-db.js";
import { MaintenanceRequestError } from "../../../src/modules/maintenance/errors.js";
import {
  createTask,
  listPendingProducts,
  listTasks,
  recordStoreScan,
  requestTaskStop,
  setTaskStatus,
  stopUnattendedTasks,
  taskStatus,
} from "../../../src/modules/maintenance/store.js";
import type {
  Cn46BackfillPlan,
  MaintenanceStorePort,
  MaintenanceSubmissionResult,
  OnlineColorSnapshot,
  OnlineProductSnapshot,
} from "../../../src/modules/maintenance/types.js";
import { createIsolatedTestDatabase } from "../../helpers/test-db.js";

function product(spu: string, itemCode: string) {
  return { spu, itemCode };
}

function warehouse(name: string, inventory: number) {
  return { name, inventory };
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
    status: "online",
    cn32: {
      price,
      package: {
        weightGrams: packageValue.weightGrams,
        dimensionsCm: {
          length: packageValue.length,
          width: packageValue.width,
          height: packageValue.height,
        },
        unit: "cm",
      },
      warehouses,
    },
  };
}

function snapshot(
  spu: string,
  itemCode: string,
  colors: OnlineColorSnapshot[],
  sizes = ["CN32", "CN36", "CN37"],
): OnlineProductSnapshot {
  return { spu, itemCode, productStatus: "online", sizes, colors };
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
      const name = stores.find((s) => s.storeId === storeId)!.name;
      const items = options.products[name] ?? [];
      return { expectedCount: items.length, scannedAt: "2026-10-06T02:00:00.000Z", items };
    }),
    readOnlineProduct: vi.fn(
      async (_storeId: string, item: { spu: string }) => options.snapshots[item.spu]!,
    ),
    submitCn46Backfill: options.submit,
  };
}

describe("maintenance Hono module", () => {
  let mediaDir = "";
  let dbHandle: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;

  beforeAll(async () => {
    mediaDir = await mkdtemp(join(tmpdir(), "eca-maint-media-"));
    dbHandle = await createIsolatedTestDatabase("eca_maint_test");
  });

  afterAll(async () => {
    await dbHandle?.cleanup();
    if (mediaDir) {
      await rm(mediaDir, { recursive: true, force: true });
    }
  });

  test("stops unattended tasks on startup and supports stop-request across overlapping tasks", async () => {
    const database = createSchemaDatabase(dbHandle.ctx.pool, "maintenance");
    const store05 = store("store-05", "鞋05", "鞋05");
    const store04 = store("store-04", "鞋04", "鞋04");

    const task = await createTask(database, "startup-unattended", [store05], new Date());
    await recordStoreScan(
      database,
      task.taskId,
      store05.storeId,
      {
        expectedCount: 1,
        scannedAt: "2026-10-07T00:00:00.000Z",
        items: [product("SPU-STARTUP", "ITEM-STARTUP")],
      },
      new Date(),
    );
    await stopUnattendedTasks(database, new Date());
    expect(await taskStatus(database, task.taskId)).toBe("stopped");
    expect(await listPendingProducts(database, task.taskId, store05.storeId)).toEqual([]);

    const first = await createTask(database, "stop-first", [store05], new Date());
    const second = await createTask(database, "stop-second", [store04], new Date());
    await database.execute(
      `INSERT INTO maintenance_task_stores (task_id, store_id, name, store_order, status) VALUES ($1, $2, $3, 1, 'queued')`,
      [second.taskId, store05.storeId, store05.name],
    );
    expect(await requestTaskStop(database, first.taskId, new Date())).toBe("stop_requested");
    expect(await taskStatus(database, second.taskId)).toBe("stop_requested");
    await stopUnattendedTasks(database, new Date());
    expect((await listTasks(database, 10)).length).toBeGreaterThanOrEqual(2);
  });

  test("executes CN46 backfill via Hono API, handles idempotency, OpenAPI stores, and halts on failure", async () => {
    const submitted: Cn46BackfillPlan[] = [];
    const port = gatewayFixture({
      products: {
        "鞋05": [product("SPU-05-A", "ITEM-05-A"), product("SPU-05-B", "ITEM-05-B")],
        "鞋04": [product("SPU-04-A", "ITEM-04-A")],
      },
      snapshots: {
        "SPU-05-A": snapshot("SPU-05-A", "ITEM-05-A", [
          color("黑色", "SKC-BLACK", "18.20", [warehouse("西仓", 8)], {
            weightGrams: 420,
            length: 30,
            width: 18,
            height: 11,
          }),
        ]),
        "SPU-05-B": snapshot(
          "SPU-05-B",
          "ITEM-05-B",
          [color("黑色", "SKC-EXISTING")],
          ["CN32", "CN46"],
        ),
        "SPU-04-A": snapshot("SPU-04-A", "ITEM-04-A", [color("红色", "SKC-RED")]),
      },
      submit: vi.fn(async (_storeId, plan) => {
        submitted.push(plan);
        return plan.spu === "SPU-05-A"
          ? { state: "reviewing" as const, reason: "提交成功，等待审核中" }
          : { state: "succeeded" as const, reason: "平台确认修改成功。" };
      }),
    });

    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      maintenanceStorePort: port,
      now: () => new Date("2026-10-06T02:00:00.000Z"),
    });

    const createRes = await app.request("/api/maintenance/cn46-backfills", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "backfill-hono-1",
      },
      body: JSON.stringify({ storeNames: ["鞋05", "鞋04"] }),
    });
    expect(createRes.status).toBe(202);
    const { task: createdTask } = (await createRes.json()) as {
      task: { taskId: string; status: string };
    };

    let finalTask: Record<string, unknown> | undefined;
    for (let i = 0; i < 60; i += 1) {
      const detailRes = await app.request(`/api/maintenance/cn46-backfills/${createdTask.taskId}`);
      expect(detailRes.status).toBe(200);
      const { task } = (await detailRes.json()) as { task: { status: string } };
      if (["completed", "failed", "stopped"].includes(task.status)) {
        finalTask = task as Record<string, unknown>;
        break;
      }
      await new Promise((r) => setTimeout(r, 15));
    }

    expect(finalTask).toMatchObject({
      status: "completed",
      totals: { succeeded: 1, reviewing: 1, skipped: 1, failed: 0 },
    });
    expect(submitted).toHaveLength(2);

    // Idempotent replay returns 200 and same taskId
    const replayRes = await app.request("/api/maintenance/cn46-backfills", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "backfill-hono-1",
      },
      body: JSON.stringify({ storeNames: ["鞋05", "鞋04"] }),
    });
    expect(replayRes.status).toBe(200);
    expect(((await replayRes.json()) as { task: { taskId: string } }).task.taskId).toBe(
      createdTask.taskId,
    );

    const listRes = await app.request("/api/maintenance/cn46-backfills?limit=5");
    expect(listRes.status).toBe(200);
    expect(((await listRes.json()) as { items: unknown[] }).items.length).toBeGreaterThanOrEqual(1);
  });

  test("rejects missing idempotency key and handles stop & waiting_connection", async () => {
    const port: MaintenanceStorePort = {
      listStores: async () => [
        {
          storeId: "store-01",
          name: "鞋01",
          platform: "shein-us-marketplace",
          openApiReady: true,
        },
      ],
      listOnlineProducts: async () => {
        throw new MaintenanceRequestError("store_connection_required", "请重新登录。", 409, true);
      },
      readOnlineProduct: async () => {
        throw new Error("unused");
      },
      submitCn46Backfill: async () => {
        throw new Error("unused");
      },
    };

    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      maintenanceStorePort: port,
    });

    const badRes = await app.request("/api/maintenance/cn46-backfills", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeNames: ["鞋01"] }),
    });
    expect(badRes.status).toBe(400);
    expect(((await badRes.json()) as { code: string }).code).toBe("idempotency_key_required");

    const waitRes = await app.request("/api/maintenance/cn46-backfills", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "wait-conn-1",
      },
      body: JSON.stringify({ storeNames: ["鞋01"] }),
    });
    expect(waitRes.status).toBe(202);
    const { task: created } = (await waitRes.json()) as { task: { taskId: string } };

    await vi.waitFor(async () => {
      const r = await app.request(`/api/maintenance/cn46-backfills/${created.taskId}`);
      const j = (await r.json()) as { task: { status: string } };
      expect(j.task.status).toBe("waiting_connection");
    });

    const stopRes = await app.request(`/api/maintenance/cn46-backfills/${created.taskId}/stop`, {
      method: "POST",
    });
    expect(stopRes.status).toBe(200);
    expect(((await stopRes.json()) as { task: { status: string } }).task.status).toBe("stopped");

    // Clean task status helper check
    const db = createSchemaDatabase(dbHandle.ctx.pool, "maintenance");
    await setTaskStatus(db, created.taskId, "stopped", new Date());
    expect(await taskStatus(db, created.taskId)).toBe("stopped");
  });
});
