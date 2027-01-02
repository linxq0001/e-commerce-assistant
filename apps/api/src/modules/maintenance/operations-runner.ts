import type { SchemaDatabase } from "../../db/schema-db.js";
import { MaintenanceRequestError } from "./errors.js";
import {
  getBulkOperationJob,
  updateBulkOperationItemStatus,
  updateBulkOperationJobStatus,
} from "./store.js";
import type {
  BulkOperationItem,
  MaintenanceCatalogPort,
  MaintenanceStorePort,
  MaintenanceWarehouse,
} from "./types.js";

export interface RunBulkOperationJobOptions {
  database: SchemaDatabase;
  jobId: string;
  storePort: MaintenanceStorePort;
  catalogPort?: MaintenanceCatalogPort;
  now?: () => Date;
}

function asErrorMessage(error: unknown): { code: string; message: string } {
  if (error instanceof MaintenanceRequestError) {
    return { code: error.code, message: error.message };
  }
  if (error instanceof Error) {
    return { code: "execution_error", message: error.message || "执行失败。" };
  }
  return { code: "execution_error", message: "执行失败。" };
}

function resolveWarehouseCode(
  warehouses: MaintenanceWarehouse[],
  explicitCode?: string,
): { code: string } | { error: string } {
  const cleanedExplicit = explicitCode?.trim();
  if (cleanedExplicit) {
    const matched = warehouses.find((wh) => wh.warehouseCode === cleanedExplicit);
    if (!matched) {
      return { error: `找不到指定仓库编码 ${cleanedExplicit}。` };
    }
    return { code: matched.warehouseCode };
  }
  if (warehouses.length === 0) {
    return { error: "店铺未返回可用仓库，无法修改库存。" };
  }
  if (warehouses.length === 1) {
    return { code: warehouses[0]!.warehouseCode };
  }
  const preferred = warehouses.filter(
    (wh) => wh.warehouseName.includes("美东") || wh.warehouseName.toUpperCase().includes("JFK"),
  );
  if (preferred.length === 1) {
    return { code: preferred[0]!.warehouseCode };
  }
  return { error: `店铺存在 ${warehouses.length} 个仓库，请在修改库存前指定目标仓库。` };
}

function buildInventoryIdempotencyKey(jobId: string, itemIdx: number, skuIdx: number, skuCode: string): string {
  const prefix = `op-${jobId.replaceAll("-", "").slice(0, 8)}-${itemIdx}-${skuIdx}-`;
  const maxTail = Math.max(1, 32 - prefix.length);
  return `${prefix}${skuCode.slice(-maxTail)}`.slice(0, 32);
}

