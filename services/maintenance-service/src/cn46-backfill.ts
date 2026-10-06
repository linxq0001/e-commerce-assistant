import type { DatabaseSync } from "node:sqlite";
import {
  listPendingProducts,
  listTaskStores,
  recordStoreScan,
  setProductStatus,
  setStoreStatus,
  setTaskStatus,
} from "./maintenance-store.js";
import { MaintenanceRequestError } from "./maintenance-errors.js";
import type {
  Cn46BackfillPlan,
  MaintenanceSubmissionResult,
  OnlineColorSnapshot,
  OnlineProductSnapshot,
  StoreMaintenanceGateway,
} from "./maintenance-types.js";

export async function runCn46BackfillTask(input: {
  database: DatabaseSync;
  taskId: string;
  gateway: StoreMaintenanceGateway;
  now: () => Date;
}): Promise<void> {
  const { database, taskId, gateway, now } = input;
  setTaskStatus(database, taskId, "running", now());
  try {
    for (const store of listTaskStores(database, taskId)) {
      if (store.status === "completed") continue;
      try {
        const list = await gateway.listOnlineProducts(store.storeId);
        const unique = new Map(list.items.map((product) => [product.spu, product]));
        if (list.expectedCount !== unique.size) {
          setStoreStatus(
            database, taskId, store.storeId, "failed",
            `平台显示 ${list.expectedCount} 件，实际只读取到 ${unique.size} 件。`,
          );
          continue;
        }
        recordStoreScan(database, taskId, store.storeId, { ...list, items: [...unique.values()] }, now());
        for (const product of listPendingProducts(database, taskId, store.storeId)) {
          await processProduct({ database, taskId, storeId: store.storeId, product, gateway, now });
        }
        setStoreStatus(database, taskId, store.storeId, "completed");
      } catch (error) {
        if (error instanceof MaintenanceRequestError && error.retryable) {
          setStoreStatus(database, taskId, store.storeId, "waiting_connection", error.message);
          setTaskStatus(database, taskId, "waiting_connection", now());
          return;
        }
        setStoreStatus(
          database, taskId, store.storeId, "failed",
          error instanceof Error ? error.message : "店铺页面操作失败。",
        );
      }
    }
    setTaskStatus(database, taskId, "completed", now());
  } catch (error) {
    setTaskStatus(database, taskId, "failed", now());
    throw error;
  }
}

async function processProduct(input: {
  database: DatabaseSync;
  taskId: string;
  storeId: string;
  product: { taskId: string; storeId: string; spu: string; itemCode: string };
  gateway: StoreMaintenanceGateway;
  now: () => Date;
}) {
  const { database, storeId, product, gateway, now } = input;
  setProductStatus(database, product, "running", now());
  try {
    const initial = await gateway.readOnlineProduct(storeId, product);
    const initialPlan = planFrom(initial, product);
    if (!initialPlan.ok) {
      setProductStatus(database, product, initialPlan.status, now(), {
        reasonCode: initialPlan.reasonCode,
        reason: initialPlan.reason,
        source: initial,
      });
      return;
    }

    const current = await gateway.readOnlineProduct(storeId, product);
    const currentPlan = planFrom(current, product);
    if (!currentPlan.ok) {
      setProductStatus(database, product, currentPlan.status, now(), {
        reasonCode: currentPlan.reasonCode,
        reason: currentPlan.reason,
        source: current,
      });
      return;
    }
    if (JSON.stringify(initialPlan.plan) !== JSON.stringify(currentPlan.plan)) {
      setProductStatus(database, product, "failed", now(), {
        reasonCode: "source_changed_before_submit",
        reason: "提交前 CN32 数据发生变化，请重新核对。",
        source: current,
      });
      return;
    }

    const submissionDetail = {
      source: current,
      target: currentPlan.plan,
      submitted: true,
    };
    setProductStatus(database, product, "result_unknown", now(), {
      ...submissionDetail,
      reasonCode: "submission_result_unknown",
      reason: "提交请求已经开始，正在等待平台明确结果。",
    });
    let result;
    try {
      result = await gateway.submitCn46Backfill(storeId, currentPlan.plan);
    } catch (error) {
      await recordUnknownSubmission({
        database,
        storeId,
        product,
        gateway,
        now,
        source: current,
        target: currentPlan.plan,
        reason: error instanceof Error ? error.message : "提交后无法确认平台结果。",
      });
      return;
    }
    const detail = {
      ...(result.reason ? { reason: result.reason } : {}),
      ...(result.reason ? { receipt: result.reason } : {}),
      ...(result.verification ? { verification: result.verification } : {}),
      ...submissionDetail,
    };
    if (result.state === "succeeded") {
      setProductStatus(database, product, "succeeded", now(), detail);
    } else if (result.state === "reviewing") {
      setProductStatus(database, product, "reviewing", now(), detail);
    } else if (result.state === "result_unknown") {
      await recordUnknownSubmission({
        database,
        storeId,
        product,
        gateway,
        now,
        source: current,
        target: currentPlan.plan,
        reason: result.reason,
        verification: result.verification,
      });
    } else {
      setProductStatus(database, product, "failed", now(), {
        ...detail, reasonCode: "platform_submission_failed",
      });
    }
  } catch (error) {
    if (error instanceof MaintenanceRequestError && error.retryable) throw error;
    setProductStatus(database, product, "failed", now(), {
      reasonCode: "browser_action_failed",
      reason: error instanceof Error ? error.message : "店铺页面操作失败。",
    });
  }
}

