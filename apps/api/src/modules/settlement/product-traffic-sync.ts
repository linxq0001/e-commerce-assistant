import { and, desc, eq, sql } from "drizzle-orm";
import type { AppDatabase } from "../../db/pool.js";
import { platformJobs } from "../../db/schema/platform.js";
import { enqueueJob, resumePausedJob } from "../../jobs/queue.js";
import { formatChinaDateTime, getUsPacificTMinusOneCutoff } from "./order-sync-schedule.js";
import type { SettlementStoreCommercePort, SyncedStore } from "./ports.js";

export function productTrafficSchedule(now: Date, at = process.env.SETTLEMENT_PRODUCT_TRAFFIC_AT_BJT ?? "08:00") {
  if (at === "off") return null;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) {
    console.error("SETTLEMENT_PRODUCT_TRAFFIC_AT_BJT 应为 HH:mm 或 off，已暂停流量调度。");
    return null;
  }
  const today = formatChinaDateTime(now).slice(0, 10);
  const slot = new Date(`${today}T${at}:00+08:00`);
  const dateUs = getUsPacificTMinusOneCutoff(slot).dateKey;
  return { at, dateUs, due: now >= slot && getUsPacificTMinusOneCutoff(now).dateKey === dateUs };
}

export async function enqueueProductTraffic(
  db: AppDatabase,
  store: Pick<SyncedStore, "storeId" | "storeName" | "ziniaoExternalStoreId" | "ziniaoExternalStoreName">,
  dateUs: string,
  trigger: "scheduled" | "manual",
) {
  const { storeId, storeName, ziniaoExternalStoreId: externalStoreId } = store;
  if (!externalStoreId) throw new Error("未绑定紫鸟店铺");
  return db.transaction(async (tx) => {
    // Serialize both manual entry points and scheduler replicas for this store.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"product-traffic:" + storeId}, 0))`);
    const [existing] = await tx
      .select({ id: platformJobs.id, status: platformJobs.status, payload: platformJobs.payload })
      .from(platformJobs)
      .where(and(
        eq(platformJobs.type, "store.product_analytics"),
        sql`${platformJobs.payload}->>'storeId' = ${storeId}`,
        sql`coalesce(${platformJobs.payload}->>'dateUs', ${platformJobs.result}->>'dateUs') = ${dateUs}`,
        trigger === "manual" ? sql`${platformJobs.status} IN ('queued','running','succeeded','paused_auth')` : undefined,
      ))
      .orderBy(desc(platformJobs.createdAt))
      .limit(1);
    if (existing) {
      if (trigger === "manual" && existing.status === "paused_auth") {
        if (existing.payload.externalStoreId !== externalStoreId) throw new Error("紫鸟绑定已变更");
        await resumePausedJob(tx, existing.id);
        return { id: existing.id, status: "queued", reused: true };
      }
      return { id: existing.id, status: existing.status, reused: true };
    }
    const job = await enqueueJob(tx, {
      type: "store.product_analytics",
      capability: "ziniao",
      payload: {
        storeId, storeName, externalStoreId, dateUs, trigger,
        ...(store.ziniaoExternalStoreName ? { externalStoreName: store.ziniaoExternalStoreName } : {}),
      },
    });
    return { id: job.id, status: job.status, reused: false };
  });
}

export async function dispatchProductTraffic(
  db: AppDatabase, stores: SyncedStore[], dateUs: string, trigger: "manual" | "scheduled",
) {
  const jobs = [];
  const skippedStores = [];
  for (const store of stores) {
    const { storeId, storeName } = store;
    if (!store.ziniaoExternalStoreId || store.connectionRecoveryActive) {
      skippedStores.push({ storeId, storeName, reason: store.connectionRecoveryActive ? "正在恢复登录" : "未绑定紫鸟店铺" });
      continue;
    }
    try {
      const job = await enqueueProductTraffic(db, store, dateUs, trigger);
      jobs.push({ storeId, storeName, jobId: job.id, status: job.status, reused: job.reused });
    } catch {
      skippedStores.push({ storeId, storeName, reason: "流量采集入队失败" });
      console.warn("Product traffic enqueue failed", { storeId, dateUs });
    }
  }
  return { jobs, skippedStores, dateUs };
}

export async function tickProductTraffic(
  db: AppDatabase, source: Pick<SettlementStoreCommercePort, "listStores">, now: Date,
) {
  const slot = productTrafficSchedule(now);
  if (!slot?.due) return false;
  const { jobs } = await dispatchProductTraffic(db, await source.listStores(), slot.dateUs, "scheduled");
  return jobs.some((job) => !job.reused);
}
