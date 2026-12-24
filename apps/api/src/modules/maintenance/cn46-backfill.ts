import type { SchemaDatabase } from "../../db/schema-db.js";
import { MaintenanceRequestError } from "./errors.js";
import {
  finalizeTaskStop,
  listPendingProducts,
  listTaskStores,
  recordStoreScan,
  setProductStatus,
  setStoreStatus,
  setTaskStatus,
  taskStatus,
} from "./store.js";
import type {
  Cn46BackfillPlan,
  MaintenanceStorePort,
  MaintenanceSubmissionResult,
  OnlineColorSnapshot,
  OnlineProductSnapshot,
  PackageValue,
} from "./types.js";

const cn46BackfillPrice = "99";

export async function runCn46BackfillTask(input: {
  database: SchemaDatabase;
  taskId: string;
  storePort: MaintenanceStorePort;
  now: () => Date;
}): Promise<void> {
  const { database, taskId, storePort, now } = input;
  if ((await taskStatus(database, taskId)) === "stop_requested") {
    await finalizeTaskStop(database, taskId, now());
    return;
  }
  await setTaskStatus(database, taskId, "running", now());
  try {
    for (const store of await listTaskStores(database, taskId)) {
      if (await stopIfRequested(database, taskId, now)) return;
      if (store.status === "completed") continue;
      try {
        const list = await storePort.listOnlineProducts(store.storeId);
        if (await stopIfRequested(database, taskId, now)) return;
        const unique = new Map(list.items.map((product) => [product.spu, product]));
        if (list.expectedCount !== unique.size) {
          await setStoreStatus(
            database,
            taskId,
            store.storeId,
            "failed",
            `平台显示 ${list.expectedCount} 件，实际只读取到 ${unique.size} 件。`,
          );
          continue;
        }
        await recordStoreScan(
          database,
          taskId,
          store.storeId,
          { ...list, items: [...unique.values()] },
          now(),
        );
        for (const product of await listPendingProducts(database, taskId, store.storeId)) {
          const halt = await processProduct({
            database,
            storeId: store.storeId,
            product,
            storePort,
            now,
          });
          if (await stopIfRequested(database, taskId, now)) return;
          if (halt) {
            const reason = `商品 ${product.itemCode} 页面操作失败，任务已停止，未继续处理下一件商品。`;
            for (const pending of await listPendingProducts(database, taskId, store.storeId)) {
              await setProductStatus(database, pending, "stopped", now(), {
                reasonCode: "task_halted_after_product_failure",
                reason,
              });
            }
            for (const taskStore of await listTaskStores(database, taskId)) {
              if (["completed", "failed", "stopped"].includes(taskStore.status)) continue;
              await setStoreStatus(
                database,
                taskId,
                taskStore.storeId,
                taskStore.storeId === store.storeId ? "failed" : "stopped",
                reason,
              );
            }
            await setTaskStatus(database, taskId, "failed", now());
            return;
          }
        }
        await setStoreStatus(database, taskId, store.storeId, "completed");
      } catch (error) {
        if (await stopIfRequested(database, taskId, now)) return;
        if (error instanceof MaintenanceRequestError && error.retryable) {
          await setStoreStatus(database, taskId, store.storeId, "waiting_connection", error.message);
          await setTaskStatus(database, taskId, "waiting_connection", now());
          return;
        }
        await setStoreStatus(
          database,
          taskId,
          store.storeId,
          "failed",
          error instanceof Error ? error.message : "店铺页面操作失败。",
        );
      }
    }
    await setTaskStatus(database, taskId, "completed", now());
  } catch (error) {
    if (await stopIfRequested(database, taskId, now)) return;
    await setTaskStatus(database, taskId, "failed", now());
    throw error;
  }
}

