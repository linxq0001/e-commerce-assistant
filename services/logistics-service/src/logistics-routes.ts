import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  enqueuePersistedJob,
  sendJson,
  sendProblem,
  type AsyncLocalServiceExtension,
  type AsyncServiceDatabase,
} from "@commerce/service-runtime";
import { buildInboundWorkbookBytes } from "./inbound-excel.js";
import {
  createBindRun,
  createRefreshRun,
  createSyncRun,
  deleteInboundExport,
  finishBindRun,
  getBindRun,
  getInboundExport,
  getInboundExportContent,
  getLogisticsSettings,
  getRefreshRun,
  getSyncRun,
  listBindRuns,
  listConnections,
  listInboundExports,
  listPendingInboundExportOrderNos,
  listRefreshRuns,
  listSyncRuns,
  loadHistoricalColorSlugMap,
  markConnection,
  markInboundExportStatus,
  migrateLogistics,
  prepareRetrySyncRun,
  recordBindResults,
  setShopmellHeadless,
  startBindRun,
  type BindTrigger,
  type RefreshTrigger,
  type RetrySyncPreparationResult,
  type SyncTrigger,
} from "./logistics-store.js";
import { createLogisticsRefreshController } from "./logistics-schedule.js";
import {
  LogisticsLoginRequiredError,
  LogisticsProfileInUseError,
  runLogisticsSync,
  systemLabel,
} from "./logistics-sync.js";
import {
  createMiaoshouOpenApiConfigFromEnv,
  createProcurementLogisticsClient,
  resolveMiaoshouSourceMode,
} from "./miaoshou-openapi.js";
import {
  logisticsNodeKeys,
  logisticsSystems,
  type LogisticsAutomation,
  type LogisticsInboundExport,
  type LogisticsNodeKey,
  type LogisticsSystem,
  type ProcurementLogisticsClient,
} from "./logistics-types.js";
import { createManualInboundExport } from "./manual-inbound-export.js";

export type LogisticsServiceMode = "cloud" | "local" | "all";

export function parseLogisticsServiceMode(raw = process.env.LOGISTICS_SERVICE_MODE): LogisticsServiceMode {
  const normalized = raw?.trim().toLowerCase();
  if (!normalized) return "all";
  if (normalized === "cloud" || normalized === "local" || normalized === "all") {
    return normalized;
  }
  throw new Error(`Invalid LOGISTICS_SERVICE_MODE "${raw}". Expected "cloud", "local", or "all".`);
}

export const CLOUD_LOGISTICS_CONNECT_JOB_KIND = "logistics.connect_system";
export const CLOUD_LOGISTICS_SYNC_JOB_KIND = "logistics.sync_run";
export const CLOUD_LOGISTICS_REFRESH_JOB_KIND = "logistics.refresh_run";
export const CLOUD_LOGISTICS_BIND_JOB_KIND = "logistics.bind_run";
export const CLOUD_LOGISTICS_IMPORT_JOB_KIND = "logistics.import_inbound";

export interface LogisticsController {
  trigger(trigger: SyncTrigger): Promise<{ runId: string; reused: boolean }>;
  triggerDirectImport(exportId: string): Promise<
    | { ok: true; export: LogisticsInboundExport }
    | { ok: false; reason: "not_supported" | "not_found" | "already_imported" | "import_in_progress" }
  >;
  retryNode(runId: string, nodeKey?: LogisticsNodeKey): Promise<RetrySyncPreparationResult>;
  triggerRefresh(trigger?: RefreshTrigger): Promise<{ refreshId: string; reused: boolean }>;
  triggerBind(options?: {
    trigger?: BindTrigger;
    exportId?: string;
    orderNos?: string[];
  }): Promise<{ bindId: string; reused: boolean }>;
  tickRefresh(): Promise<boolean>;
  connect(system: LogisticsSystem): Promise<"connected" | "needs_login">;
  close(): Promise<void>;
}

