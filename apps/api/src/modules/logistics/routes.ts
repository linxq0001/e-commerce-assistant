import { readFile } from "node:fs/promises";
import { Hono, type Context } from "hono";
import { checkLogisticsDispatch, withLogisticsDispatch, type LogisticsDispatch } from "./dispatch.js";
import type { SchemaDatabase } from "../../db/schema-db.js";
import { enqueueJob } from "../../jobs/queue.js";
import { LogisticsRequestError } from "./errors.js";
import { buildInboundWorkbookBytes } from "./inbound-excel.js";
import { createManualInboundExport } from "./manual-inbound-export.js";
import {
  createMiaoshouOpenApiConfigFromEnv,
  resolveMiaoshouSourceMode,
  type MiaoshouOpenApiConfig,
} from "./miaoshou-openapi.js";
import {
  createBindRun,
  createRefreshRun,
  createSyncRun,
  deleteInboundExport,
  getBindRun,
  getInboundExport,
  getInboundExportContent,
  getLatestRefreshActivityTime,
  getLogisticsSettings,
  getRefreshRun,
  getSyncRun,
  listBindRuns,
  listConnections,
  listInboundExports,
  listPendingInboundExportOrderNos,
  listRefreshRuns,
  listSyncRuns,
  markConnection,
  markInboundExportStatus,
  prepareRetrySyncRun,
  setShopmellHeadless,
} from "./store.js";
import {
  logisticsNodeKeys,
  logisticsSystems,
  type LogisticsNodeKey,
  type LogisticsSystem,
} from "./types.js";

const DEFAULT_LOGISTICS_REFRESH_INTERVAL_MS = 60 * 60_000;

export interface LogisticsRoutesOptions {
  database: SchemaDatabase;
  exportDir?: string;
  miaoshouOpenApiConfig?: MiaoshouOpenApiConfig;
  defaultShopmellHeadless?: boolean;
  refreshIntervalMs?: number;
  now?: () => Date;
}

async function readJsonBody<T = Record<string, unknown>>(c: Context): Promise<T> {
  const rawText = await c.req.text();
  const trimmed = rawText.trim();
  if (!trimmed) return {} as T;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    throw new LogisticsRequestError("invalid_json", "请求正文不是有效的 JSON。", 400);
  }
}

function parseRefreshIntervalMs(raw: string | undefined = process.env.LOGISTICS_REFRESH_INTERVAL_MS): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_LOGISTICS_REFRESH_INTERVAL_MS;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : DEFAULT_LOGISTICS_REFRESH_INTERVAL_MS;
}

async function computeNextRefreshAt(
  database: SchemaDatabase,
  now: Date,
  intervalMs: number,
): Promise<string | null> {
  if (intervalMs <= 0) return null;
  const latestAt = await getLatestRefreshActivityTime(database);
  if (!latestAt) {
    return new Date(now.getTime() + intervalMs).toISOString();
  }
  const lastMs = Date.parse(latestAt);
  if (!Number.isFinite(lastMs)) {
    return new Date(now.getTime() + intervalMs).toISOString();
  }
  return new Date(Math.max(now.getTime(), lastMs + intervalMs)).toISOString();
}

