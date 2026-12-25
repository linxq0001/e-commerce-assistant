import { resolve } from "node:path";
import type { AppDatabase, DatabaseContext } from "./db/pool.js";
import { createSchemaDatabase, type SchemaDatabase } from "./db/schema-db.js";
import { enqueueJob } from "./jobs/queue.js";
import {
  createRefreshRun,
  getLatestRefreshActivityTime,
} from "./modules/logistics/store.js";
import { createInProcessCloudPublishingAdapters } from "./modules/publishing/ports.js";
import {
  processPublicationBatch,
  syncDueApiPublications,
} from "./modules/publishing/publication-lifecycle.js";
import type { PublishingAdapters } from "./modules/publishing/publishing-browser.js";
import { processAutoSelectionRuns } from "./modules/selection/auto-selection-runner.js";
import { triggerScheduledAutoSelectionRuns } from "./modules/selection/auto-selection-store.js";
import {
  createInProcessSelectionCollectionPort,
  createInProcessSelectionStorePort,
} from "./modules/selection/ports.js";
import {
  createSheinOpenApiClient,
  createSheinOpenApiConfigFromEnv,
} from "./modules/store/openapi/index.js";

const DEFAULT_AUTO_SELECTION_CRON_POLL_INTERVAL_MS = 60_000;
const DEFAULT_AUTO_SELECTION_RUNNER_POLL_INTERVAL_MS = 5_000;
const DEFAULT_LOGISTICS_SCHEDULER_POLL_INTERVAL_MS = 30_000;
const DEFAULT_LOGISTICS_REFRESH_INTERVAL_MS = 60 * 60_000;
const DEFAULT_PUBLISHING_SCHEDULER_POLL_INTERVAL_MS = 5_000;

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

export interface PublishingTickDeps {
  publishingDb: SchemaDatabase;
  publishingDataDir: string;
  adapters: PublishingAdapters;
  now: Date;
  processPublicationBatchFn?: typeof processPublicationBatch;
  syncDueApiPublicationsFn?: typeof syncDueApiPublications;
}

/**
 * Runs one cloud publishing scheduler cycle for due OpenAPI publications and status syncs.
 */
export async function tickPublishingScheduler(deps: PublishingTickDeps): Promise<{
  processed: boolean;
  synced: boolean;
}> {
  const processFn = deps.processPublicationBatchFn ?? processPublicationBatch;
  const syncFn = deps.syncDueApiPublicationsFn ?? syncDueApiPublications;
  const processed = await processFn(deps.publishingDb, deps.publishingDataDir, deps.adapters, deps.now);
  const synced = await syncFn(deps.publishingDb, deps.publishingDataDir, deps.adapters, deps.now);
  return { processed, synced };
}

/**
 * Starts cloud background schedulers for auto-selection cron/runner, logistics refresh polling,
 * and OpenAPI publishing execution.
 */
export function startBackgroundSchedulers(options: {
  dbCtx: DatabaseContext;
  mediaDir?: string;
  publishingDataDir?: string;
}): {
  stop: () => void;
} {
  const { dbCtx } = options;
  const selectionDb = createSchemaDatabase(dbCtx.pool, "selection");
  const collectionDb = createSchemaDatabase(dbCtx.pool, "collection");
  const storeDb = createSchemaDatabase(dbCtx.pool, "store");
  const logisticsDb = createSchemaDatabase(dbCtx.pool, "logistics");
  const publishingDb = createSchemaDatabase(dbCtx.pool, "publishing");
  const resolvedMediaDir = options.mediaDir ?? resolve(process.env.MEDIA_DATA_DIR ?? "./data/media");
  const resolvedPublishingDataDir =
    options.publishingDataDir ?? resolve(resolvedMediaDir, "../publishing-data");
  const openApiConfig = createSheinOpenApiConfigFromEnv();
  const sheinOpenApi = openApiConfig ? createSheinOpenApiClient(openApiConfig) : undefined;
  const publishingAdapters = createInProcessCloudPublishingAdapters({
    storeDb,
    ...(sheinOpenApi ? { sheinOpenApi } : {}),
    appDb: dbCtx.db,
    now: () => new Date(),
  });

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
  const publishingPollMs = parseNonNegativeInt(
    process.env.PUBLISHING_SCHEDULER_POLL_INTERVAL_MS,
    DEFAULT_PUBLISHING_SCHEDULER_POLL_INTERVAL_MS,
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
    scheduleGuardedInterval(
      sheinOpenApi ? publishingPollMs : 0,
      "Publishing OpenAPI scheduler",
      async () => {
        await tickPublishingScheduler({
          publishingDb,
          publishingDataDir: resolvedPublishingDataDir,
          adapters: publishingAdapters,
          now: new Date(),
        });
      },
    ),
  ].filter((timer): timer is ReturnType<typeof setInterval> => timer !== undefined);

  console.log(
    `Background schedulers started: autoSelectionCron=${autoSelectionCronMs}ms, autoSelectionRunner=${autoSelectionRunnerMs}ms, logisticsRefresh=${logisticsRefreshMs}ms (poll ${logisticsPollMs}ms), publishing=${sheinOpenApi ? publishingPollMs : 0}ms`,
  );

  return {
    stop: () => {
      for (const timer of timers) {
        clearInterval(timer);
      }
    },
  };
}