export function createLogisticsServiceExtension(
  automation: LogisticsAutomation,
  now: () => Date,
  options: {
    dataDir?: string;
    mode?: LogisticsServiceMode;
    logisticsClient?: ProcurementLogisticsClient;
    refreshIntervalMs?: number;
    defaultShopmellHeadless?: boolean;
    onShopmellHeadlessChange?: (shopmellHeadless: boolean) => void;
  } = {},
): AsyncLocalServiceExtension & { controller: LogisticsController } {
  const mode = options.mode ?? parseLogisticsServiceMode();
  let database: AsyncServiceDatabase | undefined;
  let closed = false;
  const active = new Set<string>();
  const activeBind = new Set<string>();
  const activeImport = new Set<string>();
  const activeSyncPromises = new Set<Promise<void>>();
  const exportDir = options.dataDir ? join(options.dataDir, "exports") : undefined;
  const logisticsClient = options.logisticsClient ?? createProcurementLogisticsClient({
    mode: resolveMiaoshouSourceMode(),
    openApiConfig: createMiaoshouOpenApiConfigFromEnv(),
    automation,
    now,
  });
  const refreshController = createLogisticsRefreshController({
    database: () => (closed ? undefined : database),
    logisticsClient,
    automation,
    now,
    ...(options.refreshIntervalMs !== undefined ? { refreshIntervalMs: options.refreshIntervalMs } : {}),
  });
  const schedule = (runId: string, startFromNodeKey?: LogisticsNodeKey) => {
    if (closed || !database || active.has(runId)) return;
    active.add(runId);
    const task = new Promise<void>((resolve) => {
      queueMicrotask(() => {
        if (closed || !database) {
          active.delete(runId);
          resolve();
          return;
        }
        void runLogisticsSync(
          database,
          runId,
          automation,
          now,
          {
            ...(exportDir ? { exportDir } : {}),
            ...(startFromNodeKey ? { startFromNodeKey } : {}),
            logisticsClient,
          },
        )
          .catch(() => undefined)
          .finally(() => {
            active.delete(runId);
            resolve();
          });
      });
    });
    activeSyncPromises.add(task);
    void task.finally(() => activeSyncPromises.delete(task));
  };
  const scheduleBind = (bindId: string, orderNos?: string[]) => {
    if (closed || !database || activeBind.has(bindId)) return;
    activeBind.add(bindId);
    const task = new Promise<void>((resolve) => {
      queueMicrotask(() => {
        if (closed || !database) {
          activeBind.delete(bindId);
          resolve();
          return;
        }
        void executeBindRun(database, bindId, automation, now, orderNos)
          .catch(() => undefined)
          .finally(() => {
            activeBind.delete(bindId);
            resolve();
          });
      });
    });
    activeSyncPromises.add(task);
    void task.finally(() => activeSyncPromises.delete(task));
  };
  const scheduleDirectImport = (exportId: string, filePath: string) => {
    if (closed || !database || activeImport.has(exportId)) return;
    activeImport.add(exportId);
    const task = new Promise<void>((resolve) => {
      queueMicrotask(() => {
        if (closed || !database) {
          activeImport.delete(exportId);
          resolve();
          return;
        }
        void executeDirectImport(database, exportId, filePath, automation, now)
          .catch(() => undefined)
          .finally(() => {
            activeImport.delete(exportId);
            resolve();
          });
      });
    });
    activeSyncPromises.add(task);
    void task.finally(() => activeSyncPromises.delete(task));
  };
  const controller: LogisticsController = {
    async trigger(trigger) {
      if (!database) throw new Error("物流服务数据库尚未就绪。");
      const created = await createSyncRun(database, trigger, now());
      if (mode === "cloud") {
        if (!created.reused) {
          await enqueuePersistedJob(database, {
            kind: CLOUD_LOGISTICS_SYNC_JOB_KIND,
            payload: { runId: created.runId },
            requiredCapabilities: ["shopmell"],
            now: now(),
          });
        }
      } else {
        schedule(created.runId);
      }
      return created;
    },
    async triggerDirectImport(exportId) {
      if (!database) throw new Error("物流服务数据库尚未就绪。");
      if (mode !== "cloud" && !automation.importShopmellInboundExcel) {
        return { ok: false, reason: "not_supported" };
      }
      const record = await getInboundExport(database, exportId);
      if (!record) {
        return { ok: false, reason: "not_found" };
      }
      if (record.importStatus === "imported") return { ok: false, reason: "already_imported" };
      if (record.importStatus === "importing" || activeImport.has(exportId)) {
        return { ok: false, reason: "import_in_progress" };
      }
      const claimed = await markInboundExportStatus(
        database,
        exportId,
        "importing",
        mode === "cloud"
          ? "已提交云端任务队列，等待本地 ShopMell Worker 建立入库单…"
          : "正在打开 ShopMell 上传 Excel 建立入库单…",
        now(),
      );
      if (!claimed) return { ok: false, reason: "import_in_progress" };
      const updated = (await getInboundExport(database, exportId))!;
      if (mode === "cloud") {
        await enqueuePersistedJob(database, {
          kind: CLOUD_LOGISTICS_IMPORT_JOB_KIND,
          payload: { exportId },
          requiredCapabilities: ["shopmell"],
          now: now(),
        });
      } else {
        scheduleDirectImport(exportId, record.filePath);
      }
      return { ok: true, export: updated };
    },
    async retryNode(runId, nodeKey) {
      if (!database) throw new Error("物流服务数据库尚未就绪。");
      const prepared = await prepareRetrySyncRun(database, runId, nodeKey, now());
      if (prepared.ok) {
        if (mode === "cloud") {
          await enqueuePersistedJob(database, {
            kind: CLOUD_LOGISTICS_SYNC_JOB_KIND,
            payload: { runId: prepared.runId, startFromNodeKey: prepared.nodeKey },
            requiredCapabilities: ["shopmell"],
            now: now(),
          });
        } else {
          schedule(prepared.runId, prepared.nodeKey);
        }
      }
      return prepared;
    },
    async triggerRefresh(trigger = "manual") {
      if (!database) throw new Error("物流服务数据库尚未就绪。");
      if (mode === "cloud") {
        const created = await createRefreshRun(database, trigger, now());
        if (!created.reused) {
          await enqueuePersistedJob(database, {
            kind: CLOUD_LOGISTICS_REFRESH_JOB_KIND,
            payload: { refreshId: created.refreshId },
            requiredCapabilities: ["shopmell"],
            now: now(),
          });
        }
        return created;
      }
      return refreshController.trigger(trigger);
    },
    async triggerBind(bindOptions) {
      if (!database) throw new Error("物流服务数据库尚未就绪。");
      const created = await createBindRun(
        database,
        bindOptions?.trigger ?? "manual",
        now(),
        bindOptions?.exportId,
      );
      if (mode === "cloud") {
        if (!created.reused) {
          await enqueuePersistedJob(database, {
            kind: CLOUD_LOGISTICS_BIND_JOB_KIND,
            payload: {
              bindId: created.bindId,
              ...(bindOptions?.exportId ? { exportId: bindOptions.exportId } : {}),
              ...(bindOptions?.orderNos ? { orderNos: bindOptions.orderNos } : {}),
            },
            requiredCapabilities: ["shopmell"],
            now: now(),
          });
        }
      } else {
        scheduleBind(created.bindId, bindOptions?.orderNos);
      }
      return created;
    },
    tickRefresh() {
      return refreshController.tick();
    },
    async connect(system) {
      if (!database) throw new Error("物流服务数据库尚未就绪。");
      const checked = await automation.connect(system, false);
      if (checked === "connected") {
        await markConnection(database, system, "connected", now());
        return "connected";
      }
      const status = await automation.connect(system, true);
      await markConnection(database, system, status, now());
      return status;
    },
    async close() {
      closed = true;
      await refreshController.close();
      await Promise.allSettled([...activeSyncPromises]);
    },
  };

  return {
    controller,
    async migrateDatabase(opened) {
      await migrateLogistics(opened);
      database = opened;
      const settings = await getLogisticsSettings(opened, options.defaultShopmellHeadless ?? true);
      options.onShopmellHeadlessChange?.(settings.shopmellHeadless);
    },
    extendOpenApi(document) {
      const paths = document.paths as Record<string, unknown>;
      paths["/v1/settings"] = {
        get: { operationId: "getLogisticsSettings", responses: { "200": { description: "Settings" } } },
        put: { operationId: "updateLogisticsSettings", responses: { "200": { description: "Updated settings" } } },
      };
      paths["/v1/connections"] = { get: { operationId: "listLogisticsConnections", responses: { "200": { description: "Connections" } } } };
      paths["/v1/connections/{system}"] = { post: { operationId: "connectLogisticsSystem", responses: { "200": { description: "Connected" } } } };
      paths["/v1/sync-runs"] = {
        get: { operationId: "listLogisticsSyncRuns", responses: { "200": { description: "Sync runs" } } },
        post: { operationId: "createLogisticsSyncRun", responses: { "202": { description: "Sync queued" } } },
      };
      paths["/v1/sync-runs/{runId}"] = { get: { operationId: "getLogisticsSyncRun", responses: { "200": { description: "Sync run" } } } };
      paths["/v1/sync-runs/{runId}/retry"] = { post: { operationId: "retryLogisticsSyncRunNode", responses: { "202": { description: "Sync retry queued" } } } };
      paths["/v1/inbound-exports"] = {
        get: { operationId: "listInboundExports", responses: { "200": { description: "Inbound exports" } } },
        post: { operationId: "createManualInboundExport", responses: { "201": { description: "Manual inbound export created" } } },
      };
      paths["/v1/inbound-exports/{exportId}"] = { delete: { operationId: "deleteInboundExport", responses: { "204": { description: "Deleted" } } } };
      paths["/v1/inbound-exports/{exportId}/download"] = { get: { operationId: "downloadInboundExport", responses: { "200": { description: "Workbook" } } } };
      paths["/v1/inbound-exports/{exportId}/import"] = { post: { operationId: "importInboundExport", responses: { "200": { description: "Imported" } } } };
      paths["/v1/inbound-exports/{exportId}/bind"] = { post: { operationId: "bindInboundExportProducts", responses: { "202": { description: "Bind queued" } } } };
      paths["/v1/refresh-runs"] = {
        get: { operationId: "listLogisticsRefreshRuns", responses: { "200": { description: "Refresh runs" } } },
        post: { operationId: "createLogisticsRefreshRun", responses: { "202": { description: "Refresh queued" } } },
      };
      paths["/v1/bind-runs"] = {
        get: { operationId: "listShopmellBindRuns", responses: { "200": { description: "Bind runs" } } },
        post: { operationId: "createShopmellBindRun", responses: { "202": { description: "Bind queued" } } },
      };
    },
    handleRequest: async (request, response, opened) => {
      database = opened;
      const url = new URL(request.url ?? "/", "http://logistics-service.local");
      if (url.pathname === "/v1/settings" && request.method === "GET") {
        const settings = await getLogisticsSettings(opened, options.defaultShopmellHeadless ?? true);
        options.onShopmellHeadlessChange?.(settings.shopmellHeadless);
        sendJson(response, 200, settings);
        return true;
      }
      if (url.pathname === "/v1/settings" && request.method === "PUT") {
        const parsed = await readJsonBody(request);
        if (!parsed.ok) {
          sendProblemResponse(response, 400, "invalid_json", "请求正文不是有效的 JSON。");
          return true;
        }
        const shopmellHeadless = (parsed.value as { shopmellHeadless?: unknown } | null)?.shopmellHeadless;
        if (typeof shopmellHeadless !== "boolean") {
          sendProblemResponse(response, 400, "invalid_settings", "shopmellHeadless 必须是布尔值。");
          return true;
        }
        const updated = await setShopmellHeadless(opened, shopmellHeadless, now());
        options.onShopmellHeadlessChange?.(updated.shopmellHeadless);
        sendJson(response, 200, updated);
        return true;
      }
      if (request.method === "GET" && url.pathname === "/v1/connections") {
        sendJson(response, 200, { items: await listConnections(opened) });
        return true;
      }
      const connection = /^\/v1\/connections\/([^/]+)$/.exec(url.pathname);
      if (request.method === "POST" && connection) {
        const system = decodeURIComponent(connection[1]!) as LogisticsSystem;
        if (!logisticsSystems.includes(system)) {
          sendProblemResponse(response, 404, "not_found", "不支持该物流系统。");
          return true;
        }
        if (mode === "cloud") {
          if (system === "miaoshou" && logisticsClient.mode === "openapi") {
            await markConnection(opened, "miaoshou", "connected", now());
            sendJson(response, 200, { system, status: "connected" });
            return true;
          }
          const job = await enqueuePersistedJob(opened, {
            kind: CLOUD_LOGISTICS_CONNECT_JOB_KIND,
            payload: { system },
            requiredCapabilities: [system === "shopmell" ? "shopmell" : "miaoshou"],
            now: now(),
          });
          sendJson(response, 202, {
            queued: true,
            jobId: job.jobId,
            system,
            status: "queued",
            requiredCapabilities: job.requiredCapabilities,
          });
          return true;
        }
        try {
          const status = await controller.connect(system);
          if (status === "needs_login") {
            sendProblemResponse(
              response,
              409,
              "connection_needs_login",
              `未检测到 ${systemLabel(system)} 登录完成，请重新点击“连接”并在弹出浏览器中完成登录。`,
              true,
            );
          } else {
            sendJson(response, 200, { system, status });
          }
        } catch (error) {
          if (error instanceof LogisticsProfileInUseError) {
            sendProblemResponse(response, 409, "profile_in_use", error.message, true);
          } else {
            const detail = error instanceof Error ? `${systemLabel(system)} 连接失败：${error.message}` : `${systemLabel(system)} 连接失败。`;
            console.error(JSON.stringify({
              event: "logistics_connect_error",
              system,
              message: error instanceof Error ? error.message : String(error),
            }));
            sendProblemResponse(response, 500, "connection_failed", detail, true);
          }
        }
        return true;
      }
      if (url.pathname === "/v1/sync-runs" && request.method === "GET") {
        sendJson(response, 200, { items: await listSyncRuns(opened) });
        return true;
      }
      if (url.pathname === "/v1/sync-runs" && request.method === "POST") {
        const created = await controller.trigger("manual");
        sendJson(response, created.reused ? 200 : 202, { ...created, run: await getSyncRun(opened, created.runId) });
        return true;
      }
      const retryMatch = /^\/v1\/sync-runs\/([^/]+)\/retry$/.exec(url.pathname);
      if (request.method === "POST" && retryMatch) {
        const runId = decodeURIComponent(retryMatch[1]!);
        const parsed = await readJsonBody(request);
        if (!parsed.ok) {
          sendProblemResponse(response, 400, "invalid_json", "请求正文不是有效的 JSON。");
          return true;
        }
        const rawNodeKey = (parsed.value as { nodeKey?: unknown } | null)?.nodeKey;
        if (
          rawNodeKey !== undefined
          && (typeof rawNodeKey !== "string" || !logisticsNodeKeys.includes(rawNodeKey as LogisticsNodeKey))
        ) {
          sendProblemResponse(response, 400, "invalid_node_key", "无效的同步流程节点标识。");
          return true;
        }
        const prepared = await controller.retryNode(runId, rawNodeKey as LogisticsNodeKey | undefined);
        if (!prepared.ok) {
          if (prepared.reason === "run_not_found" || prepared.reason === "node_not_found") {
            sendProblemResponse(response, 404, prepared.reason, "找不到指定的同步任务或节点。");
          } else {
            const detailByReason = {
              sync_in_progress: "已有同步任务正在运行，请等待当前任务结束后再重试。",
              no_failed_node: "当前同步任务没有可重试的失败节点。",
              node_not_failed: "仅支持重试处于失败状态的节点。",
              missing_inbound_export: "找不到该同步任务对应的入库单导出记录，请重新执行「立即同步」。",
            };
            sendProblemResponse(response, 409, prepared.reason, detailByReason[prepared.reason], false);
          }
          return true;
        }
        sendJson(response, 202, {
          runId: prepared.runId,
          nodeKey: prepared.nodeKey,
          run: await getSyncRun(opened, prepared.runId),
        });
        return true;
      }
      const run = /^\/v1\/sync-runs\/([^/]+)$/.exec(url.pathname);
      if (request.method === "GET" && run) {
        const item = await getSyncRun(opened, decodeURIComponent(run[1]!));
        if (!item) sendProblemResponse(response, 404, "not_found", "找不到同步任务。");
        else sendJson(response, 200, { run: item });
        return true;
      }
      if (url.pathname === "/v1/inbound-exports" && request.method === "GET") {
        sendJson(response, 200, { items: await listInboundExports(opened, undefined, url.searchParams.get("q") ?? "") });
        return true;
      }
      if (url.pathname === "/v1/inbound-exports" && request.method === "POST") {
        const parsed = await readJsonBody(request);
        if (!parsed.ok) {
          sendProblemResponse(response, 400, "invalid_json", "请求正文不是有效的 JSON。");
          return true;
        }
        const payload = (parsed.value && typeof parsed.value === "object" && !Array.isArray(parsed.value)
          ? parsed.value
          : {}) as { rows?: unknown; autoExecute?: unknown; mode?: unknown };
        if (payload.mode !== undefined && payload.mode !== "create" && payload.mode !== "update") {
          sendProblemResponse(response, 400, "invalid_manual_inbound_mode", "请选择新增入库单或更新物流。", false);
          return true;
        }
        const result = await createManualInboundExport(opened, {
          exportDir,
          rows: payload.rows,
          now: now(),
          updateOnly: payload.mode === "update",
        });
        if (!result.ok) {
          sendJson(response, result.status, {
            type: `urn:commerce-assistant:problem:${result.code}`,
            title: "Logistics request failed",
            status: result.status,
            code: result.code,
            detail: result.detail,
            retryable: false,
            ...(result.duplicateOrderNos ? { duplicateOrderNos: result.duplicateOrderNos } : {}),
          });
          return true;
        }
        if (!result.export) {
          sendJson(response, 200, {
            export: null,
            updatedExports: result.updatedExports,
            createdOrderNos: result.createdOrderNos,
            updatedOrderNos: result.updatedOrderNos,
            unchangedOrderNos: result.unchangedOrderNos,
            autoExecuted: false,
          });
          return true;
        }
        if (payload.autoExecute === true) {
          const directImport = await controller.triggerDirectImport(result.export.exportId);
          if (directImport.ok) {
            sendJson(response, 201, {
              export: directImport.export,
              updatedExports: result.updatedExports,
              createdOrderNos: result.createdOrderNos,
              updatedOrderNos: result.updatedOrderNos,
              unchangedOrderNos: result.unchangedOrderNos,
              autoExecuted: true,
            });
            return true;
          }
          sendJson(response, 201, {
            export: result.export,
            updatedExports: result.updatedExports,
            createdOrderNos: result.createdOrderNos,
            updatedOrderNos: result.updatedOrderNos,
            unchangedOrderNos: result.unchangedOrderNos,
            autoExecuted: false,
            autoExecuteDetail: directImport.reason === "not_supported"
              ? "当前环境未配置 ShopMell Excel 导入能力，入库单 Excel 已生成，可下载后手动导入。"
              : "该入库单正在导入中，请稍候查看结果。",
          });
          return true;
        }
        sendJson(response, 201, {
          export: result.export,
          updatedExports: result.updatedExports,
          createdOrderNos: result.createdOrderNos,
          updatedOrderNos: result.updatedOrderNos,
          unchangedOrderNos: result.unchangedOrderNos,
          autoExecuted: false,
        });
        return true;
      }
      if (url.pathname === "/v1/refresh-runs" && request.method === "GET") {
        const [items, nextRefreshAt] = await Promise.all([
          listRefreshRuns(opened),
          refreshController.nextRefreshAt(opened, now()),
        ]);
        sendJson(response, 200, {
          items,
          nextRefreshAt,
          miaoshouSourceMode: logisticsClient.mode,
        });
        return true;
      }
      if (url.pathname === "/v1/refresh-runs" && request.method === "POST") {
        const created = await controller.triggerRefresh("manual");
        sendJson(response, created.reused ? 200 : 202, {
          ...created,
          run: await getRefreshRun(opened, created.refreshId),
        });
        return true;
      }
      if (url.pathname === "/v1/bind-runs" && request.method === "GET") {
        sendJson(response, 200, { items: await listBindRuns(opened) });
        return true;
      }
      if (url.pathname === "/v1/bind-runs" && request.method === "POST") {
        if (mode !== "cloud" && !automation.bindShopmellOrderProducts) {
          sendProblemResponse(response, 500, "not_supported", "当前环境未配置 ShopMell 订单商品绑定能力。");
          return true;
        }
        const orderNos = await listPendingInboundExportOrderNos(opened);
        if (orderNos.length === 0) {
          sendProblemResponse(response, 409, "no_inbound_orders", "暂无待导入的入库单订单需要绑定商品。", false);
          return true;
        }
        const created = await controller.triggerBind({ trigger: "manual", orderNos });
        sendJson(response, created.reused ? 200 : 202, {
          ...created,
          run: await getBindRun(opened, created.bindId),
        });
        return true;
      }
      const deleteMatch = /^\/v1\/inbound-exports\/([^/]+)$/.exec(url.pathname);
      if (request.method === "DELETE" && deleteMatch) {
        const result = await deleteInboundExport(opened, decodeURIComponent(deleteMatch[1]!), now());
        if (result === "busy") {
          sendProblemResponse(response, 409, "inbound_export_busy", "入库单正在处理，请等待任务结束后再删除。", true);
        } else if (result === "not_found") {
          sendProblemResponse(response, 404, "not_found", "找不到对应的入库单任务记录。");
        } else {
          response.writeHead(204).end();
        }
        return true;
      }
      const downloadMatch = /^\/v1\/inbound-exports\/([^/]+)\/download$/.exec(url.pathname);
      if (request.method === "GET" && downloadMatch) {
        const record = await getInboundExportContent(opened, decodeURIComponent(downloadMatch[1]!));
        if (!record) {
          sendProblemResponse(response, 404, "not_found", "找不到对应的建单 Excel 记录。");
          return true;
        }
        let bytes: Uint8Array | undefined;
        try {
          bytes = await readFile(record.filePath);
        } catch {
          bytes = record.fileContent ?? buildInboundWorkbookBytes(record.rows);
        }
        response.writeHead(200, {
          "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "content-disposition": `attachment; filename="${encodeURIComponent(record.fileName)}"`,
          "content-length": String(bytes.byteLength),
        });
        response.end(bytes);
        return true;
      }
      const bindMatch = /^\/v1\/inbound-exports\/([^/]+)\/bind$/.exec(url.pathname);
      if (request.method === "POST" && bindMatch) {
        const exportId = decodeURIComponent(bindMatch[1]!);
        const record = await getInboundExport(opened, exportId);
        if (!record) {
          sendProblemResponse(response, 404, "not_found", "找不到对应的建单 Excel 记录。");
          return true;
        }
        if (record.importStatus === "imported") {
          sendProblemResponse(response, 409, "already_imported", "该入库单已导入 ShopMell，不再进行商品绑定。", false);
          return true;
        }
        if (mode !== "cloud" && !automation.bindShopmellOrderProducts) {
          sendProblemResponse(response, 500, "not_supported", "当前环境未配置 ShopMell 订单商品绑定能力。");
          return true;
        }
        const created = await controller.triggerBind({
          trigger: "export",
          exportId,
          orderNos: record.rows.map((row) => row.orderNo),
        });
        sendJson(response, created.reused ? 200 : 202, {
          ...created,
          run: await getBindRun(opened, created.bindId),
        });
        return true;
      }
      const importMatch = /^\/v1\/inbound-exports\/([^/]+)\/import$/.exec(url.pathname);
      if (request.method === "POST" && importMatch) {
        const exportId = decodeURIComponent(importMatch[1]!);
        if (mode === "cloud") {
          const triggered = await controller.triggerDirectImport(exportId);
          if (!triggered.ok) {
            if (triggered.reason === "not_found") {
              sendProblemResponse(response, 404, "not_found", "找不到对应的建单 Excel 记录。");
            } else if (triggered.reason === "already_imported") {
              sendProblemResponse(response, 409, "already_imported", "该入库单已导入 ShopMell，无需重复导入。", false);
            } else if (triggered.reason === "import_in_progress") {
              sendProblemResponse(response, 409, "import_in_progress", "该建单任务正在导入 ShopMell，请稍候。", true);
            } else {
              sendProblemResponse(response, 500, "not_supported", "当前环境未配置 ShopMell Excel 导入能力。");
            }
            return true;
          }
          sendJson(response, 202, { export: triggered.export, queued: true });
          return true;
        }
        const record = await getInboundExport(opened, exportId);
        if (!record) {
          sendProblemResponse(response, 404, "not_found", "找不到对应的建单 Excel 记录。");
          return true;
        }
        if (record.importStatus === "imported") {
          sendProblemResponse(response, 409, "already_imported", "该入库单已导入 ShopMell，无需重复导入。", false);
          return true;
        }
        if (record.importStatus === "importing") {
          sendProblemResponse(response, 409, "import_in_progress", "该建单任务正在导入 ShopMell，请稍候。", true);
          return true;
        }
        if (!automation.importShopmellInboundExcel) {
          sendProblemResponse(response, 500, "not_supported", "当前环境未配置 ShopMell Excel 导入能力。");
          return true;
        }
        const claimed = await markInboundExportStatus(opened, exportId, "importing", "正在打开 ShopMell 上传 Excel 建立入库单…", now());
        if (!claimed) {
          sendProblemResponse(response, 409, "import_in_progress", "该建单任务已开始导入，请刷新查看状态。", false);
          return true;
        }
        try {
          const result = await automation.importShopmellInboundExcel(record.filePath);
          await markInboundExportStatus(opened, exportId, "imported", result.detail, now());
          const updated = await getInboundExport(opened, exportId);
          sendJson(response, 200, { export: updated, detail: result.detail });
        } catch (error) {
          if (error instanceof LogisticsLoginRequiredError) {
            await markConnection(opened, error.system, "needs_login", now());
            await markInboundExportStatus(opened, exportId, "import_failed", error.message, now());
            sendProblemResponse(response, 409, "connection_needs_login", error.message, true);
          } else if (error instanceof LogisticsProfileInUseError) {
            await markInboundExportStatus(opened, exportId, "import_failed", error.message, now());
            sendProblemResponse(response, 409, "profile_in_use", error.message, true);
          } else {
            const detail = error instanceof Error ? error.message : "ShopMell 建立入库单失败。";
            await markInboundExportStatus(opened, exportId, "import_failed", detail, now());
            sendProblemResponse(response, 500, "import_failed", detail, true);
          }
        }
        return true;
      }
      return false;
    },
  };
}

