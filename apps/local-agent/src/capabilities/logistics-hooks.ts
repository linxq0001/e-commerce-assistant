import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PausedAuthError } from "../errors.js";
import {
  createBrowserContextBoundary,
  createBrowserLogisticsAutomation,
  resolveShopmellVisible,
} from "../logistics/browser-automation.js";
import { createShopmellProductWriter } from "../logistics/shopmell-product-creation.js";
import { buildHistoricalColorSlugMap } from "../logistics/shopmell-product-matcher.js";
import {
  LogisticsLoginRequiredError,
  LogisticsProfileInUseError,
  type LogisticsAutomation,
  type LogisticsNodeKey,
  type LogisticsSystem,
  type ShopmellBindItemResult,
} from "../logistics/types.js";
import type { JobExecutionContext, LogisticsSyncExportPayload } from "../types.js";
import type { LogisticsCapabilityHooks } from "./logistics.js";

const SHOPMELL_PIPELINE_NODES: readonly LogisticsNodeKey[] = [
  "sync_shopmell_orders",
  "bind_shopmell_products",
  "online_fulfill_shopmell",
  "import_shopmell_inbound",
];

export interface RealLogisticsHooksOptions {
  createAutomation?: (input: {
    ctx: JobExecutionContext;
    shopmellHeadless: boolean;
  }) => LogisticsAutomation;
}

function defaultCreateAutomation(input: {
  ctx: JobExecutionContext;
  shopmellHeadless: boolean;
}): LogisticsAutomation {
  const { ctx, shopmellHeadless } = input;
  const dataDir = ctx.config.profileDir;
  const fetchProductCreationData = ctx.workerApi.getLogisticsProductCreation
    ? (spu: string) => ctx.workerApi.getLogisticsProductCreation!(spu)
    : undefined;
  return createBrowserLogisticsAutomation(
    createBrowserContextBoundary(dataDir, {
      beforeOpen: async () => {
        if (ctx.browsers.closeProvider) {
          await ctx.browsers.closeProvider("cloak");
        } else {
          await ctx.browsers.closeAll();
        }
      },
    }),
    {
      isShopmellVisible: () => resolveShopmellVisible(!shopmellHeadless),
      runExclusive: (fn) => ctx.locks.runExclusive("browser:cloak", fn),
      ...(fetchProductCreationData
        ? {
            productWriter: createShopmellProductWriter({
              dataDir,
              fetchProductCreationData,
            }),
          }
        : {}),
    },
  );
}

async function materializeExportFile(
  profileDir: string,
  payload: { fileName: string; fileContentBase64: string },
): Promise<string> {
  const exportDir = join(profileDir, "logistics-exports");
  await mkdir(exportDir, { recursive: true });
  const targetPath = join(exportDir, payload.fileName);
  await writeFile(targetPath, Buffer.from(payload.fileContentBase64, "base64"));
  return targetPath;
}

function asPausedAuthIfApplicable(
  error: unknown,
  fallbackMetadata: Record<string, unknown>,
): PausedAuthError | null {
  if (error instanceof LogisticsLoginRequiredError) {
    return new PausedAuthError({
      reason: error.message,
      code: `${error.system}_login_required`,
      metadata: { ...fallbackMetadata, system: error.system },
    });
  }
  if (error instanceof LogisticsProfileInUseError) {
    return new PausedAuthError({
      reason: error.message,
      code: `${error.system}_profile_in_use`,
      metadata: { ...fallbackMetadata, system: error.system },
    });
  }
  return null;
}

function summarizeBindItems(items: ShopmellBindItemResult[]) {
  let boundCount = 0;
  let alreadyBoundCount = 0;
  let failedCount = 0;
  let skippedCount = 0;
  for (const item of items) {
    if (item.status === "bound") boundCount += 1;
    else if (item.status === "already_bound") alreadyBoundCount += 1;
    else if (item.status === "skipped") skippedCount += 1;
    else failedCount += 1;
  }
  return {
    totalItemCount: items.length,
    boundCount,
    alreadyBoundCount,
    failedCount,
    skippedCount,
  };
}

