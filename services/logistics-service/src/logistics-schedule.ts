import type { AsyncServiceDatabase } from "@commerce/service-runtime";
import { runLogisticsRefresh } from "./logistics-refresh.js";
import {
  createRefreshRun,
  getLatestRefreshActivityTime,
  getRefreshRun,
  listInboundExports,
} from "./logistics-store.js";
import type {
  LogisticsAutomation,
  ProcurementLogisticsClient,
} from "./logistics-types.js";

export const DEFAULT_LOGISTICS_REFRESH_INTERVAL_MS = 60 * 60_000;

export interface LogisticsRefreshController {
  tick(): Promise<boolean>;
  trigger(trigger: "manual" | "scheduled"): Promise<{ refreshId: string; reused: boolean }>;
  nextRefreshAt(database: AsyncServiceDatabase, now: Date): Promise<string | null>;
  close(): Promise<void>;
}

export function createLogisticsRefreshController(options: {
  database: () => AsyncServiceDatabase | undefined;
  logisticsClient: ProcurementLogisticsClient;
  automation: LogisticsAutomation;
  now: () => Date;
  refreshIntervalMs?: number;
}): LogisticsRefreshController {
  const refreshIntervalMs = options.refreshIntervalMs
    ?? parseNonNegativeInt(process.env.LOGISTICS_REFRESH_INTERVAL_MS, DEFAULT_LOGISTICS_REFRESH_INTERVAL_MS);
  const activeIds = new Set<string>();
  const activePromises = new Set<Promise<void>>();
  let closed = false;

  const schedule = (opened: AsyncServiceDatabase, refreshId: string) => {
    if (closed || activeIds.has(refreshId)) return;
    activeIds.add(refreshId);
    const task = new Promise<void>((resolve) => {
      queueMicrotask(() => {
        if (closed) {
          activeIds.delete(refreshId);
          resolve();
          return;
        }
        void runLogisticsRefresh(opened, refreshId, {
          logisticsClient: options.logisticsClient,
          automation: options.automation,
          now: options.now,
        })
          .catch(() => undefined)
          .finally(() => {
            activeIds.delete(refreshId);
            resolve();
          });
      });
    });
    activePromises.add(task);
    void task.finally(() => activePromises.delete(task));
  };

  return {
    async trigger(trigger) {
      if (closed) throw new Error("采购物流服务正在关闭，无法触发物流刷新。");
      const opened = options.database();
      if (!opened) throw new Error("物流服务数据库尚未就绪。");
      const created = await createRefreshRun(opened, trigger, options.now());
      schedule(opened, created.refreshId);
      return created;
    },

    async tick() {
      if (closed || refreshIntervalMs <= 0) return false;
      const opened = options.database();
      if (!opened) return false;
      if (activeIds.size > 0) return false;

      const existingExports = await listInboundExports(opened, 1);
      if (existingExports.length === 0) return false;

      const latestAt = await getLatestRefreshActivityTime(opened);
      const nowMs = options.now().getTime();
      if (latestAt) {
        const lastMs = Date.parse(latestAt);
        if (Number.isFinite(lastMs) && nowMs - lastMs < refreshIntervalMs) {
          return false;
        }
      }

      const created = await createRefreshRun(opened, "scheduled", options.now());
      schedule(opened, created.refreshId);
      return !created.reused;
    },

    async nextRefreshAt(database, now) {
      if (refreshIntervalMs <= 0) return null;
      const latestAt = await getLatestRefreshActivityTime(database);
      if (!latestAt) {
        return new Date(now.getTime() + refreshIntervalMs).toISOString();
      }
      const lastMs = Date.parse(latestAt);
      if (!Number.isFinite(lastMs)) {
        return new Date(now.getTime() + refreshIntervalMs).toISOString();
      }
      return new Date(Math.max(now.getTime(), lastMs + refreshIntervalMs)).toISOString();
    },

    async close() {
      closed = true;
      await Promise.allSettled([...activePromises]);
    },
  };
}

export async function getRefreshRunStatus(
  database: AsyncServiceDatabase,
  refreshId: string,
) {
  return getRefreshRun(database, refreshId);
}

function parseNonNegativeInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}
