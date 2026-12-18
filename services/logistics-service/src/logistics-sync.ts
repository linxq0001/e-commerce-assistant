import { join } from "node:path";
import type { AsyncDatabaseQueryable } from "@commerce/service-runtime";
import { writeInboundWorkbookFile } from "./inbound-excel.js";
import {
  clearSyncRunItems,
  createInboundExport,
  createRunningExportBindRun,
  finishBindRun,
  finishSyncRun,
  getInboundExport,
  getInboundExportByRun,
  getSyncRun,
  listExportedOrderNos,
  loadHistoricalColorSlugMap,
  markConnection,
  markInboundExportStatus,
  recordBindResults,
  recordSyncItem,
  startSyncRun,
  updateSyncNode,
} from "./logistics-store.js";
import type {
  LogisticsAutomation,
  LogisticsInboundExport,
  LogisticsInboundExportRow,
  LogisticsNodeKey,
  ProcurementLogistics,
  ProcurementLogisticsClient,
  ShopmellBindMetrics,
  ShopmellOrdersSession,
} from "./logistics-types.js";

const excludedOrder = "GSU19543U000BW8";
const maxNodeRows = 200;

export async function runLogisticsSync(
  database: AsyncDatabaseQueryable,
  runId: string,
  automation: LogisticsAutomation,
  now: () => Date,
  options?: {
    exportDir?: string;
    logisticsClient?: ProcurementLogisticsClient;
    startFromNodeKey?: LogisticsNodeKey;
  },
): Promise<void> {
  if (!(await startSyncRun(database, runId, now()))) return;
  const startFromNodeKey = options?.startFromNodeKey ?? "collect_miaoshou";
  const counts = {
    sourceCount: 0,
    linkedCount: 0,
    updatedCount: 0,
    unchangedCount: 0,
    pendingCount: 0,
    errorCount: 0,
  };
  const useOpenApi = options?.logisticsClient?.mode === "openapi";
  const shopmellNodeKeys: LogisticsNodeKey[] = [
    "sync_shopmell_orders",
    "bind_shopmell_products",
    "online_fulfill_shopmell",
    "import_shopmell_inbound",
  ];
  const hasShopmellAutomation = Boolean(
    automation.runShopmellOrdersSession
    || automation.syncShopmellOrders
    || automation.bindShopmellOrderProducts
    || automation.onlineFulfillShopmellOrders
    || automation.importShopmellInboundExcel,
  );

  if (startFromNodeKey !== "collect_miaoshou") {
    const existingRun = await getSyncRun(database, runId);
    const missingPurchaseCount = ((existingRun?.items ?? []) as Array<{ status?: string }>).filter(
      (item) => item.status === "missing_purchase_no",
    ).length;
    counts.sourceCount = Number(existingRun?.sourceCount ?? 0);
    counts.linkedCount = Number(existingRun?.linkedCount ?? 0);
    counts.updatedCount = Number(existingRun?.updatedCount ?? 0);
    counts.unchangedCount = Number(existingRun?.unchangedCount ?? 0);
    counts.pendingCount = Number(existingRun?.pendingCount ?? 0);
    counts.errorCount = missingPurchaseCount;

    const existingExport = await getInboundExportByRun(database, runId);
    const createdExport = existingExport ? await getInboundExport(database, existingExport.exportId) : undefined;
    if (!createdExport) {
      const message = "找不到该同步任务对应的入库单导出记录，请重新执行「立即同步」。";
      const startIndex = shopmellNodeKeys.indexOf(startFromNodeKey);
      await updateSyncNode(database, {
        runId,
        nodeKey: startFromNodeKey,
        status: "failed",
        summary: message,
        errorDetail: message,
      }, now());
      await skipRemainingNodes(
        database,
        runId,
        shopmellNodeKeys.slice(startIndex + 1),
        "前置节点执行失败，已跳过。",
        now,
      );
      await finishSyncRun(database, runId, "failed", counts, now(), message);
      return;
    }

    if (!hasShopmellAutomation) {
      const startIndex = shopmellNodeKeys.indexOf(startFromNodeKey);
      await skipRemainingNodes(
        database,
        runId,
        shopmellNodeKeys.slice(startIndex),
        "当前环境未配置 ShopMell 自动化能力，已跳过。",
        now,
      );
      await finishSyncRun(
        database,
        runId,
        counts.errorCount > 0 ? "completed_with_errors" : "completed",
        counts,
        now(),
      );
      return;
    }

    const pipelineResult = await executeShopmellPipeline(
      database,
      runId,
      createdExport,
      createdExport.rows,
      automation,
      counts,
      now,
      startFromNodeKey,
    );
    await finishShopmellPipelineRun(database, runId, counts, pipelineResult, now);
    return;
  }

  try {
    if (options?.startFromNodeKey === "collect_miaoshou") {
      await clearSyncRunItems(database, runId);
    }
    await updateSyncNode(database, {
      runId,
      nodeKey: "collect_miaoshou",
      status: "running",
      summary: useOpenApi
        ? "正在通过妙手开放平台 OpenAPI 读取「已出货 → 待申请运单号」物流清单…"
        : "正在打开妙手 ERP 读取「已出货 → 待申请运单号」物流清单…",
    }, now());
    const progressHandler = async (progress: { processed: number; total?: number; summary?: string }) => {
      await updateSyncNode(database, {
        runId,
        nodeKey: "collect_miaoshou",
        status: "running",
        processedCount: progress.processed,
        ...(progress.total !== undefined ? { totalCount: progress.total } : {}),
        ...(progress.summary ? { summary: progress.summary } : {}),
      }, now());
    };
    const rawSource = options?.logisticsClient
      ? await options.logisticsClient.collectPendingInbound(progressHandler)
      : await automation.collectMiaoshou(progressHandler);
    if (!useOpenApi) {
      await markConnection(database, "miaoshou", "connected", now());
    }

    let partitioned: ReturnType<typeof partitionSourceRows>;
    try {
      partitioned = partitionSourceRows(rawSource);
    } catch (error) {
      await updateSyncNode(database, {
        runId,
        nodeKey: "collect_miaoshou",
        status: "failed",
        processedCount: rawSource.length,
        totalCount: rawSource.length,
        summary: `共采集 ${rawSource.length} 条记录，数据校验未通过。`,
        errorDetail: errorMessage(error),
        data: {
          rawCount: rawSource.length,
          validCount: 0,
          excludedCount: rawSource.filter((row) => row.orderNo === excludedOrder).length,
          readyLogisticsCount: rawSource.filter((row) => row.carrier && row.carrier !== "xxx").length,
          awaitingLogisticsCount: rawSource.filter((row) => row.carrier === "xxx").length,
          rows: rawSource.slice(0, maxNodeRows),
        },
      }, now());
      throw error;
    }

    const { validRows: source, missingPurchaseRows, excludedCount } = partitioned;
    counts.sourceCount = source.length + missingPurchaseRows.length;

    for (const missingRow of missingPurchaseRows) {
      await recordSyncItem(database, {
        runId,
        orderNo: missingRow.orderNo,
        purchaseOrderNo: "",
        carrier: missingRow.carrier,
        tracking: missingRow.tracking,
        quantity: missingRow.quantity,
        status: "missing_purchase_no",
        detail: "妙手订单暂无采购单号（可能尚未完成采购）。",
      }, now());
      counts.errorCount += 1;
    }

    const existingOrderNos = await listExportedOrderNos(
      database,
      source.map((row) => row.orderNo),
    );
    const newExportRows: LogisticsInboundExportRow[] = [];
    let skippedExistingCount = 0;

    for (const row of source) {
      const purchaseOrderNo = row.purchaseNos[0]!;
      if (existingOrderNos.has(row.orderNo)) {
        skippedExistingCount += 1;
        counts.unchangedCount += 1;
        await recordSyncItem(database, {
          runId,
          orderNo: row.orderNo,
          purchaseOrderNo,
          carrier: row.carrier,
          tracking: row.tracking,
          quantity: row.quantity,
          status: "unchanged",
          detail: "已生成过入库单任务记录，本次跳过。",
        }, now());
        continue;
      }

      newExportRows.push({
        orderNo: row.orderNo,
        carrier: row.carrier,
        tracking: row.tracking,
        quantity: row.quantity,
        purchaseOrderNo,
      });
      await recordSyncItem(database, {
        runId,
        orderNo: row.orderNo,
        purchaseOrderNo,
        carrier: row.carrier,
        tracking: row.tracking,
        quantity: row.quantity,
        status: "exported",
        detail: "已加入本次 ShopMell 建入库单任务记录。",
      }, now());
    }

    let createdExport: (LogisticsInboundExport & { filePath: string }) | undefined;
    if (newExportRows.length > 0 && options?.exportDir) {
      const inboundExportFileName = `shopmell-inbound-${runId.slice(0, 8)}.xlsx`;
      const filePath = join(options.exportDir, inboundExportFileName);
      await writeInboundWorkbookFile(filePath, newExportRows);
      const created = await createInboundExport(database, {
        runId,
        fileName: inboundExportFileName,
        filePath,
        rows: newExportRows,
      }, now());
      createdExport = { ...created, filePath };
      counts.updatedCount = newExportRows.length;
    }

    const readyLogisticsCount = source.filter((row) => row.carrier !== "xxx").length;
    const awaitingLogisticsCount = source.length - readyLogisticsCount;
    const summary = newExportRows.length > 0
      ? `读取 ${rawSource.length} 单：新生成入库单 ${newExportRows.length} 单${skippedExistingCount > 0 ? `，已跳过历史建单 ${skippedExistingCount} 单` : ""}${missingPurchaseRows.length > 0 ? `，无采购单号 ${missingPurchaseRows.length} 单` : ""}${excludedCount > 0 ? `，排除 ${excludedCount} 单` : ""}`
      : `读取 ${rawSource.length} 单：暂无新增待建单订单${skippedExistingCount > 0 ? `（已跳过 ${skippedExistingCount} 单已生成过入库单的订单）` : ""}${missingPurchaseRows.length > 0 ? `，无采购单号 ${missingPurchaseRows.length} 单` : ""}`;

    await updateSyncNode(database, {
      runId,
      nodeKey: "collect_miaoshou",
      status: "completed",
      processedCount: rawSource.length,
      totalCount: rawSource.length,
      summary,
      data: {
        rawCount: rawSource.length,
        validCount: source.length,
        newExportCount: newExportRows.length,
        skippedExistingCount,
        missingPurchaseCount: missingPurchaseRows.length,
        excludedCount,
        readyLogisticsCount,
        awaitingLogisticsCount,
        ...(createdExport ? { inboundExportId: createdExport.exportId, inboundExportFileName: createdExport.fileName } : {}),
        rows: [...source, ...missingPurchaseRows].slice(0, maxNodeRows),
      },
    }, now());

    if (!createdExport) {
      const skipReason = newExportRows.length === 0
        ? "本次无新增待建入库单订单，已跳过。"
        : "当前未配置入库单导出目录，已跳过。";
      await skipRemainingNodes(database, runId, shopmellNodeKeys, skipReason, now);
      await finishSyncRun(
        database,
        runId,
        counts.errorCount > 0 ? "completed_with_errors" : "completed",
        counts,
        now(),
      );
      return;
    }

    if (!hasShopmellAutomation) {
      await skipRemainingNodes(database, runId, shopmellNodeKeys, "当前环境未配置 ShopMell 自动化能力，已跳过。", now);
      await finishSyncRun(
        database,
        runId,
        counts.errorCount > 0 ? "completed_with_errors" : "completed",
        counts,
        now(),
      );
      return;
    }

    const pipelineResult = await executeShopmellPipeline(
      database,
      runId,
      createdExport,
      newExportRows,
      automation,
      counts,
      now,
      "sync_shopmell_orders",
    );
    await finishShopmellPipelineRun(database, runId, counts, pipelineResult, now);
  } catch (error) {
    const system = loginSystem(error);
    if (system) await markConnection(database, system, "needs_login", now());
    const message = errorMessage(error);
    await updateSyncNode(database, {
      runId,
      nodeKey: "collect_miaoshou",
      status: "failed",
      errorDetail: message,
      summary: message,
    }, now()).catch(() => undefined);
    await skipRemainingNodes(
      database,
      runId,
      ["sync_shopmell_orders", "bind_shopmell_products", "online_fulfill_shopmell", "import_shopmell_inbound"],
      "前置节点采集失败，已跳过。",
      now,
    ).catch(() => undefined);
    await finishSyncRun(
      database,
      runId,
      system ? "needs_login" : "failed",
      counts,
      now(),
      message,
    );
  }
}