async function processProduct(input: {
  database: SchemaDatabase;
  storeId: string;
  product: { taskId: string; storeId: string; spu: string; itemCode: string };
  storePort: MaintenanceStorePort;
  now: () => Date;
}): Promise<boolean> {
  const { database, storeId, product, storePort, now } = input;
  await setProductStatus(database, product, "running", now());
  try {
    const initial = await storePort.readOnlineProduct(storeId, product);
    if (await stopProductIfRequested(database, product, now)) return false;
    const initialPlan = planFrom(initial, product);
    if (!initialPlan.ok) {
      await setProductStatus(database, product, initialPlan.status, now(), {
        reasonCode: initialPlan.reasonCode,
        reason: initialPlan.reason,
        source: initial,
      });
      return false;
    }

    const current = await storePort.readOnlineProduct(storeId, product);
    if (await stopProductIfRequested(database, product, now)) return false;
    const currentPlan = planFrom(current, product);
    if (!currentPlan.ok) {
      await setProductStatus(database, product, currentPlan.status, now(), {
        reasonCode: currentPlan.reasonCode,
        reason: currentPlan.reason,
        source: current,
      });
      return false;
    }
    if (JSON.stringify(initialPlan.plan) !== JSON.stringify(currentPlan.plan)) {
      await setProductStatus(database, product, "failed", now(), {
        reasonCode: "source_changed_before_submit",
        reason: "提交前 CN32 数据发生变化，请重新核对。",
        source: current,
      });
      return false;
    }

    const submissionDetail = {
      source: current,
      target: currentPlan.plan,
      submitted: true,
    };
    await setProductStatus(database, product, "result_unknown", now(), {
      ...submissionDetail,
      reasonCode: "submission_result_unknown",
      reason: "提交请求已经开始，正在等待平台明确结果。",
    });
    let result: MaintenanceSubmissionResult;
    try {
      result = await storePort.submitCn46Backfill(storeId, currentPlan.plan);
    } catch (error) {
      await recordUnknownSubmission({
        database,
        storeId,
        product,
        storePort,
        now,
        source: current,
        target: currentPlan.plan,
        reason: error instanceof Error ? error.message : "提交后无法确认平台结果。",
      });
      return false;
    }
    const detail = {
      ...(result.reason ? { reason: result.reason, receipt: result.reason } : {}),
      ...(result.verification ? { verification: result.verification } : {}),
      ...submissionDetail,
    };
    if (result.state === "succeeded") {
      await setProductStatus(database, product, "succeeded", now(), detail);
    } else if (result.state === "reviewing") {
      await setProductStatus(database, product, "reviewing", now(), detail);
    } else if (result.state === "result_unknown") {
      await recordUnknownSubmission({
        database,
        storeId,
        product,
        storePort,
        now,
        source: current,
        target: currentPlan.plan,
        reason: result.reason,
        verification: result.verification,
      });
    } else {
      await setProductStatus(database, product, "failed", now(), {
        ...detail,
        reasonCode: "platform_submission_failed",
      });
      return true;
    }
    return false;
  } catch (error) {
    if (error instanceof MaintenanceRequestError && error.retryable) throw error;
    await setProductStatus(database, product, "failed", now(), {
      reasonCode: "browser_action_failed",
      reason: error instanceof Error ? error.message : "店铺页面操作失败。",
    });
    return true;
  }
}

async function stopProductIfRequested(
  database: SchemaDatabase,
  product: { taskId: string; storeId: string; spu: string },
  now: () => Date,
): Promise<boolean> {
  if ((await taskStatus(database, product.taskId)) !== "stop_requested") return false;
  await setProductStatus(database, product, "stopped", now(), {
    reasonCode: "task_stopped",
    reason: "任务已由用户停止，商品尚未提交。",
  });
  return true;
}

async function stopIfRequested(
  database: SchemaDatabase,
  taskId: string,
  now: () => Date,
): Promise<boolean> {
  if ((await taskStatus(database, taskId)) !== "stop_requested") return false;
  await finalizeTaskStop(database, taskId, now());
  return true;
}

async function recordUnknownSubmission(input: {
  database: SchemaDatabase;
  storeId: string;
  product: { taskId: string; storeId: string; spu: string; itemCode: string };
  storePort: MaintenanceStorePort;
  now: () => Date;
  source: OnlineProductSnapshot;
  target: Cn46BackfillPlan;
  reason: string;
  verification?: MaintenanceSubmissionResult["verification"];
}): Promise<void> {
  const { database, storeId, product, storePort, now, target } = input;
  let source = input.source;
  try {
    source = await storePort.readOnlineProduct(storeId, product);
  } catch {
    // Submission outcome is uncertain; never retry if read-only check fails.
  }
  if (source.productStatus === "reviewing") {
    await setProductStatus(database, product, "reviewing", now(), {
      reasonCode: "platform_reviewing_after_submission",
      reason: "只读复核确认平台正在审核该商品。",
      source,
      target,
      submitted: true,
    });
    return;
  }
  const cn46Observed = source.sizes.includes("CN46");
  await setProductStatus(database, product, "result_unknown", now(), {
    reasonCode: "submission_result_unknown",
    reason: cn46Observed
      ? `${input.reason}；只读复核已看到 CN46，但尚未核对全部字段。`
      : input.reason,
    source,
    target,
    ...(input.verification ? { verification: input.verification } : {}),
    submitted: true,
  });
}