export function createRealLogisticsHooks(
  options: RealLogisticsHooksOptions = {},
): LogisticsCapabilityHooks {
  const buildAutomation = options.createAutomation ?? defaultCreateAutomation;

  return {
    async onConnectSystem(ctx, payload) {
      const system: LogisticsSystem = payload.system;
      await ctx.reportProgress({ phase: "connecting_logistics_system", system });
      const automation = buildAutomation({ ctx, shopmellHeadless: ctx.config.headless });
      try {
        const checked = await automation.connect(system, false);
        const status =
          checked === "connected" ? "connected" : await automation.connect(system, true);
        if (status === "needs_login") {
          throw new PausedAuthError({
            reason: `未检测到 ${system} 登录完成，请在本地浏览器登录后重试。`,
            code: `${system}_login_required`,
            metadata: { system },
          });
        }
        return {
          system,
          status: "connected",
          verifiedAt: new Date().toISOString(),
        };
      } catch (error) {
        const paused = asPausedAuthIfApplicable(error, { system });
        if (paused) throw paused;
        throw error;
      }
    },

    async onImportInbound(ctx, payload) {
      const inboundExport = await ctx.workerApi.getLogisticsInboundExport(payload.exportId);
      await ctx.reportProgress({
        phase: "importing_inbound_export",
        exportId: payload.exportId,
        fileName: inboundExport.fileName,
        rowCount: inboundExport.rowCount,
      });
      if (!inboundExport.fileContentBase64) {
        throw new Error(`入库单 ${payload.exportId} 缺少 Excel 文件内容。`);
      }
      const localFilePath = await materializeExportFile(ctx.config.profileDir, {
        fileName: inboundExport.fileName,
        fileContentBase64: inboundExport.fileContentBase64,
      });
      const automation = buildAutomation({
        ctx,
        shopmellHeadless: inboundExport.settings?.shopmellHeadless ?? ctx.config.headless,
      });
      if (!automation.importShopmellInboundExcel) {
        throw new Error("当前自动化实现不支持 ShopMell 入库单导入。");
      }
      try {
        const imported = await automation.importShopmellInboundExcel(localFilePath);
        return {
          exportId: payload.exportId,
          importStatus: "imported",
          detail: imported.detail,
          rowCount: inboundExport.rowCount,
        };
      } catch (error) {
        const paused = asPausedAuthIfApplicable(error, { exportId: payload.exportId });
        if (paused) throw paused;
        throw error;
      }
    },

    async onBindRun(ctx, payload) {
      await ctx.reportProgress({
        phase: "binding_shopmell_products",
        bindId: payload.bindId,
        orderCount: payload.orderNos.length,
      });
      const bindContext = ctx.workerApi.getLogisticsBindContext
        ? await ctx.workerApi.getLogisticsBindContext(payload.bindId)
        : { settings: { shopmellHeadless: ctx.config.headless }, historicalColorPairs: [] };
      const historicalColorSlugs = buildHistoricalColorSlugMap(bindContext.historicalColorPairs);
      const automation = buildAutomation({
        ctx,
        shopmellHeadless: bindContext.settings.shopmellHeadless,
      });

      const runBindAndFulfill = async (opts: {
        bind: NonNullable<LogisticsAutomation["bindShopmellOrderProducts"]>;
        fulfill?: NonNullable<LogisticsAutomation["onlineFulfillShopmellOrders"]>;
      }) => {
        const items = await opts.bind({
          ...(payload.orderNos.length > 0 ? { orderNos: payload.orderNos } : {}),
          historicalColorSlugs,
          onProgress: (progress) => {
            void ctx.reportProgress({
              phase: "binding_shopmell_products",
              bindId: payload.bindId,
              processed: progress.processed,
              ...(progress.total !== undefined ? { total: progress.total } : {}),
              ...(progress.summary ? { summary: progress.summary } : {}),
            });
          },
        });
        const counts = summarizeBindItems(items);
        let fulfillSummary: string | undefined;
        const fulfillableOrders = [
          ...new Set(
            items
              .filter((item) => item.status === "bound" || item.status === "already_bound")
              .map((item) => item.orderNo)
              .filter(Boolean),
          ),
        ];
        if (opts.fulfill) {
          if (counts.failedCount > 0 || counts.skippedCount > 0) {
            fulfillSummary = "存在未绑定成功的订单，已跳过线上履行。";
          } else if (fulfillableOrders.length > 0) {
            const fulfilled = await opts.fulfill({ orderNos: fulfillableOrders });
            fulfillSummary = fulfilled.detail;
          }
        }
        return {
          bindId: payload.bindId,
          status: counts.failedCount > 0 ? "completed_with_errors" : "completed",
          items,
          ...(fulfillSummary ? { fulfillSummary } : {}),
          orderCount: payload.orderNos.length,
        };
      };

      try {
        if (automation.runShopmellOrdersSession) {
          return await automation.runShopmellOrdersSession(async (session) =>
            await runBindAndFulfill({
              bind: (o) => session.bindOrderProducts(o),
              ...(session.onlineFulfillOrders
                ? { fulfill: (o) => session.onlineFulfillOrders!(o) }
                : {}),
            }),
          );
        }
        if (automation.bindShopmellOrderProducts) {
          return await runBindAndFulfill({
            bind: (o) => automation.bindShopmellOrderProducts!(o),
            ...(automation.onlineFulfillShopmellOrders
              ? { fulfill: (o) => automation.onlineFulfillShopmellOrders!(o) }
              : {}),
          });
        }
        throw new Error("当前自动化实现不支持 ShopMell 商品绑定。");
      } catch (error) {
        const paused = asPausedAuthIfApplicable(error, { bindId: payload.bindId });
        if (paused) throw paused;
        throw error;
      }
    },

    async onSyncRun(ctx, payload) {
      if (
        !ctx.workerApi.prepareLogisticsSyncRun
        || !ctx.workerApi.updateLogisticsSyncNode
        || !ctx.workerApi.ingestLogisticsSyncMiaoshou
      ) {
        throw new Error("Worker API 缺少物流同步接口。");
      }
      const startFromNodeKey = (payload.startFromNodeKey ?? "collect_miaoshou") as LogisticsNodeKey;
      const prepared = await ctx.workerApi.prepareLogisticsSyncRun(payload.runId, startFromNodeKey);
      const automation = buildAutomation({
        ctx,
        shopmellHeadless: prepared.settings.shopmellHeadless,
      });
      const historicalColorSlugs = buildHistoricalColorSlugMap(prepared.historicalColorPairs);

      const counts = {
        sourceCount: 0,
        linkedCount: 0,
        updatedCount: 0,
        unchangedCount: 0,
        pendingCount: 0,
        errorCount: 0,
      };
      let activeExport: LogisticsSyncExportPayload | undefined = prepared.existingExport;
      let activeNodeKey: LogisticsNodeKey | undefined;

      try {
        if (startFromNodeKey === "collect_miaoshou" && !prepared.existingExport) {
          activeNodeKey = "collect_miaoshou";
          await ctx.workerApi.updateLogisticsSyncNode(payload.runId, {
            nodeKey: "collect_miaoshou",
            status: "running",
            summary:
              prepared.miaoshouSourceMode === "openapi"
                ? "正在通过妙手开放平台 OpenAPI 读取物流清单…"
                : "正在通过本地浏览器采集妙手 ERP 物流清单…",
          });
          const records =
            prepared.miaoshouSourceMode === "browser"
              ? await automation.collectMiaoshou((progress) => {
                  void ctx.reportProgress({
                    phase: "collect_miaoshou",
                    runId: payload.runId,
                    processed: progress.processed,
                    ...(progress.total !== undefined ? { total: progress.total } : {}),
                    ...(progress.summary ? { summary: progress.summary } : {}),
                  });
                })
              : undefined;
          const ingested = await ctx.workerApi.ingestLogisticsSyncMiaoshou(payload.runId, records);
          Object.assign(counts, ingested.counts);
          activeExport = ingested.export;
          await ctx.workerApi.updateLogisticsSyncNode(payload.runId, {
            nodeKey: "collect_miaoshou",
            status: "completed",
            processedCount: counts.sourceCount,
            totalCount: counts.sourceCount,
            summary: activeExport
              ? `已采集 ${counts.sourceCount} 条，新增待导入 ${activeExport.rowCount} 条。`
              : `已采集 ${counts.sourceCount} 条，无需新增入库单。`,
          });
          activeNodeKey = undefined;
        }

        if (!activeExport) {
          await ctx.workerApi.updateLogisticsSyncNode(payload.runId, {
            nodeKey: "sync_shopmell_orders",
            status: "skipped",
            summary: "没有待导入的入库单记录，已跳过 ShopMell 流程。",
            skipRemaining: SHOPMELL_PIPELINE_NODES.slice(1),
            skipSummary: "没有待导入的入库单记录，已跳过。",
          });
          return {
            runId: payload.runId,
            status: counts.errorCount > 0 ? "completed_with_errors" : "completed",
            ...counts,
          };
        }

        const localFilePath = await materializeExportFile(ctx.config.profileDir, activeExport);
        const orderNos = [
          ...new Set(
            activeExport.rows
              .map((row) => (typeof row.orderNo === "string" ? row.orderNo.trim() : ""))
              .filter(Boolean),
          ),
        ];
        const startIdx = Math.max(0, SHOPMELL_PIPELINE_NODES.indexOf(startFromNodeKey));
        const nodesToRun = new Set(SHOPMELL_PIPELINE_NODES.slice(startIdx));
        let fulfillableOrders = orderNos;
        let bindGateBlocked = false;

        const runPipeline = async (ops: {
          syncOrders?: NonNullable<LogisticsAutomation["syncShopmellOrders"]>;
          bind?: NonNullable<LogisticsAutomation["bindShopmellOrderProducts"]>;
          fulfill?: NonNullable<LogisticsAutomation["onlineFulfillShopmellOrders"]>;
          importInbound?: NonNullable<LogisticsAutomation["importShopmellInboundExcel"]>;
        }) => {
          if (nodesToRun.has("sync_shopmell_orders")) {
            activeNodeKey = "sync_shopmell_orders";
            await ctx.workerApi.updateLogisticsSyncNode!(payload.runId, {
              nodeKey: "sync_shopmell_orders",
              status: "running",
              summary: "正在同步 ShopMell 店铺订单…",
            });
            if (ops.syncOrders) {
              const res = await ops.syncOrders();
              await ctx.workerApi.updateLogisticsSyncNode!(payload.runId, {
                nodeKey: "sync_shopmell_orders",
                status: "completed",
                summary: res.detail,
              });
            } else {
              await ctx.workerApi.updateLogisticsSyncNode!(payload.runId, {
                nodeKey: "sync_shopmell_orders",
                status: "skipped",
                summary: "当前环境未配置订单同步能力，已跳过。",
              });
            }
            activeNodeKey = undefined;
          }

          if (nodesToRun.has("bind_shopmell_products")) {
            activeNodeKey = "bind_shopmell_products";
            await ctx.workerApi.updateLogisticsSyncNode!(payload.runId, {
              nodeKey: "bind_shopmell_products",
              status: "running",
              summary: "正在绑定 ShopMell 商品…",
            });
            if (ops.bind) {
              const items = await ops.bind({
                orderNos,
                historicalColorSlugs,
              });
              const bCounts = summarizeBindItems(items);
              const failedOrderNos = new Set(
                items
                  .filter((item) => item.status !== "bound" && item.status !== "already_bound")
                  .map((item) => item.orderNo)
                  .filter(Boolean),
              );
              fulfillableOrders = [
                ...new Set(
                  items
                    .filter((item) => item.status === "bound" || item.status === "already_bound")
                    .map((item) => item.orderNo)
                    .filter((orderNo) => Boolean(orderNo) && !failedOrderNos.has(orderNo)),
                ),
              ];
              const nodeResp = await ctx.workerApi.updateLogisticsSyncNode!(payload.runId, {
                nodeKey: "bind_shopmell_products",
                status: bCounts.failedCount > 0 ? "failed" : "completed",
                processedCount: bCounts.totalItemCount,
                totalCount: bCounts.totalItemCount,
                summary: `已绑定 ${bCounts.boundCount}，原已绑定 ${bCounts.alreadyBoundCount}，失败 ${bCounts.failedCount}。`,
                bindResults: {
                  exportId: activeExport!.exportId,
                  items,
                },
              });
              const effectiveCounts = nodeResp?.bindCounts ?? bCounts;
              if (effectiveCounts.failedCount > 0) counts.errorCount += effectiveCounts.failedCount;
              if (effectiveCounts.failedCount > 0 || effectiveCounts.skippedCount > 0) {
                bindGateBlocked = true;
                fulfillableOrders = [];
              }
            } else {
              await ctx.workerApi.updateLogisticsSyncNode!(payload.runId, {
                nodeKey: "bind_shopmell_products",
                status: "skipped",
                summary: "当前环境未配置商品绑定能力，已跳过。",
              });
            }
            activeNodeKey = undefined;
          }

          if (nodesToRun.has("online_fulfill_shopmell")) {
            activeNodeKey = "online_fulfill_shopmell";
            if (bindGateBlocked) {
              await ctx.workerApi.updateLogisticsSyncNode!(payload.runId, {
                nodeKey: "online_fulfill_shopmell",
                status: "skipped",
                summary: "存在未绑定成功的订单，已跳过线上履行。",
              });
            } else {
              await ctx.workerApi.updateLogisticsSyncNode!(payload.runId, {
                nodeKey: "online_fulfill_shopmell",
                status: "running",
                summary: "正在执行 ShopMell 线上履行…",
              });
              if (ops.fulfill && fulfillableOrders.length > 0) {
                const res = await ops.fulfill({ orderNos: fulfillableOrders });
                if (res.failedItems.length > 0) counts.errorCount += res.failedItems.length;
                await ctx.workerApi.updateLogisticsSyncNode!(payload.runId, {
                  nodeKey: "online_fulfill_shopmell",
                  status: res.failedItems.length > 0 ? "failed" : "completed",
                  summary: res.detail,
                  data: {
                    verifiedByShopmell: res.failedItems.length === 0,
                    fulfilledOrderNos: res.fulfilledOrderNos,
                    alreadyFulfilledOrderNos: res.alreadyFulfilledOrderNos,
                    failedItems: res.failedItems,
                  },
                });
              } else {
                await ctx.workerApi.updateLogisticsSyncNode!(payload.runId, {
                  nodeKey: "online_fulfill_shopmell",
                  status: "skipped",
                  summary: "无待履行订单，已跳过。",
                });
              }
            }
            activeNodeKey = undefined;
          }

          if (nodesToRun.has("import_shopmell_inbound")) {
            activeNodeKey = "import_shopmell_inbound";
            if (bindGateBlocked) {
              await ctx.workerApi.updateLogisticsSyncNode!(payload.runId, {
                nodeKey: "import_shopmell_inbound",
                status: "skipped",
                summary: "存在未绑定成功的订单，已跳过导入入库单。",
              });
            } else {
              await ctx.workerApi.updateLogisticsSyncNode!(payload.runId, {
                nodeKey: "import_shopmell_inbound",
                status: "running",
                summary: "正在导入 ShopMell 建立入库单…",
                exportImportStatus: {
                  exportId: activeExport!.exportId,
                  status: "importing",
                  detail: "正在导入 ShopMell…",
                },
              });
              if (ops.importInbound) {
                const res = await ops.importInbound(localFilePath);
                await ctx.workerApi.updateLogisticsSyncNode!(payload.runId, {
                  nodeKey: "import_shopmell_inbound",
                  status: "completed",
                  summary: res.detail,
                  exportImportStatus: {
                    exportId: activeExport!.exportId,
                    status: "imported",
                    detail: res.detail,
                  },
                });
              } else {
                await ctx.workerApi.updateLogisticsSyncNode!(payload.runId, {
                  nodeKey: "import_shopmell_inbound",
                  status: "skipped",
                  summary: "当前环境未配置入库单导入能力，已跳过。",
                });
              }
            }
            activeNodeKey = undefined;
          }
        };

        if (automation.runShopmellOrdersSession) {
          await automation.runShopmellOrdersSession((session) =>
            runPipeline({
              syncOrders: (o) => session.syncOrders(o),
              bind: (o) => session.bindOrderProducts(o),
              ...(session.onlineFulfillOrders
                ? { fulfill: (o) => session.onlineFulfillOrders!(o) }
                : {}),
              importInbound: (filePath, o) => session.importInboundExcel(filePath, o),
            }),
          );
        } else {
          await runPipeline({
            ...(automation.syncShopmellOrders
              ? { syncOrders: (o) => automation.syncShopmellOrders!(o) }
              : {}),
            ...(automation.bindShopmellOrderProducts
              ? { bind: (o) => automation.bindShopmellOrderProducts!(o) }
              : {}),
            ...(automation.onlineFulfillShopmellOrders
              ? { fulfill: (o) => automation.onlineFulfillShopmellOrders!(o) }
              : {}),
            ...(automation.importShopmellInboundExcel
              ? { importInbound: (filePath, o) => automation.importShopmellInboundExcel!(filePath, o) }
              : {}),
          });
        }

        return {
          runId: payload.runId,
          status: counts.errorCount > 0 ? "completed_with_errors" : "completed",
          ...counts,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (activeNodeKey) {
          await ctx.workerApi.updateLogisticsSyncNode(payload.runId, {
            nodeKey: activeNodeKey,
            status: "failed",
            summary: message,
            errorDetail: message,
          }).catch(() => undefined);
        }
        const paused = asPausedAuthIfApplicable(error, { runId: payload.runId });
        if (paused) throw paused;
        throw error;
      }
    },

    async onRefreshRun(ctx, payload) {
      if (
        !ctx.workerApi.prepareLogisticsRefreshRun
        || !ctx.workerApi.applyLogisticsRefreshWaybills
      ) {
        throw new Error("Worker API 缺少物流刷新接口。");
      }
      let prepared = await ctx.workerApi.prepareLogisticsRefreshRun(payload.refreshId);
      const automation = buildAutomation({
        ctx,
        shopmellHeadless: prepared.settings.shopmellHeadless,
      });

      try {
        if (prepared.needsBrowserMiaoshou) {
          const freshRecords = await automation.collectMiaoshou();
          prepared = await ctx.workerApi.prepareLogisticsRefreshRun(payload.refreshId, freshRecords);
        }

        const counts = { ...prepared.counts };
        if (prepared.shopmellUpdates.length > 0 && automation.syncShopmellWaybills) {
          try {
            const results = await automation.syncShopmellWaybills(prepared.shopmellUpdates);
            const applied = await ctx.workerApi.applyLogisticsRefreshWaybills(payload.refreshId, {
              results,
            });
            counts.shopmellUpdatedCount += applied.shopmellUpdatedCount;
            counts.errorCount += applied.errorCount;
          } catch (error) {
            const paused = asPausedAuthIfApplicable(error, { refreshId: payload.refreshId });
            if (paused) {
              await ctx.workerApi.applyLogisticsRefreshWaybills(payload.refreshId, {
                failure: {
                  orderNos: prepared.shopmellUpdates.map((item) => item.orderNo),
                  status: "needs_login",
                  detail: paused.reason,
                },
              });
              throw paused;
            }
            const detail = error instanceof Error ? error.message : String(error);
            await ctx.workerApi.applyLogisticsRefreshWaybills(payload.refreshId, {
              failure: {
                orderNos: prepared.shopmellUpdates.map((item) => item.orderNo),
                status: "failed",
                detail,
              },
            });
            counts.errorCount += prepared.shopmellUpdates.length;
          }
        }

        return {
          refreshId: payload.refreshId,
          status: counts.errorCount > 0 ? "completed_with_errors" : "completed",
          ...counts,
        };
      } catch (error) {
        const paused = asPausedAuthIfApplicable(error, { refreshId: payload.refreshId });
        if (paused) throw paused;
        throw error;
      }
    },
  };
}