async function finishShopmellPipelineRun(
  database: Parameters<typeof finishSyncRun>[0],
  runId: string,
  counts: {
    sourceCount: number;
    linkedCount: number;
    updatedCount: number;
    unchangedCount: number;
    pendingCount: number;
    errorCount: number;
  },
  pipelineResult: {
    blocked?: boolean;
    failed?: boolean;
    needsLoginSystem?: "miaoshou" | "shopmell";
    errorMessage?: string;
  },
  now: () => Date,
): Promise<void> {
  if (pipelineResult.needsLoginSystem) {
    await finishSyncRun(database, runId, "needs_login", counts, now(), pipelineResult.errorMessage);
    return;
  }
  if (pipelineResult.failed) {
    await finishSyncRun(database, runId, "failed", counts, now(), pipelineResult.errorMessage);
    return;
  }
  await finishSyncRun(
    database,
    runId,
    counts.errorCount > 0 || pipelineResult.blocked ? "completed_with_errors" : "completed",
    counts,
    now(),
    pipelineResult.blocked ? pipelineResult.errorMessage : undefined,
  );
}

async function skipRemainingNodes(
  database: Parameters<typeof updateSyncNode>[0],
  runId: string,
  nodeKeys: LogisticsNodeKey[],
  reason: string,
  now: () => Date,
): Promise<void> {
  for (const nodeKey of nodeKeys) {
    await updateSyncNode(database, {
      runId,
      nodeKey,
      status: "skipped",
      summary: reason,
    }, now());
  }
}