type PlanFailure = {
  ok: false;
  status: "reviewing" | "skipped" | "failed";
  reasonCode: string;
  reason: string;
};

type PlanResult = { ok: true; plan: Cn46BackfillPlan } | PlanFailure;

function planFrom(
  snapshot: OnlineProductSnapshot,
  expected: { spu: string; itemCode: string },
): PlanResult {
  if (snapshot.spu !== expected.spu || snapshot.itemCode !== expected.itemCode) {
    return failed("product_identity_mismatch", "页面商品身份与任务不一致。");
  }
  if (snapshot.productStatus === "reviewing") {
    return {
      ok: false,
      status: "reviewing",
      reasonCode: "platform_reviewing",
      reason: "平台正在审核该商品。",
    };
  }
  if (snapshot.productStatus !== "online") {
    return skipped("product_not_online", "商品当前不是已上架状态。");
  }
  if (snapshot.sizes.includes("CN46")) {
    return skipped("cn46_already_present", "商品已经包含 CN46。");
  }
  const colors = snapshot.colors.filter((color) => color.status === "online");
  if (colors.length === 0) return skipped("no_online_colors", "商品没有已上架颜色。");
  const plans = [];
  for (const color of colors) {
    const planned = colorPlan(color);
    if (!planned.ok) return planned;
    plans.push(planned.plan);
  }
  return {
    ok: true,
    plan: {
      spu: snapshot.spu,
      itemCode: snapshot.itemCode,
      sourceSize: "CN32",
      targetSize: "CN46",
      colors: plans,
    },
  };
}

type ColorPlanResult =
  | { ok: true; plan: Cn46BackfillPlan["colors"][number] }
  | PlanFailure;

function colorPlan(color: OnlineColorSnapshot): ColorPlanResult {
  if (!color.skc.trim()) {
    return skipped("skc_missing", `${color.color} 缺少 SKC。`);
  }
  const pkg = firstCompletePackage(color);
  if (!pkg) {
    return skipped(
      "package_source_missing",
      `${color.color} 没有任一已有尺码具备完整的含包装重量和长宽高。`,
    );
  }
  const warehouses = color.cn32?.warehouses ?? [];
  const firstWarehouse = warehouses[0];
  const warehouse = firstWarehouse
    ? warehouses.reduce(
        (best, candidate) => (candidate.inventory > best.inventory ? candidate : best),
        firstWarehouse,
      )
    : undefined;
  if (!warehouse || !Number.isFinite(warehouse.inventory)) {
    return skipped("cn32_warehouse_missing", `${color.color} 无法确定 CN32 库存仓。`);
  }
  return {
    ok: true,
    plan: {
      color: color.color,
      skc: color.skc,
      price: cn46BackfillPrice,
      package: {
        weightGrams: pkg.weightGrams,
        dimensionsCm: {
          length: pkg.dimensionsCm.length,
          width: pkg.dimensionsCm.width,
          height: pkg.dimensionsCm.height,
        },
        unit: "cm",
      },
      warehouse: { name: warehouse.name, inventory: 1 },
    },
  };
}

function firstCompletePackage(color: OnlineColorSnapshot): PackageValue | undefined {
  const packages = color.sizePackages?.length
    ? color.sizePackages.map((candidate) => candidate.package)
    : [color.cn32?.package];
  for (const pkg of packages) {
    const dimensions = pkg?.dimensionsCm;
    if (
      positive(pkg?.weightGrams)
      && positive(dimensions?.length)
      && positive(dimensions?.width)
      && positive(dimensions?.height)
      && pkg?.unit === "cm"
    ) {
      return {
        weightGrams: pkg.weightGrams,
        dimensionsCm: {
          length: dimensions.length,
          width: dimensions.width,
          height: dimensions.height,
        },
        unit: "cm",
      };
    }
  }
  return undefined;
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function skipped(reasonCode: string, reason: string): PlanFailure {
  return { ok: false, status: "skipped", reasonCode, reason };
}

function failed(reasonCode: string, reason: string): PlanFailure {
  return { ok: false, status: "failed", reasonCode, reason };
}
