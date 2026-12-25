import type { AppDatabase, DatabaseContext } from "./db/pool.js";
import { createSchemaDatabase, type SchemaDatabase } from "./db/schema-db.js";
import { enqueueJob } from "./jobs/queue.js";
import {
  createRefreshRun,
  getLatestRefreshActivityTime,
} from "./modules/logistics/store.js";
import { processAutoSelectionRuns } from "./modules/selection/auto-selection-runner.js";
import { triggerScheduledAutoSelectionRuns } from "./modules/selection/auto-selection-store.js";
import {
  createInProcessSelectionCollectionPort,
  createInProcessSelectionStorePort,
} from "./modules/selection/ports.js";

const DEFAULT_AUTO_SELECTION_CRON_POLL_INTERVAL_MS = 60_000;
const DEFAULT_AUTO_SELECTION_RUNNER_POLL_INTERVAL_MS = 5_000;
const DEFAULT_LOGISTICS_SCHEDULER_POLL_INTERVAL_MS = 30_000;
const DEFAULT_LOGISTICS_REFRESH_INTERVAL_MS = 60 * 60_000;

/**
 * Parses a non-negative integer environment value, returning `fallback` when unset or invalid.
 */
export function parseNonNegativeInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

export interface LogisticsRefreshTickDeps {
  logisticsDb: SchemaDatabase;
  appDb: AppDatabase;
  refreshIntervalMs: number;
  now: Date;
  getLatestRefreshActivityTimeFn?: typeof getLatestRefreshActivityTime;
  createRefreshRunFn?: typeof createRefreshRun;
  enqueueJobFn?: typeof enqueueJob;
}

/**
 * Checks whether a scheduled logistics refresh is due and enqueues a `shopmell` job if needed.
 */
export async function tickLogisticsRefreshScheduler(
  deps: LogisticsRefreshTickDeps,
): Promise<{ enqueued: boolean; refreshId?: string }> {
  if (deps.refreshIntervalMs <= 0) {
    return { enqueued: false };
  }

  const getLatest = deps.getLatestRefreshActivityTimeFn ?? getLatestRefreshActivityTime;
  const createRun = deps.createRefreshRunFn ?? createRefreshRun;
  const enqueue = deps.enqueueJobFn ?? enqueueJob;

  const latestAt = await getLatest(deps.logisticsDb);
  if (latestAt) {
    const lastMs = Date.parse(latestAt);
    if (Number.isFinite(lastMs) && deps.now.getTime() - lastMs < deps.refreshIntervalMs) {
      return { enqueued: false };
    }
  }

  const created = await createRun(deps.logisticsDb, "scheduled", deps.now);
  if (created.reused) {
    return { enqueued: false, refreshId: created.refreshId };
  }

  await enqueue(deps.appDb, {
    type: "logistics.refresh_run",
    capability: "shopmell",
    payload: { refreshId: created.refreshId },
  });
  return { enqueued: true, refreshId: created.refreshId };
}

function scheduleGuardedInterval(
  intervalMs: number,
  label: string,
  task: () => Promise<void>,
): ReturnType<typeof setInterval> | undefined {
  if (intervalMs <= 0) return undefined;
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void task()
      .catch((error) => {
        console.error(`${label} failed:`, error);
      })
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  timer.unref();
  return timer;
}

/**
 * Starts cloud background schedulers for auto-selection cron/runner and logistics refresh polling.
 */
export function startBackgroundSchedulers(options: { dbCtx: DatabaseContext }): {
  stop: () => void;
} {
  const { dbCtx } = options;
  const selectionDb = createSchemaDatabase(dbCtx.pool, "selection");
  const collectionDb = createSchemaDatabase(dbCtx.pool, "collection");
  const storeDb = createSchemaDatabase(dbCtx.pool, "store");
  const logisticsDb = createSchemaDatabase(dbCtx.pool, "logistics");

  const selectionCollectionPort = createInProcessSelectionCollectionPort({
    collectionDb,
    appDb: dbCtx.db,
    now: () => new Date(),
  });
  const selectionStorePort = createInProcessSelectionStorePort({ storeDb, appDb: dbCtx.db });

  const autoSelectionCronMs = parseNonNegativeInt(
    process.env.AUTO_SELECTION_CRON_POLL_INTERVAL_MS,
    DEFAULT_AUTO_SELECTION_CRON_POLL_INTERVAL_MS,
  );
  const autoSelectionRunnerMs = parseNonNegativeInt(
    process.env.AUTO_SELECTION_RUNNER_POLL_INTERVAL_MS,
    DEFAULT_AUTO_SELECTION_RUNNER_POLL_INTERVAL_MS,
  );
  const logisticsPollMs = parseNonNegativeInt(
    process.env.LOGISTICS_SCHEDULER_POLL_INTERVAL_MS,
    DEFAULT_LOGISTICS_SCHEDULER_POLL_INTERVAL_MS,
  );
  const logisticsRefreshMs = parseNonNegativeInt(
    process.env.LOGISTICS_REFRESH_INTERVAL_MS,
    DEFAULT_LOGISTICS_REFRESH_INTERVAL_MS,
  );

  const timers = [
    scheduleGuardedInterval(autoSelectionCronMs, "Auto-selection cron scheduler", async () => {
      await triggerScheduledAutoSelectionRuns(selectionDb, new Date(), selectionStorePort);
    }),
    scheduleGuardedInterval(autoSelectionRunnerMs, "Auto-selection runner", async () => {
      await processAutoSelectionRuns(selectionDb, new Date(), selectionCollectionPort);
    }),
    scheduleGuardedInterval(
      logisticsRefreshMs > 0 ? logisticsPollMs : 0,
      "Logistics refresh scheduler",
      async () => {
        await tickLogisticsRefreshScheduler({
          logisticsDb,
          appDb: dbCtx.db,
          refreshIntervalMs: logisticsRefreshMs,
          now: new Date(),
        });
      },
    ),
  ].filter((timer): timer is ReturnType<typeof setInterval> => timer !== undefined);

  console.log(
    `Background schedulers started: autoSelectionCron=${autoSelectionCronMs}ms, autoSelectionRunner=${autoSelectionRunnerMs}ms, logisticsRefresh=${logisticsRefreshMs}ms (poll ${logisticsPollMs}ms)`,
  );

  return {
    stop: () => {
      for (const timer of timers) {
        clearInterval(timer);
      }
    },
  };
}