async function executeShopmellPipeline(
  database: Parameters<typeof updateSyncNode>[0],
  runId: string,
  createdExport: LogisticsInboundExport & { filePath: string },
  newExportRows: LogisticsInboundExportRow[],
  automation: LogisticsAutomation,
  counts: {
    sourceCount: number;
    linkedCount: number;
    updatedCount: number;
    unchangedCount: number;
    pendingCount: number;
    errorCount: number;
  },
  now: () => Date,
  startFromNodeKey: LogisticsNodeKey = "sync_shopmell_orders",
): Promise<{
  blocked?: boolean;
  failed?: boolean;
  needsLoginSystem?: "miaoshou" | "shopmell";
  errorMessage?: string;
}> {
  const orderedShopmellNodes: LogisticsNodeKey[] = [
    "sync_shopmell_orders",
    "bind_shopmell_products",
    "online_fulfill_shopmell",
    "import_shopmell_inbound",
  ];
  const startIndex = Math.max(0, orderedShopmellNodes.indexOf(startFromNodeKey));
  let importClaimed = false;
  const pipelineState: { nodeKey: LogisticsNodeKey; bindId: string | undefined } = {
    nodeKey: orderedShopmellNodes[startIndex] ?? "sync_shopmell_orders",
    bindId: undefined,
  };

  const runWithSession = async (session: Partial<ShopmellOrdersSession>): Promise<{
    blocked?: boolean;
    errorMessage?: string;
  }> => {
    const orderNos = newExportRows.map((row) => row.orderNo);

    // Node 2: 同步 ShopMell 店铺订单
    if (startIndex <= 0) {
      pipelineState.nodeKey = "sync_shopmell_orders";
      if (session.syncOrders) {
        await updateSyncNode(database, {
          runId,
          nodeKey: "sync_shopmell_orders",
          status: "running",
          processedCount: 0,
          totalCount: 1,
          summary: "正在打开 ShopMell 同步 SHEIN 全部店铺订单…",
        }, now());
        const syncResult = await session.syncOrders();
        await markConnection(database, "shopmell", "connected", now());
        await updateSyncNode(database, {
          runId,
          nodeKey: "sync_shopmell_orders",
          status: "completed",
          processedCount: syncResult.selectedStoreCount ?? 1,
          totalCount: syncResult.selectedStoreCount ?? 1,
          summary: syncResult.detail,
          data: { ...syncResult },
        }, now());
      } else {
        await updateSyncNode(database, {
          runId,
          nodeKey: "sync_shopmell_orders",
          status: "skipped",
          summary: "当前环境未配置 ShopMell 同步店铺订单能力，已跳过。",
        }, now());
      }
    }

    // Node 3: 绑定 ShopMell 商品
    if (startIndex <= 1) {
      pipelineState.nodeKey = "bind_shopmell_products";
      if (session.bindOrderProducts) {
        const bindId = await createRunningExportBindRun(database, createdExport.exportId, now());
        pipelineState.bindId = bindId;
        await updateSyncNode(database, {
          runId,
          nodeKey: "bind_shopmell_products",
          status: "running",
          processedCount: 0,
          totalCount: orderNos.length,
          summary: `正在绑定本次入库单中 ${orderNos.length} 个订单的 ShopMell 商品…`,
        }, now());

        let bindMetrics: ShopmellBindMetrics | undefined;
        const historicalColorSlugs = await loadHistoricalColorSlugMap(database);
        const bindItems = await session.bindOrderProducts({
          orderNos,
          ...(historicalColorSlugs.size > 0 ? { historicalColorSlugs } : {}),
          onMetrics: (metrics) => { bindMetrics = metrics; },
          onProgress: async (progress) => {
            await updateSyncNode(database, {
              runId,
              nodeKey: "bind_shopmell_products",
              status: "running",
              processedCount: progress.processed,
              ...(progress.total !== undefined ? { totalCount: progress.total } : {}),
              ...(progress.summary ? { summary: progress.summary } : {}),
            }, now());
          },
        });
        await markConnection(database, "shopmell", "connected", now());
        const bindCounts = await recordBindResults(database, bindId, bindItems, now());
        const bindIncomplete = bindCounts.failedCount > 0 || bindCounts.skippedCount > 0;
        const incompleteSummary = `新绑 ${bindCounts.boundCount} 项，已绑定 ${bindCounts.alreadyBoundCount} 项，失败 ${bindCounts.failedCount} 项，歧义跳过 ${bindCounts.skippedCount} 项。`;
        await finishBindRun(
          database,
          bindId,
          bindIncomplete ? "completed_with_errors" : "completed",
          bindCounts,
          now(),
          bindIncomplete ? "部分订单商品未完成绑定，已暂停自动建入库单。" : undefined,
        );
        pipelineState.bindId = undefined;

        if (bindIncomplete) {
          const blockDetail = `部分商品绑定未完成（${incompleteSummary}），已暂停导入建立入库单，请查看绑定明细处理后在下方卡片手动导入。`;
          await updateSyncNode(database, {
            runId,
            nodeKey: "bind_shopmell_products",
            status: "failed",
            processedCount: orderNos.length,
            totalCount: orderNos.length,
            summary: incompleteSummary,
            errorDetail: blockDetail,
            data: { ...bindCounts, exportId: createdExport.exportId, ...(bindMetrics ? { metrics: bindMetrics } : {}) },
          }, now());
          await skipRemainingNodes(
            database,
            runId,
            ["online_fulfill_shopmell", "import_shopmell_inbound"],
            "由于存在未绑定或歧义商品，已暂停线上履行与自动建入库单。",
            now,
          );
          counts.errorCount += bindCounts.failedCount + bindCounts.skippedCount;
          return { blocked: true, errorMessage: blockDetail };
        }

        await updateSyncNode(database, {
          runId,
          nodeKey: "bind_shopmell_products",
          status: "completed",
          processedCount: orderNos.length,
          totalCount: orderNos.length,
          summary: `全部 ${bindCounts.totalItemCount} 项已完成绑定（新绑 ${bindCounts.boundCount} 项，已绑定 ${bindCounts.alreadyBoundCount} 项）。`,
          data: { ...bindCounts, exportId: createdExport.exportId, ...(bindMetrics ? { metrics: bindMetrics } : {}) },
        }, now());
      } else {
        await updateSyncNode(database, {
          runId,
          nodeKey: "bind_shopmell_products",
          status: "skipped",
          summary: "当前环境未配置 ShopMell 商品绑定能力，已跳过。",
        }, now());
      }
    }

    // Node 4: 线上履行订单
    if (startIndex <= 2) {
      pipelineState.nodeKey = "online_fulfill_shopmell";
      if (session.onlineFulfillOrders) {
        await updateSyncNode(database, {
          runId,
          nodeKey: "online_fulfill_shopmell",
          status: "running",
          processedCount: 0,
          totalCount: orderNos.length,
          summary: `正在对 ${orderNos.length} 个已绑定订单执行 ShopMell 线上履行…`,
        }, now());
        const fulfillResult = await session.onlineFulfillOrders({ orderNos });
        await markConnection(database, "shopmell", "connected", now());
        if (fulfillResult.failedItems.length > 0) {
          const failDetail = fulfillResult.failedItems.map((item) => `${item.orderNo}: ${item.detail}`).join("；");
          await updateSyncNode(database, {
            runId,
            nodeKey: "online_fulfill_shopmell",
            status: "failed",
            processedCount: fulfillResult.fulfilledOrderNos.length + fulfillResult.alreadyFulfilledOrderNos.length,
            totalCount: orderNos.length,
            summary: fulfillResult.detail,
            errorDetail: failDetail,
            data: { ...fulfillResult },
          }, now());
          await updateSyncNode(database, {
            runId,
            nodeKey: "import_shopmell_inbound",
            status: "skipped",
            summary: "由于线上履行存在失败订单，已暂停自动导入建立入库单。",
          }, now());
          counts.errorCount += fulfillResult.failedItems.length;
          return { blocked: true, errorMessage: failDetail };
        }
        await updateSyncNode(database, {
          runId,
          nodeKey: "online_fulfill_shopmell",
          status: "completed",
          processedCount: fulfillResult.fulfilledOrderNos.length + fulfillResult.alreadyFulfilledOrderNos.length,
          totalCount: orderNos.length,
          summary: fulfillResult.detail,
          data: { ...fulfillResult, verifiedByShopmell: true },
        }, now());
      } else {
        await updateSyncNode(database, {
          runId,
          nodeKey: "online_fulfill_shopmell",
          status: "skipped",
          summary: "当前环境未配置 ShopMell 线上履行能力，已跳过。",
        }, now());
      }
    }

    // Node 5: 导入 ShopMell 建立入库单
    if (startIndex <= 3) {
      pipelineState.nodeKey = "import_shopmell_inbound";
      if (session.importInboundExcel) {
        await updateSyncNode(database, {
          runId,
          nodeKey: "import_shopmell_inbound",
          status: "running",
          processedCount: 0,
          totalCount: createdExport.rowCount,
          summary: `正在上传 ${createdExport.fileName} 并提交 ShopMell 建立入库单…`,
        }, now());
        importClaimed = await markInboundExportStatus(
          database,
          createdExport.exportId,
          "importing",
          "正在打开 ShopMell 上传 Excel 建立入库单…",
          now(),
        );
        if (!importClaimed) throw new Error("该入库单正在导入或已导入，请刷新查看状态。");
        const importResult = await session.importInboundExcel(createdExport.filePath);
        await markConnection(database, "shopmell", "connected", now());
        await markInboundExportStatus(
          database,
          createdExport.exportId,
          "imported",
          importResult.detail,
          now(),
        );
        importClaimed = false;
        await updateSyncNode(database, {
          runId,
          nodeKey: "import_shopmell_inbound",
          status: "completed",
          processedCount: createdExport.rowCount,
          totalCount: createdExport.rowCount,
          summary: importResult.detail,
          data: {
            exportId: createdExport.exportId,
            fileName: createdExport.fileName,
            detail: importResult.detail,
          },
        }, now());
      } else {
        await updateSyncNode(database, {
          runId,
          nodeKey: "import_shopmell_inbound",
          status: "skipped",
          summary: "当前环境未配置 ShopMell 导入建入库单能力，已跳过。",
        }, now());
      }
    }
    return {};
  };

  try {
    if (automation.runShopmellOrdersSession) {
      return await automation.runShopmellOrdersSession((session) => runWithSession(session));
    }
    return await runWithSession({
      ...(automation.syncShopmellOrders ? { syncOrders: automation.syncShopmellOrders.bind(automation) } : {}),
      ...(automation.bindShopmellOrderProducts
        ? { bindOrderProducts: automation.bindShopmellOrderProducts.bind(automation) }
        : {}),
      ...(automation.onlineFulfillShopmellOrders
        ? { onlineFulfillOrders: automation.onlineFulfillShopmellOrders.bind(automation) }
        : {}),
      ...(automation.importShopmellInboundExcel
        ? { importInboundExcel: automation.importShopmellInboundExcel.bind(automation) }
        : {}),
    });
  } catch (error) {
    const system = loginSystem(error);
    if (system) await markConnection(database, system, "needs_login", now());
    const message = errorMessage(error);
    if (pipelineState.bindId) {
      await finishBindRun(
        database,
        pipelineState.bindId,
        system ? "needs_login" : "failed",
        { totalItemCount: 0, boundCount: 0, alreadyBoundCount: 0, failedCount: 0, skippedCount: 0 },
        now(),
        message,
      ).catch(() => undefined);
    }
    if (importClaimed) {
      await markInboundExportStatus(
        database,
        createdExport.exportId,
        "import_failed",
        message,
        now(),
      ).catch(() => undefined);
    }
    await updateSyncNode(database, {
      runId,
      nodeKey: pipelineState.nodeKey,
      status: "failed",
      summary: message,
      errorDetail: message,
    }, now()).catch(() => undefined);
    const orderedShopmellNodes: LogisticsNodeKey[] = [
      "sync_shopmell_orders",
      "bind_shopmell_products",
      "online_fulfill_shopmell",
      "import_shopmell_inbound",
    ];
    const remaining = orderedShopmellNodes.slice(orderedShopmellNodes.indexOf(pipelineState.nodeKey) + 1);
    await skipRemainingNodes(database, runId, remaining, "前置节点执行失败，已跳过。", now).catch(() => undefined);
    if (system) {
      return { needsLoginSystem: system, errorMessage: message };
    }
    return { failed: true, errorMessage: message };
  }
}