async function recordUnknownSubmission(input: {
  database: DatabaseSync;
  storeId: string;
  product: { taskId: string; storeId: string; spu: string; itemCode: string };
  gateway: StoreMaintenanceGateway;
  now: () => Date;
  source: OnlineProductSnapshot;
  target: Cn46BackfillPlan;
  reason: string;
  verification?: MaintenanceSubmissionResult["verification"];
}): Promise<void> {
  const { database, storeId, product, gateway, now, target } = input;
  let source = input.source;
  try {
    source = await gateway.readOnlineProduct(storeId, product);
  } catch {
    // 提交结果已不确定；只读复核失败时保留未知状态，绝不再次提交。
  }
  if (source.productStatus === "reviewing") {
    setProductStatus(database, product, "reviewing", now(), {
      reasonCode: "platform_reviewing_after_submission",
      reason: "只读复核确认平台正在审核该商品。",
      source,
      target,
      submitted: true,
    });
    return;
  }
  const cn46Observed = source.sizes.includes("CN46");
  setProductStatus(database, product, "result_unknown", now(), {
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

type PlanResult =
  | { ok: true; plan: Cn46BackfillPlan }
  | PlanFailure;

function planFrom(snapshot: OnlineProductSnapshot, expected: { spu: string; itemCode: string }): PlanResult {
  if (snapshot.spu !== expected.spu || snapshot.itemCode !== expected.itemCode) {
    return failed("product_identity_mismatch", "页面商品身份与任务不一致。");
  }
  if (snapshot.productStatus === "reviewing") {
    return { ok: false, status: "reviewing", reasonCode: "platform_reviewing", reason: "平台正在审核该商品。" };
  }
  if (snapshot.productStatus !== "online") {
    return skipped("product_not_online", "商品当前不是已上架状态。");
  }
  if (snapshot.sizes.includes("CN46")) {
    return skipped("cn46_already_present", "商品已经包含 CN46。" );
  }
  const colors = snapshot.colors.filter((color) => color.status === "online");
  if (colors.length === 0) return skipped("no_online_colors", "商品没有已上架颜色。" );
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
  const source = color.cn32;
  if (!source?.price?.trim()) {
    return skipped("cn32_price_missing", `${color.color} 缺少 CN32 售价。`);
  }
  const pkg = source.package;
  const dimensions = pkg?.dimensionsCm;
  if (!positive(pkg?.weightGrams)) {
    return skipped("cn32_package_weight_missing", `${color.color} 缺少 CN32 含包装重量。`);
  }
  if (!positive(dimensions?.length) || !positive(dimensions?.width) || !positive(dimensions?.height)) {
    return skipped("cn32_package_dimensions_missing", `${color.color} 缺少 CN32 含包装长宽高。`);
  }
  if (pkg?.unit !== "cm") {
    return skipped("cn32_package_unit_missing", `${color.color} 缺少 CN32 包装尺寸单位。`);
  }
  const warehouse = source.warehouses?.reduce((best, candidate) =>
    candidate.inventory > best.inventory ? candidate : best, source.warehouses[0]!);
  if (!warehouse || !Number.isFinite(warehouse.inventory)) {
    return skipped("cn32_warehouse_missing", `${color.color} 无法确定 CN32 库存仓。`);
  }
  return {
    ok: true,
    plan: {
      color: color.color,
      skc: color.skc,
      price: source.price,
      package: {
        weightGrams: pkg.weightGrams!,
        dimensionsCm: {
          length: dimensions.length!,
          width: dimensions.width!,
          height: dimensions.height!,
        },
        unit: "cm",
      },
      warehouse: { name: warehouse.name, inventory: 1 },
    },
  };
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
