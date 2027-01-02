import { Hono } from "hono";
import { z } from "zod";
import type { SchemaDatabase } from "../../db/schema-db.js";
import { runCn46BackfillTask } from "./cn46-backfill.js";
import { MaintenanceRequestError } from "./errors.js";
import { createOperationsRoutes } from "./operations-routes.js";
import {
  createTask,
  finalizeTaskStop,
  getTask,
  listStopRequestedTaskIds,
  listTasks,
  requestTaskStop,
} from "./store.js";
import {
  defaultCn46StoreOrder,
  type MaintenanceCatalogPort,
  type MaintenanceStore,
  type MaintenanceStorePort,
} from "./types.js";

const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

export interface MaintenanceRoutesOptions {
  database: SchemaDatabase;
  storePort: MaintenanceStorePort;
  catalogPort?: MaintenanceCatalogPort;
  now?: () => Date;
}

export function createMaintenanceRoutes(options: MaintenanceRoutesOptions) {
  const { database, storePort, catalogPort } = options;
  const now = options.now ?? (() => new Date());
  const active = new Set<string>();

  const schedule = (taskId: string) => {
    if (active.has(taskId)) return;
    active.add(taskId);
    queueMicrotask(
      () =>
        void runCn46BackfillTask({
          database,
          taskId,
          storePort,
          now,
        })
          .catch(() => undefined)
          .finally(() => active.delete(taskId)),
    );
  };

  return new Hono()
    .route(
      "/operations",
      createOperationsRoutes({
        database,
        storePort,
        ...(catalogPort ? { catalogPort } : {}),
        now,
      }),
    )
    .get("/cn46-backfills", async (c) => {
      const parsed = listQuerySchema.safeParse({ limit: c.req.query("limit") });
      const limit = parsed.success ? (parsed.data.limit ?? 10) : 10;
      const items = await listTasks(database, limit);
      return c.json({ items }, 200);
    })
    .post("/cn46-backfills", async (c) => {
      let body: { storeNames?: unknown };
      try {
        body = (await c.req.json()) as { storeNames?: unknown };
      } catch {
        throw new MaintenanceRequestError("invalid_json", "请求正文不是有效 JSON。", 400);
      }

      const storeNames = parseStoreNames(body.storeNames);
      const idempotencyKey = c.req.header("idempotency-key")?.trim();
      if (!idempotencyKey) {
        throw new MaintenanceRequestError("idempotency_key_required", "缺少幂等键。", 400);
      }

      const available = await storePort.listStores();
      const stores = storeNames.map((name) => {
        const store = resolveStore(available, name);
        if (!store) {
          throw new MaintenanceRequestError("store_not_found", `找不到目标店铺 ${name}。`, 404);
        }
        if (store.platform !== "shein-us-marketplace") {
          throw new MaintenanceRequestError(
            "unsupported_store",
            `${name} 不是 SHEIN US 店铺。`,
            409,
          );
        }
        if (store.browserProvider !== "ziniao" && !store.openApiReady) {
          throw new MaintenanceRequestError(
            "ziniao_binding_required",
            `${name} 尚未绑定紫鸟，且未完成 SHEIN OpenAPI 授权。`,
            409,
          );
        }
        return { ...store, name };
      });

      const created = await createTask(database, idempotencyKey, stores, now());
      const task = (await getTask(database, created.taskId))!;
      if (
        !created.idempotent
        || ["queued", "running", "waiting_connection"].includes(task.status)
      ) {
        schedule(created.taskId);
      }
      return c.json({ task }, created.idempotent ? 200 : 202);
    })
    .post("/cn46-backfills/:taskId/stop", async (c) => {
      const taskId = c.req.param("taskId");
      const status = await requestTaskStop(database, taskId, now());
      if (!status) {
        throw new MaintenanceRequestError("task_not_found", "找不到补码任务。", 404);
      }
      if (status === "stop_requested") {
        for (const stoppingTaskId of await listStopRequestedTaskIds(database)) {
          if (!active.has(stoppingTaskId)) {
            await finalizeTaskStop(database, stoppingTaskId, now());
          }
        }
      }
      const task = (await getTask(database, taskId))!;
      return c.json({ task }, 200);
    })
    .get("/cn46-backfills/:taskId", async (c) => {
      const taskId = c.req.param("taskId");
      const task = await getTask(database, taskId);
      if (!task) {
        throw new MaintenanceRequestError("task_not_found", "找不到补码任务。", 404);
      }
      return c.json({ task }, 200);
    });
}

function resolveStore(
  available: MaintenanceStore[],
  requestedName: string,
): MaintenanceStore | undefined {
  const requestedKey = cn46StoreKey(requestedName);
  const matches = available.filter((store) =>
    [store.name, store.browserStoreName]
      .filter((alias): alias is string => typeof alias === "string")
      .some(
        (alias) =>
          alias.trim() === requestedName
          || (requestedKey !== undefined && cn46StoreKey(alias) === requestedKey),
      ),
  );
  if (matches.length > 1) {
    throw new MaintenanceRequestError(
      "ambiguous_store",
      `目标店铺 ${requestedName} 对应多个店铺，请检查店铺名称和紫鸟绑定。`,
      409,
    );
  }
  return matches[0];
}

function cn46StoreKey(value: string): string | undefined {
  const match = /^(?:女)?鞋-?0*([1-5])$/.exec(value.trim().replaceAll(" ", ""));
  return match ? `shoe-${match[1]}` : undefined;
}

function parseStoreNames(value: unknown): string[] {
  if (value === undefined) return [...defaultCn46StoreOrder];
  if (
    !Array.isArray(value)
    || value.length === 0
    || value.some((name) => typeof name !== "string" || !name.trim())
  ) {
    throw new MaintenanceRequestError(
      "invalid_store_names",
      "storeNames 必须是非空店铺名称数组。",
      400,
    );
  }
  return [...new Set(value.map((name) => (name as string).trim()))];
}