export function createLogisticsRoutes(options: LogisticsRoutesOptions) {
  const { database } = options;
  const now = options.now ?? (() => new Date());
  const defaultHeadless = options.defaultShopmellHeadless ?? true;
  const refreshIntervalMs = options.refreshIntervalMs ?? parseRefreshIntervalMs();
  const openApiConfig = options.miaoshouOpenApiConfig ?? createMiaoshouOpenApiConfigFromEnv();
  const rawSourceMode = resolveMiaoshouSourceMode();
  const effectiveSourceMode =
    (rawSourceMode === "openapi" || rawSourceMode === "auto") && openApiConfig ? "openapi" : "browser";

  return new Hono<{ Variables: { dispatch: LogisticsDispatch } }>()
    .use("*", async (c, next) => {
      if (c.req.method !== "POST") return next();
      await withLogisticsDispatch(database, async (dispatch) => {
        c.set("dispatch", dispatch);
        await next();
        if (c.error) throw c.error;
      });
    })
    .get("/settings", async (c) => {
      return c.json(await getLogisticsSettings(database, defaultHeadless), 200);
    })
    .put("/settings", async (c) => {
      const body = await readJsonBody<{ shopmellHeadless?: unknown }>(c);
      if (typeof body.shopmellHeadless !== "boolean") {
        throw new LogisticsRequestError("invalid_settings", "shopmellHeadless 必须是布尔值。", 400);
      }
      return c.json(await setShopmellHeadless(database, body.shopmellHeadless, now()), 200);
    })
    .get("/connections", async (c) => {
      return c.json({ items: await listConnections(database) }, 200);
    })
    .post("/connections/:system", async (c) => {
      const { database, appDb } = c.var.dispatch;
      const system = c.req.param("system") as LogisticsSystem;
      if (!logisticsSystems.includes(system)) {
        throw new LogisticsRequestError("not_found", "不支持该物流系统。", 404);
      }
      if (system === "miaoshou" && effectiveSourceMode === "openapi") {
        await markConnection(database, "miaoshou", "connected", now());
        return c.json({ system, status: "connected" }, 200);
      }
      await checkLogisticsDispatch(database, "connect");
      const job = await enqueueJob(appDb, {
        type: "logistics.connect_system",
        capability: "shopmell",
        payload: { system },
      });
      return c.json(
        {
          queued: true,
          jobId: job.id,
          system,
          status: "queued",
          capability: job.capability,
        },
        202,
      );
    })
    .get("/sync-runs", async (c) => {
      return c.json({ items: await listSyncRuns(database) }, 200);
    })
    .post("/sync-runs", async (c) => {
      const { database, appDb } = c.var.dispatch;
      await checkLogisticsDispatch(database, "sync");
      const created = await createSyncRun(database, "manual", now());
      if (!created.reused) {
        await enqueueJob(appDb, {
          type: "logistics.sync_run",
          capability: "shopmell",
          payload: { runId: created.runId },
        });
      }
      const run = await getSyncRun(database, created.runId);
      return c.json({ ...created, run }, created.reused ? 200 : 202);
    })
    .get("/sync-runs/:runId", async (c) => {
      const item = await getSyncRun(database, c.req.param("runId"));
      if (!item) {
        throw new LogisticsRequestError("not_found", "找不到同步任务。", 404);
      }
      return c.json({ run: item }, 200);
    })
    .post("/sync-runs/:runId/retry", async (c) => {
      const { database, appDb } = c.var.dispatch;
      await checkLogisticsDispatch(database, "sync");
      const runId = c.req.param("runId");
      const body = await readJsonBody<{ nodeKey?: unknown }>(c);
      if (
        body.nodeKey !== undefined
        && (typeof body.nodeKey !== "string" || !logisticsNodeKeys.includes(body.nodeKey as LogisticsNodeKey))
      ) {
        throw new LogisticsRequestError("invalid_node_key", "无效的同步流程节点标识。", 400);
      }
      const prepared = await prepareRetrySyncRun(
        database,
        runId,
        body.nodeKey as LogisticsNodeKey | undefined,
        now(),
      );
      if (!prepared.ok) {
        if (prepared.reason === "run_not_found" || prepared.reason === "node_not_found") {
          throw new LogisticsRequestError(prepared.reason, "找不到指定的同步任务或节点。", 404);
        }
        const detailByReason = {
          sync_in_progress: "已有同步任务正在运行，请等待当前任务结束后再重试。",
          no_failed_node: "当前同步任务没有可重试的失败节点。",
          node_not_failed: "仅支持重试处于失败状态的节点。",
          missing_inbound_export: "找不到该同步任务对应的入库单导出记录，请重新执行「立即同步」。",
        };
        throw new LogisticsRequestError(prepared.reason, detailByReason[prepared.reason], 409);
      }
      await enqueueJob(appDb, {
        type: "logistics.sync_run",
        capability: "shopmell",
        payload: { runId: prepared.runId, startFromNodeKey: prepared.nodeKey },
      });
      const run = await getSyncRun(database, prepared.runId);
      return c.json({ runId: prepared.runId, nodeKey: prepared.nodeKey, run }, 202);
    })
    .get("/inbound-exports", async (c) => {
      const q = c.req.query("q") ?? "";
      const rawLimit = Number.parseInt(c.req.query("limit") ?? "", 10);
      const limit = Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 500) : 200;
      return c.json({ items: await listInboundExports(database, limit, q) }, 200);
    })
    .post("/inbound-exports", async (c) => {
      const { database, appDb } = c.var.dispatch;
      const body = await readJsonBody<{ rows?: unknown; autoExecute?: unknown; mode?: unknown }>(c);
      if (body.mode !== undefined && body.mode !== "create" && body.mode !== "update") {
        throw new LogisticsRequestError(
          "invalid_manual_inbound_mode",
          "请选择新增入库单或更新物流。",
          400,
        );
      }
      await checkLogisticsDispatch(database, body.autoExecute === true ? "import" : "edit");
      const result = await createManualInboundExport(database, {
        exportDir: options.exportDir,
        rows: body.rows,
        now: now(),
        updateOnly: body.mode === "update",
      });
      if (!result.ok) {
        throw new LogisticsRequestError(
          result.code,
          result.detail,
          result.status,
          false,
          result.duplicateOrderNos ? { duplicateOrderNos: result.duplicateOrderNos } : {},
        );
      }
      if (!result.export) {
        return c.json(
          {
            export: null,
            updatedExports: result.updatedExports,
            createdOrderNos: result.createdOrderNos,
            updatedOrderNos: result.updatedOrderNos,
            unchangedOrderNos: result.unchangedOrderNos,
            autoExecuted: false,
          },
          200,
        );
      }
      if (body.autoExecute === true) {
        const exportId = result.export.exportId;
        const claimed = await markInboundExportStatus(
          database,
          exportId,
          "importing",
          "已提交云端任务队列，等待本地 ShopMell Worker 建立入库单…",
          now(),
        );
        if (claimed) {
          await enqueueJob(appDb, {
            type: "logistics.import_inbound",
            capability: "shopmell",
            payload: { exportId },
          });
          const updated = await getInboundExport(database, exportId);
          return c.json(
            {
              export: updated ?? result.export,
              updatedExports: result.updatedExports,
              createdOrderNos: result.createdOrderNos,
              updatedOrderNos: result.updatedOrderNos,
              unchangedOrderNos: result.unchangedOrderNos,
              autoExecuted: true,
            },
            201,
          );
        }
        return c.json(
          {
            export: result.export,
            updatedExports: result.updatedExports,
            createdOrderNos: result.createdOrderNos,
            updatedOrderNos: result.updatedOrderNos,
            unchangedOrderNos: result.unchangedOrderNos,
            autoExecuted: false,
            autoExecuteDetail: "该入库单正在导入中，请稍候查看结果。",
          },
          201,
        );
      }
      return c.json(
        {
          export: result.export,
          updatedExports: result.updatedExports,
          createdOrderNos: result.createdOrderNos,
          updatedOrderNos: result.updatedOrderNos,
          unchangedOrderNos: result.unchangedOrderNos,
          autoExecuted: false,
        },
        201,
      );
    })
    .delete("/inbound-exports/:exportId", async (c) => {
      const result = await deleteInboundExport(database, c.req.param("exportId"), now());
      if (result === "busy") {
        throw new LogisticsRequestError(
          "inbound_export_busy",
          "入库单正在处理，请等待任务结束后再删除。",
          409,
          true,
        );
      }
      if (result === "not_found") {
        throw new LogisticsRequestError("not_found", "找不到对应的入库单任务记录。", 404);
      }
      return c.body(null, 204);
    })
    .get("/inbound-exports/:exportId/download", async (c) => {
      const record = await getInboundExportContent(database, c.req.param("exportId"));
      if (!record) {
        throw new LogisticsRequestError("not_found", "找不到对应的建单 Excel 记录。", 404);
      }
      let bytes: Uint8Array;
      try {
        bytes = await readFile(record.filePath);
      } catch {
        bytes = record.fileContent ?? buildInboundWorkbookBytes(record.rows);
      }
      const normalized = new Uint8Array(bytes.byteLength);
      normalized.set(bytes);
      return c.body(normalized.buffer, 200, {
        "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition": `attachment; filename="${encodeURIComponent(record.fileName)}"`,
        "content-length": String(normalized.byteLength),
      });
    })
    .post("/inbound-exports/:exportId/import", async (c) => {
      const { database, appDb } = c.var.dispatch;
      await checkLogisticsDispatch(database, "import");
      const exportId = c.req.param("exportId");
      const record = await getInboundExport(database, exportId);
      if (!record) {
        throw new LogisticsRequestError("not_found", "找不到对应的建单 Excel 记录。", 404);
      }
      if (record.importStatus === "imported") {
        throw new LogisticsRequestError(
          "already_imported",
          "该入库单已导入 ShopMell，无需重复导入。",
          409,
        );
      }
      if (record.importStatus === "importing") {
        throw new LogisticsRequestError(
          "import_in_progress",
          "该建单任务正在导入 ShopMell，请稍候。",
          409,
          true,
        );
      }
      const claimed = await markInboundExportStatus(
        database,
        exportId,
        "importing",
        "已提交云端任务队列，等待本地 ShopMell Worker 建立入库单…",
        now(),
      );
      if (!claimed) {
        throw new LogisticsRequestError(
          "import_in_progress",
          "该建单任务正在导入 ShopMell，请稍候。",
          409,
          true,
        );
      }
      const job = await enqueueJob(appDb, {
        type: "logistics.import_inbound",
        capability: "shopmell",
        payload: { exportId },
      });
      const updated = await getInboundExport(database, exportId);
      return c.json({ export: updated ?? record, queued: true, jobId: job.id }, 202);
    })
    .post("/inbound-exports/:exportId/bind", async (c) => {
      const { database, appDb } = c.var.dispatch;
      await checkLogisticsDispatch(database, "bind");
      const exportId = c.req.param("exportId");
      const record = await getInboundExport(database, exportId);
      if (!record) {
        throw new LogisticsRequestError("not_found", "找不到对应的建单 Excel 记录。", 404);
      }
      if (record.importStatus === "imported") {
        throw new LogisticsRequestError(
          "already_imported",
          "该入库单已导入 ShopMell，不再进行商品绑定。",
          409,
        );
      }
      const orderNos = record.rows.map((row) => row.orderNo);
      const created = await createBindRun(database, "export", now(), exportId);
      if (!created.reused) {
        await enqueueJob(appDb, {
          type: "logistics.bind_run",
          capability: "shopmell",
          payload: {
            bindId: created.bindId,
            exportId,
            orderNos,
          },
        });
      }
      const run = await getBindRun(database, created.bindId);
      return c.json({ ...created, run }, created.reused ? 200 : 202);
    })
    .get("/refresh-runs", async (c) => {
      const [items, nextRefreshAt] = await Promise.all([
        listRefreshRuns(database),
        computeNextRefreshAt(database, now(), refreshIntervalMs),
      ]);
      return c.json(
        {
          items,
          nextRefreshAt,
          miaoshouSourceMode: effectiveSourceMode,
        },
        200,
      );
    })
    .post("/refresh-runs", async (c) => {
      const { database, appDb } = c.var.dispatch;
      await checkLogisticsDispatch(database, "refresh");
      const created = await createRefreshRun(database, "manual", now());
      if (!created.reused) {
        await enqueueJob(appDb, {
          type: "logistics.refresh_run",
          capability: "shopmell",
          payload: { refreshId: created.refreshId },
        });
      }
      const run = await getRefreshRun(database, created.refreshId);
      return c.json({ ...created, run }, created.reused ? 200 : 202);
    })
    .get("/bind-runs", async (c) => {
      return c.json({ items: await listBindRuns(database) }, 200);
    })
    .post("/bind-runs", async (c) => {
      const { database, appDb } = c.var.dispatch;
      await checkLogisticsDispatch(database, "bind");
      const orderNos = await listPendingInboundExportOrderNos(database);
      if (orderNos.length === 0) {
        throw new LogisticsRequestError(
          "no_inbound_orders",
          "暂无待导入的入库单订单需要绑定商品。",
          409,
        );
      }
      const created = await createBindRun(database, "manual", now());
      if (!created.reused) {
        await enqueueJob(appDb, {
          type: "logistics.bind_run",
          capability: "shopmell",
          payload: {
            bindId: created.bindId,
            orderNos,
          },
        });
      }
      const run = await getBindRun(database, created.bindId);
      return c.json({ ...created, run }, created.reused ? 200 : 202);
    });
}