function sendProblemResponse(
  response: ServerResponse,
  status: 400 | 404 | 409 | 500,
  code: string,
  detail: string,
  retryable = false,
): void {
  sendProblem(response, {
    type: `urn:commerce-assistant:problem:${code}`,
    title: "Logistics request failed",
    status,
    code,
    detail,
    retryable,
  });
}

async function readJsonBody(request: IncomingMessage): Promise<{ ok: true; value: unknown } | { ok: false }> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  if (chunks.length === 0) return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
  } catch {
    return { ok: false };
  }
}

function selectFullyBoundOrders(items: Array<{ orderNo: string; status: string }>): string[] {
  const byOrder = new Map<string, { ok: boolean; count: number }>();
  for (const item of items) {
    const orderNo = item.orderNo.trim();
    if (!orderNo) continue;
    const entry = byOrder.get(orderNo) ?? { ok: true, count: 0 };
    if (item.status === "bound" || item.status === "already_bound") {
      entry.count += 1;
    } else {
      entry.ok = false;
    }
    byOrder.set(orderNo, entry);
  }
  return [...byOrder.entries()]
    .filter(([, entry]) => entry.ok && entry.count > 0)
    .map(([orderNo]) => orderNo);
}

export async function executeBindRun(
  database: AsyncServiceDatabase,
  bindId: string,
  automation: LogisticsAutomation,
  now: () => Date,
  orderNos?: string[],
): Promise<void> {
  if (!(await startBindRun(database, bindId, now()))) return;
  if (!automation.bindShopmellOrderProducts) {
    await finishBindRun(
      database,
      bindId,
      "failed",
      { totalItemCount: 0, boundCount: 0, alreadyBoundCount: 0, failedCount: 0, skippedCount: 0 },
      now(),
      "当前环境未配置 ShopMell 订单商品绑定能力。",
    );
    return;
  }
  try {
    const baseOptions = orderNos && orderNos.length > 0 ? { orderNos } : {};
    const historicalColorSlugs = await loadHistoricalColorSlugMap(database);
    const bindOptions = Object.keys(baseOptions).length > 0 || historicalColorSlugs.size > 0
      ? {
          ...baseOptions,
          ...(historicalColorSlugs.size > 0 ? { historicalColorSlugs } : {}),
        }
      : undefined;
    const execBindAndFulfill = async () => {
      if (automation.runShopmellOrdersSession && automation.onlineFulfillShopmellOrders) {
        return automation.runShopmellOrdersSession(async (session) => {
          const items = await session.bindOrderProducts(bindOptions);
          const readyOrders = selectFullyBoundOrders(items);
          const fulfillResult = readyOrders.length > 0 && session.onlineFulfillOrders
            ? await session.onlineFulfillOrders({ orderNos: readyOrders })
            : undefined;
          return { items, fulfillResult };
        });
      }
      const items = await automation.bindShopmellOrderProducts!(bindOptions);
      const readyOrders = selectFullyBoundOrders(items);
      const fulfillResult = readyOrders.length > 0 && automation.onlineFulfillShopmellOrders
        ? await automation.onlineFulfillShopmellOrders({ orderNos: readyOrders })
        : undefined;
      return { items, fulfillResult };
    };
    const { items, fulfillResult } = await execBindAndFulfill();
    await markConnection(database, "shopmell", "connected", now());
    const counts = await recordBindResults(database, bindId, items, now());
    const fulfillErrors = fulfillResult?.failedItems ?? [];
    const hasBindErrors = counts.failedCount > 0 || counts.skippedCount > 0;
    const status = hasBindErrors || fulfillErrors.length > 0
      ? "completed_with_errors"
      : "completed";
    const errorParts: string[] = [];
    if (hasBindErrors) errorParts.push("部分商品绑定未完成。");
    if (fulfillErrors.length > 0) {
      errorParts.push(`线上履行失败：${fulfillErrors.map((f) => `${f.orderNo}(${f.detail})`).join("；")}`);
    }
    await finishBindRun(
      database,
      bindId,
      status,
      counts,
      now(),
      errorParts.length > 0 ? errorParts.join(" ") : undefined,
      fulfillResult?.detail,
    );
  } catch (error) {
    if (error instanceof LogisticsLoginRequiredError) {
      await markConnection(database, error.system, "needs_login", now());
      await finishBindRun(
        database,
        bindId,
        "needs_login",
        { totalItemCount: 0, boundCount: 0, alreadyBoundCount: 0, failedCount: 0, skippedCount: 0 },
        now(),
        error.message,
      );
    } else {
      await finishBindRun(
        database,
        bindId,
        "failed",
        { totalItemCount: 0, boundCount: 0, alreadyBoundCount: 0, failedCount: 0, skippedCount: 0 },
        now(),
        error instanceof Error ? error.message : "ShopMell 订单商品绑定失败。",
      );
    }
  }
}

export async function executeDirectImport(
  database: AsyncServiceDatabase,
  exportId: string,
  filePath: string,
  automation: LogisticsAutomation,
  now: () => Date,
): Promise<void> {
  try {
    const result = await automation.importShopmellInboundExcel!(filePath);
    await markConnection(database, "shopmell", "connected", now());
    await markInboundExportStatus(database, exportId, "imported", result.detail, now());
  } catch (error) {
    if (error instanceof LogisticsLoginRequiredError) {
      await markConnection(database, error.system, "needs_login", now());
      await markInboundExportStatus(database, exportId, "import_failed", error.message, now());
    } else if (error instanceof LogisticsProfileInUseError) {
      await markInboundExportStatus(database, exportId, "import_failed", error.message, now());
    } else {
      const detail = error instanceof Error ? error.message : "ShopMell 建立入库单失败。";
      await markInboundExportStatus(database, exportId, "import_failed", detail, now());
    }
  }
}