export async function runBulkOperationJob(options: RunBulkOperationJobOptions): Promise<void> {
  const { database, jobId, storePort, catalogPort } = options;
  const now = options.now ?? (() => new Date());

  const job = await getBulkOperationJob(database, jobId, true);
  if (!job) return;
  const items = job.items ?? [];
  const startedAt = now().toISOString();
  await updateBulkOperationJobStatus(database, jobId, { status: "running", startedAt }, now());

  if (items.length === 0) {
    await updateBulkOperationJobStatus(
      database,
      jobId,
      { status: "completed", finishedAt: now().toISOString() },
      now(),
    );
    return;
  }

  const byStore = new Map<string, BulkOperationItem[]>();
  for (const item of items) {
    const group = byStore.get(item.storeId) ?? [];
    group.push(item);
    byStore.set(item.storeId, group);
  }

  const processStoreShelf = async (storeId: string, storeItems: BulkOperationItem[]) => {
    if (!storePort.modifySkcShelf) {
      for (const item of storeItems) {
        await updateBulkOperationItemStatus(
          database,
          item.itemId,
          { status: "failed", errorCode: "unsupported", errorMessage: "当前环境未配置 modifySkcShelf 接口。" },
          now(),
        );
      }
      return;
    }

    for (let offset = 0; offset < storeItems.length; offset += 100) {
      const chunk = storeItems.slice(offset, offset + 100);
      for (const item of chunk) {
        await updateBulkOperationItemStatus(database, item.itemId, { status: "running" }, now());
      }
      try {
        const result = await storePort.modifySkcShelf(
          storeId,
          chunk.map((item) => ({
            skcName: item.skc,
            shelfState: Number(item.payload.shelfState) === 1 ? 1 : 2,
            siteList: ["shein-us"],
          })),
        );
        const failureBySkc = new Map<string, { code?: string; msg?: string }>();
        for (const failure of result.failureResults) {
          if (failure.identity) {
            failureBySkc.set(failure.identity, failure);
          }
        }
        const allFailedWithoutIdentity =
          result.failureCount > 0 && result.successCount === 0 && failureBySkc.size === 0;
        const genericFailureMsg =
          result.failureResults[0]?.msg || `SHEIN 上下架失败（failureCount=${result.failureCount}）。`;

        for (const item of chunk) {
          const failure = failureBySkc.get(item.skc);
          if (failure || allFailedWithoutIdentity) {
            await updateBulkOperationItemStatus(
              database,
              item.itemId,
              {
                status: "failed",
                errorCode: failure?.code ?? "shein_shelf_failed",
                errorMessage: failure?.msg || genericFailureMsg,
              },
              now(),
            );
          } else {
            const nextStatus: "online" | "offline" =
              Number(item.payload.shelfState) === 1 ? "online" : "offline";
            await updateBulkOperationItemStatus(database, item.itemId, { status: "succeeded" }, now());
            if (catalogPort) {
              await catalogPort.patchProductAfterOperation(
                { kind: "shelf_change", storeId, skc: item.skc, shelfStatus: nextStatus },
                now(),
              );
            }
          }
        }
      } catch (error) {
        const { code, message } = asErrorMessage(error);
        for (const item of chunk) {
          await updateBulkOperationItemStatus(
            database,
            item.itemId,
            { status: "failed", errorCode: code, errorMessage: message },
            now(),
          );
        }
      }
      await updateBulkOperationJobStatus(database, jobId, { status: "running" }, now());
    }
  };

  const processStoreInventory = async (storeId: string, storeItems: BulkOperationItem[]) => {
    if (!storePort.listWarehouses || !storePort.changeInventoryV2) {
      for (const item of storeItems) {
        await updateBulkOperationItemStatus(
          database,
          item.itemId,
          { status: "failed", errorCode: "unsupported", errorMessage: "当前环境未配置库存 OpenAPI 接口。" },
          now(),
        );
      }
      return;
    }

    let warehouses: MaintenanceWarehouse[] = [];
    try {
      warehouses = await storePort.listWarehouses(storeId);
    } catch (error) {
      const { code, message } = asErrorMessage(error);
      for (const item of storeItems) {
        await updateBulkOperationItemStatus(
          database,
          item.itemId,
          { status: "failed", errorCode: code, errorMessage: `读取仓库失败：${message}` },
          now(),
        );
      }
      return;
    }

    for (let itemIdx = 0; itemIdx < storeItems.length; itemIdx += 1) {
      const item = storeItems[itemIdx]!;
      await updateBulkOperationItemStatus(database, item.itemId, { status: "running" }, now());

      const explicitWarehouse =
        typeof item.payload.warehouseCode === "string" ? item.payload.warehouseCode : undefined;
      const resolvedWarehouse = resolveWarehouseCode(warehouses, explicitWarehouse);
      if ("error" in resolvedWarehouse) {
        await updateBulkOperationItemStatus(
          database,
          item.itemId,
          { status: "failed", errorCode: "warehouse_required", errorMessage: resolvedWarehouse.error },
          now(),
        );
        continue;
      }

      const rawSkus = Array.isArray(item.payload.skus) ? item.payload.skus : [];
      const targetSkus = rawSkus.filter(
        (entry): entry is { skuCode: string; changeType: "OVERWRITE" | "ADD" | "SUB"; changeQuantity: number; targetInventory?: number } =>
          Boolean(entry) && typeof entry === "object" && typeof (entry as { skuCode?: unknown }).skuCode === "string",
      );
      if (targetSkus.length === 0) {
        await updateBulkOperationItemStatus(
          database,
          item.itemId,
          { status: "skipped", errorCode: "no_target_skus", errorMessage: "没有符合尺码筛选条件的目标 SKU。" },
          now(),
        );
        continue;
      }

      const failedSkus: string[] = [];
      const succeededPatches: Array<{ skuCode: string; inventory: number }> = [];
      for (let skuIdx = 0; skuIdx < targetSkus.length; skuIdx += 1) {
        const sku = targetSkus[skuIdx]!;
        try {
          await storePort.changeInventoryV2(storeId, {
            idempotencyKey: buildInventoryIdempotencyKey(jobId, itemIdx, skuIdx, sku.skuCode),
            skuCode: sku.skuCode,
            warehouseCode: resolvedWarehouse.code,
            changeType: sku.changeType,
            changeQuantity: Math.max(0, Math.round(sku.changeQuantity)),
            invType: "VI",
          });
          if (typeof sku.targetInventory === "number" && Number.isFinite(sku.targetInventory)) {
            succeededPatches.push({ skuCode: sku.skuCode, inventory: Math.max(0, Math.round(sku.targetInventory)) });
          }
        } catch (error) {
          const { message } = asErrorMessage(error);
          failedSkus.push(`${sku.skuCode}: ${message}`);
        }
      }

      if (catalogPort && succeededPatches.length > 0) {
        await catalogPort.patchProductAfterOperation(
          { kind: "update_inventory", storeId, skc: item.skc, skuInventories: succeededPatches },
          now(),
        );
      }

      if (failedSkus.length > 0) {
        await updateBulkOperationItemStatus(
          database,
          item.itemId,
          {
            status: "failed",
            errorCode: "inventory_partial_failed",
            errorMessage: `${failedSkus.length}/${targetSkus.length} 个 SKU 更新失败：${failedSkus.slice(0, 3).join("；")}`,
          },
          now(),
        );
      } else {
        await updateBulkOperationItemStatus(database, item.itemId, { status: "succeeded" }, now());
      }
      await updateBulkOperationJobStatus(database, jobId, { status: "running" }, now());
    }
  };

  const processStoreTitle = async (storeId: string, storeItems: BulkOperationItem[]) => {
    if (!storePort.updateSpuTitle) {
      for (const item of storeItems) {
        await updateBulkOperationItemStatus(
          database,
          item.itemId,
          { status: "failed", errorCode: "unsupported", errorMessage: "当前环境未配置 updateSpuTitle 接口。" },
          now(),
        );
      }
      return;
    }

    for (const item of storeItems) {
      await updateBulkOperationItemStatus(database, item.itemId, { status: "running" }, now());
      const newTitle = typeof item.payload.title === "string" ? item.payload.title.trim() : "";
      if (!item.spu || !newTitle) {
        await updateBulkOperationItemStatus(
          database,
          item.itemId,
          { status: "failed", errorCode: "invalid_title", errorMessage: "缺少平台 SPU 或目标标题为空。" },
          now(),
        );
        continue;
      }
      try {
        const result = await storePort.updateSpuTitle(storeId, {
          spuName: item.spu,
          title: newTitle,
          language: typeof item.payload.language === "string" ? item.payload.language : "en",
        });
        if (result.status === "rejected") {
          await updateBulkOperationItemStatus(
            database,
            item.itemId,
            {
              status: "failed",
              errorCode: "shein_title_rejected",
              errorMessage: result.reason || "SHEIN 拒绝修改标题。",
            },
            now(),
          );
        } else {
          await updateBulkOperationItemStatus(database, item.itemId, { status: "succeeded" }, now());
          if (catalogPort) {
            await catalogPort.patchProductAfterOperation(
              { kind: "update_title", storeId, spu: item.spu, title: newTitle },
              now(),
            );
          }
        }
      } catch (error) {
        const { code, message } = asErrorMessage(error);
        await updateBulkOperationItemStatus(
          database,
          item.itemId,
          { status: "failed", errorCode: code, errorMessage: message },
          now(),
        );
      }
      await updateBulkOperationJobStatus(database, jobId, { status: "running" }, now());
    }
  };

  const processStorePrice = async (storeId: string, storeItems: BulkOperationItem[]) => {
    if (!storePort.updateCost) {
      for (const item of storeItems) {
        await updateBulkOperationItemStatus(
          database,
          item.itemId,
          { status: "failed", errorCode: "unsupported", errorMessage: "当前环境未配置 updateCost 接口。" },
          now(),
        );
      }
      return;
    }

    for (const item of storeItems) {
      await updateBulkOperationItemStatus(database, item.itemId, { status: "running" }, now());
      const rawSkus = Array.isArray(item.payload.skuInfoList) ? item.payload.skuInfoList : [];
      const skuInfoList = rawSkus.filter(
        (entry): entry is { skcName: string; skuCode: string; cost: number; currency: string } =>
          Boolean(entry)
          && typeof entry === "object"
          && typeof (entry as { skuCode?: unknown }).skuCode === "string"
          && typeof (entry as { cost?: unknown }).cost === "number",
      );
      if (!item.spu || skuInfoList.length === 0) {
        await updateBulkOperationItemStatus(
          database,
          item.itemId,
          { status: "failed", errorCode: "invalid_price", errorMessage: "缺少平台 SPU 或目标 SKU 价格列表。" },
          now(),
        );
        continue;
      }
      try {
        await storePort.updateCost(storeId, {
          spuName: item.spu,
          skuInfoList: skuInfoList.map((sku) => ({
            skcName: sku.skcName || item.skc,
            skuCode: sku.skuCode,
            cost: Number(sku.cost.toFixed(2)),
            currency: sku.currency || "USD",
          })),
        });
        await updateBulkOperationItemStatus(database, item.itemId, { status: "succeeded" }, now());
        if (catalogPort) {
          await catalogPort.patchProductAfterOperation(
            {
              kind: "update_price",
              storeId,
              skc: item.skc,
              skuPrices: skuInfoList.map((sku) => ({
                skuCode: sku.skuCode,
                costPrice: Number(sku.cost.toFixed(2)),
              })),
            },
            now(),
          );
        }
      } catch (error) {
        const { code, message } = asErrorMessage(error);
        await updateBulkOperationItemStatus(
          database,
          item.itemId,
          { status: "failed", errorCode: code, errorMessage: message },
          now(),
        );
      }
      await updateBulkOperationJobStatus(database, jobId, { status: "running" }, now());
    }
  };

  await Promise.all(
    [...byStore.entries()].map(async ([storeId, storeItems]) => {
      if (job.operationType === "shelf_change") {
        await processStoreShelf(storeId, storeItems);
      } else if (job.operationType === "update_inventory") {
        await processStoreInventory(storeId, storeItems);
      } else if (job.operationType === "update_title") {
        await processStoreTitle(storeId, storeItems);
      } else {
        await processStorePrice(storeId, storeItems);
      }
    }),
  );

  const finalJob = await getBulkOperationJob(database, jobId, true);
  const finalItems = finalJob?.items ?? [];
  const succeeded = finalItems.filter((item) => item.status === "succeeded").length;
  const failed = finalItems.filter((item) => item.status === "failed").length;
  const finalStatus =
    failed === 0 ? "completed" : succeeded > 0 ? "partial_failed" : "failed";

  await updateBulkOperationJobStatus(
    database,
    jobId,
    { status: finalStatus, finishedAt: now().toISOString() },
    now(),
  );
}