function partitionSourceRows(rows: ProcurementLogistics[]): {
  validRows: ProcurementLogistics[];
  missingPurchaseRows: ProcurementLogistics[];
  excludedCount: number;
} {
  const seen = new Set<string>();
  const validRows: ProcurementLogistics[] = [];
  const missingPurchaseRows: ProcurementLogistics[] = [];
  let excludedCount = 0;

  for (const row of rows) {
    if (row.orderNo === excludedOrder) {
      excludedCount += 1;
      continue;
    }
    if (!/^GSU[0-9A-Z]+$/.test(row.orderNo)) {
      throw new Error(`妙手订单号格式无效：${row.orderNo || "<empty>"}`);
    }
    if (seen.has(row.orderNo)) throw new Error(`妙手返回重复订单：${row.orderNo}`);
    seen.add(row.orderNo);
    if (!Number.isInteger(row.quantity) || row.quantity <= 0) {
      throw new Error(`妙手订单商品数量无效：${row.orderNo}`);
    }
    const cleanPurchaseNos = row.purchaseNos.map((value) => value.trim()).filter(Boolean);
    if (cleanPurchaseNos.length === 0) {
      missingPurchaseRows.push({ ...row, purchaseNos: [] });
      continue;
    }
    const carrier = row.carrier.trim() || "xxx";
    const tracking = row.tracking.trim() || cleanPurchaseNos[0]!;
    validRows.push({
      ...row,
      purchaseNos: cleanPurchaseNos,
      carrier,
      tracking,
    });
  }

  return { validRows, missingPurchaseRows, excludedCount };
}

export class LogisticsLoginRequiredError extends Error {
  constructor(readonly system: "miaoshou" | "shopmell") {
    super(`${systemLabel(system)} 登录已失效，请重新连接。`);
  }
}

export class LogisticsProfileInUseError extends Error {
  constructor(
    readonly system: "miaoshou" | "shopmell",
    detail?: string,
  ) {
    super(detail ?? `${systemLabel(system)} 浏览器正在使用中，请稍后再试。`);
  }
}

export function systemLabel(system: "miaoshou" | "shopmell"): string {
  return system === "miaoshou" ? "妙手 ERP" : "ShopMell";
}

function loginSystem(error: unknown): "miaoshou" | "shopmell" | undefined {
  return error instanceof LogisticsLoginRequiredError ? error.system : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "未知同步错误。";
}
