import type { IncomingMessage, ServerResponse } from "node:http";
import {
  sendJson,
  sendProblem,
  type AsyncLocalServiceExtension,
  type AsyncServiceDatabase,
} from "@commerce/service-runtime";
import { runCn46BackfillTask } from "./cn46-backfill.js";
import { MaintenanceRequestError } from "./maintenance-errors.js";
import {
  createTask,
  finalizeTaskStop,
  getTask,
  listStopRequestedTaskIds,
  listTasks,
  migrateMaintenance,
  requestTaskStop,
  stopUnattendedTasks,
} from "./maintenance-store.js";
import {
  defaultCn46StoreOrder,
  type MaintenanceStore,
  type StoreMaintenanceGateway,
} from "./maintenance-types.js";

export interface MaintenanceRouteDependencies {
  gateway: StoreMaintenanceGateway;
  now: () => Date;
}

export function createMaintenanceServiceExtension(
  dependencies: MaintenanceRouteDependencies,
): AsyncLocalServiceExtension {
  const active = new Set<string>();
  const schedule = (database: AsyncServiceDatabase, taskId: string) => {
    if (active.has(taskId)) return;
    active.add(taskId);
    queueMicrotask(() => void runCn46BackfillTask({
      database,
      taskId,
      gateway: dependencies.gateway,
      now: dependencies.now,
    }).catch(() => undefined).finally(() => active.delete(taskId)));
  };
  return {
    async migrateDatabase(database) {
      await migrateMaintenance(database);
      await stopUnattendedTasks(database, dependencies.now());
    },
    extendOpenApi(document) {
      const paths = document.paths as Record<string, unknown>;
      paths["/v1/cn46-backfills"] = {
        get: { operationId: "listCn46Backfills", responses: { "200": { description: "CN46 backfill tasks" } } },
        post: { operationId: "createCn46Backfill", responses: { "202": { description: "CN46 backfill queued" } } },
      };
      paths["/v1/cn46-backfills/{taskId}"] = {
        get: { operationId: "getCn46Backfill", responses: { "200": { description: "CN46 backfill task" } } },
      };
      paths["/v1/cn46-backfills/{taskId}/stop"] = {
        post: { operationId: "stopCn46Backfill", responses: { "200": { description: "CN46 backfill stopped" } } },
      };
    },
    handleRequest: async (request, response, database) => {
      const url = new URL(request.url ?? "/", "http://maintenance-service.local");
      if (request.method === "GET" && url.pathname === "/v1/cn46-backfills") {
        const limitParam = Number.parseInt(url.searchParams.get("limit") ?? "10", 10);
        const items = await listTasks(database, Number.isFinite(limitParam) ? limitParam : 10);
        sendJson(response, 200, { items });
        return true;
      }
      if (request.method === "POST" && url.pathname === "/v1/cn46-backfills") {
        try {
          const body = await readJson(request) as { storeNames?: unknown };
          const storeNames = parseStoreNames(body.storeNames);
          const idempotencyKey = header(request, "idempotency-key");
          if (!idempotencyKey) throw new MaintenanceRequestError("idempotency_key_required", "缺少幂等键。", 400);
          const available = await dependencies.gateway.listStores();
          const stores = storeNames.map((name) => {
            const store = resolveStore(available, name);
            if (!store) throw new MaintenanceRequestError("store_not_found", `找不到目标店铺 ${name}。`, 404);
            if (store.platform !== "shein-us-marketplace") {
              throw new MaintenanceRequestError("unsupported_store", `${name} 不是 SHEIN US 店铺。`, 409);
            }
            if (store.browserProvider !== "ziniao" && !store.openApiReady) {
              throw new MaintenanceRequestError("ziniao_binding_required", `${name} 尚未绑定紫鸟，且未完成 SHEIN OpenAPI 授权。`, 409);
            }
            return { ...store, name };
          });
          const created = await createTask(database, idempotencyKey, stores, dependencies.now());
          const task = (await getTask(database, created.taskId))!;
          if (!created.idempotent || ["queued", "running", "waiting_connection"].includes(task.status)) {
            schedule(database, created.taskId);
          }
          sendJson(response, created.idempotent ? 200 : 202, { task });
        } catch (error) {
          sendMaintenanceError(response, error);
        }
        return true;
      }

      const stop = /^\/v1\/cn46-backfills\/([^/]+)\/stop$/.exec(url.pathname);
      if (request.method === "POST" && stop) {
        const taskId = decodeURIComponent(stop[1]!);
        const status = await requestTaskStop(database, taskId, dependencies.now());
        if (!status) {
          sendMaintenanceError(response, new MaintenanceRequestError("task_not_found", "找不到补码任务。", 404));
        } else {
          if (status === "stop_requested") {
            for (const stoppingTaskId of await listStopRequestedTaskIds(database)) {
              if (!active.has(stoppingTaskId)) {
                await finalizeTaskStop(database, stoppingTaskId, dependencies.now());
              }
            }
          }
          sendJson(response, 200, { task: (await getTask(database, taskId))! });
        }
        return true;
      }

      const detail = /^\/v1\/cn46-backfills\/([^/]+)$/.exec(url.pathname);
      if (request.method === "GET" && detail) {
        const task = await getTask(database, decodeURIComponent(detail[1]!));
        if (!task) {
          sendMaintenanceError(response, new MaintenanceRequestError("task_not_found", "找不到补码任务。", 404));
        } else {
          sendJson(response, 200, { task });
        }
        return true;
      }
      return false;
    },
  };
}

function resolveStore(available: MaintenanceStore[], requestedName: string): MaintenanceStore | undefined {
  const requestedKey = cn46StoreKey(requestedName);
  const matches = available.filter((store) => [store.name, store.browserStoreName]
    .filter((alias): alias is string => typeof alias === "string")
    .some((alias) => alias.trim() === requestedName
      || (requestedKey !== undefined && cn46StoreKey(alias) === requestedKey)));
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
  if (!Array.isArray(value) || value.length === 0 || value.some((name) => typeof name !== "string" || !name.trim())) {
    throw new MaintenanceRequestError("invalid_store_names", "storeNames 必须是非空店铺名称数组。", 400);
  }
  return [...new Set(value.map((name) => (name as string).trim()))];
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  try {
    return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
  } catch {
    throw new MaintenanceRequestError("invalid_json", "请求正文不是有效 JSON。", 400);
  }
}

function header(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function sendMaintenanceError(response: ServerResponse, error: unknown): void {
  const known = error instanceof MaintenanceRequestError
    ? error
    : new MaintenanceRequestError("internal_error", "维护服务无法完成请求。", 500, true);
  sendProblem(response, {
    type: `urn:commerce-assistant:problem:${known.code}`,
    title: "Maintenance request failed",
    status: known.status,
    code: known.code,
    detail: known.message,
    retryable: known.retryable,
  });
}
