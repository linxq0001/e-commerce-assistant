import { syncGeneratedShoes } from "./modules/publishing/shoe-content.js";
import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import type { AppDatabase, DatabaseContext } from "./db/pool.js";
import { createSchemaDatabase, type SchemaDatabase } from "./db/schema-db.js";
import { checkLogisticsDispatch, withLogisticsDispatch } from "./modules/logistics/dispatch.js";
import { LogisticsRequestError } from "./modules/logistics/errors.js";
import { enqueueJob } from "./jobs/queue.js";
import {
  createRefreshRun,
  getLatestRefreshActivityTime,
} from "./modules/logistics/store.js";
import { triggerReadOnlyInspectionOnFirstListing } from "./modules/marketing/ingestion.js";
import {
  processScheduledFirstListings,
  type FirstListingBrowser,
  type FirstListingListedEvent,
} from "./modules/publishing/first-listing-workflow.js";
import {
  createInProcessCloudPublishingAdapters,
  createInProcessPublishingCollectionPort,
  createInProcessPublishingSelectionPort,
  createInProcessSelectionPublishingPort,
  createInProcessPublishingStorePort,
} from "./modules/publishing/ports.js";
import type { CollectionServiceConnection } from "./modules/publishing/collection-service-import.js";
import {
  createDraftCopyAi,
  type DraftCopyAiBoundary,
} from "./modules/publishing/draft-copy-ai.js";
import { readDraftCopyAiConfig } from "./modules/publishing/draft-copy-ai-config.js";
import {
  enqueueMissingDraftCopyJobs,
  processDraftCopyJobs,
} from "./modules/publishing/draft-copy-job.js";
import {
  createDraftCopyVision,
  type DraftCopyVisionBoundary,
} from "./modules/publishing/draft-copy-vision.js";
import {
  createImageGenAi,
  type ImageGenAiBoundary,
} from "./modules/publishing/image-gen-ai.js";
import { readImageGenAiConfig } from "./modules/publishing/image-gen-ai-config.js";
import { processImageGenJobs } from "./modules/publishing/image-gen-job.js";
import {
  enqueueMissingMediaColorJobs,
  enqueueMissingMediaColorVisionJobs,
  processGeneratedSwatchRefresh,
  processMediaColorBackfill,
  processMediaColorVisionBackfill,
} from "./modules/publishing/media-color-backfill.js";
import {
  enqueueMissingCategoryResolutionJobs,
  processCategoryResolution,
} from "./modules/publishing/platform-category-resolution.js";
import {
  createPlatformDraftAi,
  type PlatformDraftAiBoundary,
} from "./modules/publishing/platform-draft-ai.js";
import {
  listingReviewer,
  processPublicationBatch,
  syncDueApiPublications,
} from "./modules/publishing/publication-lifecycle.js";
import type { PublishingAdapters } from "./modules/publishing/publishing-browser.js";
import type { StoreServiceClient } from "./modules/publishing/store-service-client.js";
import { processProductSelectionPublishing } from "./modules/selection/product-selection.js";
import { processAutoSelectionRuns } from "./modules/selection/auto-selection-runner.js";
import { triggerScheduledAutoSelectionRuns } from "./modules/selection/auto-selection-store.js";
import {
  createInProcessSelectionCollectionPort,
  createInProcessSelectionStorePort,
} from "./modules/selection/ports.js";
import { createOrderSyncController } from "./modules/settlement/order-sync.js";
import { tickProductTraffic } from "./modules/settlement/product-traffic-sync.js";
import { createProductCatalogSyncController } from "./modules/settlement/product-daily-sync.js";
import { createInProcessSelectionPricingPort } from "./modules/selection/ports.js";
import {
  createSheinOpenApiClient,
  createSheinOpenApiConfigFromEnv,
} from "./modules/store/openapi/index.js";
import { createInProcessSettlementStoreCommercePort } from "./modules/store/ports.js";

const DEFAULT_AUTO_SELECTION_CRON_POLL_INTERVAL_MS = 60_000;
const DEFAULT_AUTO_SELECTION_RUNNER_POLL_INTERVAL_MS = 5_000;
const DEFAULT_LOGISTICS_SCHEDULER_POLL_INTERVAL_MS = 30_000;
const DEFAULT_LOGISTICS_REFRESH_INTERVAL_MS = 60 * 60_000;
const DEFAULT_SETTLEMENT_ORDER_SYNC_POLL_INTERVAL_MS = 30_000;
const DEFAULT_SETTLEMENT_PRODUCT_CATALOG_SYNC_POLL_INTERVAL_MS = 30_000;
const DEFAULT_PUBLISHING_SCHEDULER_POLL_INTERVAL_MS = 5_000;
const DEFAULT_PUBLISHING_DRAFT_SCHEDULER_POLL_INTERVAL_MS = 2_000;
const DEFAULT_PUBLISHING_DRAFT_MAX_DRAIN_BATCHES = 20;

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

export type SchedulerWakeTopic =
  | "publishing.draft"
  | "publishing.openapi"
  | "selection.auto";

const wakeEmitter = new EventEmitter();
wakeEmitter.setMaxListeners(50);

export const schedulerWakeBus = {
  notify(topic: SchedulerWakeTopic): void {
    wakeEmitter.emit(topic);
  },
  subscribe(topic: SchedulerWakeTopic, listener: () => void): () => void {
    wakeEmitter.on(topic, listener);
    return () => {
      wakeEmitter.off(topic, listener);
    };
  },
};

export interface AdaptiveSchedulerHandle {
  wake: () => void;
  stop: () => void;
}

export interface AdaptiveSchedulerOptions {
  label: string;
  baseMs: number;
  maxIdleMs: number;
  tick: () => Promise<boolean>;
  topics?: readonly SchedulerWakeTopic[];
}

/**
 * Adaptive polling loop using recursive `setTimeout` with exponential backoff
 * when idle and immediate wakeups on `schedulerWakeBus` topics.
 */
export function createAdaptiveScheduler(
  options: AdaptiveSchedulerOptions,
): AdaptiveSchedulerHandle | undefined {
  if (options.baseMs <= 0) return undefined;
  const maxIdleMs = Math.max(options.baseMs, options.maxIdleMs);
  let stopped = false;
  let running = false;
  let pendingWake = false;
  let currentDelayMs = options.baseMs;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const scheduleNext = (delayMs: number) => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void runTick();
    }, delayMs);
    timer.unref?.();
  };

  const runTick = async () => {
    if (stopped) return;
    if (running) {
      pendingWake = true;
      return;
    }
    running = true;
    pendingWake = false;
    let progressed = false;
    try {
      progressed = await options.tick();
    } catch (error) {
      console.error(`${options.label} failed:`, error);
    } finally {
      running = false;
    }
    if (stopped) return;
    if (progressed || pendingWake) {
      currentDelayMs = options.baseMs;
      scheduleNext(pendingWake ? 50 : options.baseMs);
    } else {
      currentDelayMs = Math.min(currentDelayMs * 2, maxIdleMs);
      scheduleNext(currentDelayMs);
    }
  };

  const wake = () => {
    if (stopped) return;
    currentDelayMs = options.baseMs;
    if (running) {
      pendingWake = true;
      return;
    }
    scheduleNext(50);
  };

  const unsubscribers = (options.topics ?? []).map((topic) =>
    schedulerWakeBus.subscribe(topic, wake),
  );

  // Start initial tick promptly.
  scheduleNext(options.baseMs);

  return {
    wake,
    stop: () => {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      for (const unsubscribe of unsubscribers) {
        unsubscribe();
      }
    },
  };
}

function scheduleGuardedInterval(
  intervalMs: number,
  label: string,
  task: () => Promise<void>,
): { stop: () => void } | undefined {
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
  return {
    stop: () => clearInterval(timer),
  };
}

export interface PublishingTickDeps {
  publishingDb: SchemaDatabase;
  publishingDataDir: string;
  adapters: PublishingAdapters;
  storePort?: StoreServiceClient;
  onFirstListingListed?: (event: FirstListingListedEvent) => Promise<void> | void;
  now: Date;
  processPublicationBatchFn?: typeof processPublicationBatch;
  syncDueApiPublicationsFn?: typeof syncDueApiPublications;
  processScheduledFirstListingsFn?: typeof processScheduledFirstListings;
}

/**
 * Runs one cloud publishing scheduler cycle for due OpenAPI publications, status syncs,
 * and scheduled first-listing checks.
 */
export async function tickPublishingScheduler(deps: PublishingTickDeps): Promise<{
  processed: boolean;
  synced: boolean;
  firstListingScanned: boolean;
}> {
  const processFn = deps.processPublicationBatchFn ?? processPublicationBatch;
  const syncFn = deps.syncDueApiPublicationsFn ?? syncDueApiPublications;
  const processed = await processFn(deps.publishingDb, deps.publishingDataDir, deps.adapters, deps.now);
  const synced = await syncFn(
    deps.publishingDb,
    deps.publishingDataDir,
    deps.adapters,
    deps.now,
    deps.storePort?.observeFirstListing,
  );
  let firstListingScanned = false;
  if (deps.storePort?.observeFirstListing && deps.storePort?.applyFirstListing) {
    const browser: FirstListingBrowser = {
      now: () => deps.now,
      review: listingReviewer(deps.publishingDb, deps.publishingDataDir, deps.adapters),
      ...(deps.onFirstListingListed ? { onListed: deps.onFirstListingListed } : {}),
      observeFirstListing: deps.storePort.observeFirstListing,
      applyFirstListing: deps.storePort.applyFirstListing,
    };
    const scanFn = deps.processScheduledFirstListingsFn ?? processScheduledFirstListings;
    firstListingScanned = await scanFn(deps.publishingDb, browser, deps.now);
  }
  return { processed, synced, firstListingScanned };
}

/**
 * Repeatedly executes `step` until it returns `false` or `maxBatches` is reached,
 * allowing queued batches to drain continuously without waiting a full poll interval.
 */
export async function drainBounded(
  step: () => Promise<boolean>,
  maxBatches = DEFAULT_PUBLISHING_DRAFT_MAX_DRAIN_BATCHES,
): Promise<number> {
  let processedBatches = 0;
  for (let i = 0; i < maxBatches; i += 1) {
    const progressed = await step();
    if (!progressed) break;
    processedBatches += 1;
  }
  return processedBatches;
}

export interface PublishingDraftCopyTickDeps {
  publishingDb: SchemaDatabase;
  draftCopyAi: DraftCopyAiBoundary | undefined;
  collectionPort: CollectionServiceConnection | undefined;
  now: Date;
  concurrency?: number;
  maxAttempts?: number;
  draftCopyVision?: DraftCopyVisionBoundary | undefined;
  processDraftCopyJobsFn?: typeof processDraftCopyJobs;
}

export async function tickPublishingDraftCopyScheduler(
  deps: PublishingDraftCopyTickDeps,
): Promise<boolean> {
  const processFn = deps.processDraftCopyJobsFn ?? processDraftCopyJobs;
  return processFn(
    deps.publishingDb,
    deps.draftCopyAi,
    deps.collectionPort,
    deps.now,
    deps.concurrency,
    deps.maxAttempts,
    deps.draftCopyVision,
  );
}

export interface PublishingCategoryTickDeps {
  publishingDb: SchemaDatabase;
  publishingDataDir: string;
  adapters: PublishingAdapters;
  collectionPort: CollectionServiceConnection | undefined;
  now: Date;
  categoryAi?: PlatformDraftAiBoundary | undefined;
  processCategoryResolutionFn?: typeof processCategoryResolution;
}

export async function tickPublishingCategoryScheduler(
  deps: PublishingCategoryTickDeps,
): Promise<boolean> {
  const processFn = deps.processCategoryResolutionFn ?? processCategoryResolution;
  return processFn(
    deps.publishingDb,
    deps.publishingDataDir,
    deps.adapters,
    deps.collectionPort,
    deps.now,
    deps.categoryAi,
  );
}

export interface PublishingMediaTickDeps {
  publishingDb: SchemaDatabase;
  collectionPort: CollectionServiceConnection | undefined;
  publishingDataDir: string;
  now: Date;
  processMediaColorVisionBackfillFn?: typeof processMediaColorVisionBackfill;
  processGeneratedSwatchRefreshFn?: typeof processGeneratedSwatchRefresh;
  processMediaColorBackfillFn?: typeof processMediaColorBackfill;
}

export async function tickPublishingMediaScheduler(
  deps: PublishingMediaTickDeps,
): Promise<boolean> {
  const processVision = deps.processMediaColorVisionBackfillFn ?? processMediaColorVisionBackfill;
  if (
    await processVision(
      deps.publishingDb,
      deps.collectionPort,
      deps.publishingDataDir,
      deps.now,
    )
  ) {
    return true;
  }
  const processSwatch = deps.processGeneratedSwatchRefreshFn ?? processGeneratedSwatchRefresh;
  if (
    await processSwatch(
      deps.publishingDb,
      deps.collectionPort,
      deps.publishingDataDir,
      deps.now,
    )
  ) {
    return true;
  }
  const processColor = deps.processMediaColorBackfillFn ?? processMediaColorBackfill;
  return processColor(
    deps.publishingDb,
    deps.collectionPort,
    deps.publishingDataDir,
    deps.now,
  );
}

export interface PublishingImageGenTickDeps {
  publishingDb: SchemaDatabase;
  imageGenAi: ImageGenAiBoundary | undefined;
  publishingDataDir: string;
  now: Date;
  concurrency?: number;
  maxAttempts?: number;
  processImageGenJobsFn?: typeof processImageGenJobs;
}

export async function tickPublishingImageGenScheduler(
  deps: PublishingImageGenTickDeps,
): Promise<boolean> {
  const processFn = deps.processImageGenJobsFn ?? processImageGenJobs;
  return processFn(
    deps.publishingDb,
    deps.imageGenAi,
    deps.publishingDataDir,
    deps.now,
    deps.concurrency,
    deps.maxAttempts,
  );
}

export interface SettlementOrderSyncTickDeps {
  orderSync: Pick<ReturnType<typeof createOrderSyncController>, "tick">;
}

/**
 * Triggers one settlement official-order and return sync tick.
 */
export async function tickSettlementOrderSyncScheduler(
  deps: SettlementOrderSyncTickDeps,
): Promise<boolean> {
  return deps.orderSync.tick();
}

export interface SettlementProductCatalogSyncTickDeps {
  productCatalogSync: Pick<ReturnType<typeof createProductCatalogSyncController>, "tick">;
}

/**
 * Triggers one settlement full online-product catalog & daily metrics sync tick.
 */
export async function tickSettlementProductCatalogSyncScheduler(
  deps: SettlementProductCatalogSyncTickDeps,
): Promise<boolean> {
  return deps.productCatalogSync.tick();
}

/**
 * Starts cloud background schedulers for auto-selection cron/runner, logistics refresh polling,
 * OpenAPI publishing execution, and publishing draft AI pipelines.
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
  const settlementDb = createSchemaDatabase(dbCtx.pool, "settlement");
  const resolvedMediaDir = options.mediaDir ?? resolve(process.env.MEDIA_DATA_DIR ?? "./data/media");
  const resolvedPublishingDataDir =
    options.publishingDataDir ?? resolve(resolvedMediaDir, "../publishing-data");
  const openApiConfig = createSheinOpenApiConfigFromEnv();
  const sheinOpenApi = openApiConfig ? createSheinOpenApiClient(openApiConfig) : undefined;
  const settlementStoreCommercePort = createInProcessSettlementStoreCommercePort({
    database: storeDb,
    ...(sheinOpenApi ? { sheinOpenApi } : {}),
  });
  const settlementOrderSync = createOrderSyncController(
    settlementDb,
    settlementStoreCommercePort,
    () => new Date(),
  );
  const settlementSelectionPricingPort = createInProcessSelectionPricingPort({
    selectionDb,
    collectionDb,
  });
  const settlementProductCatalogSync = createProductCatalogSyncController(
    settlementDb,
    settlementStoreCommercePort,
    settlementSelectionPricingPort,
    () => new Date(),
  );
  const publishingAdapters = createInProcessCloudPublishingAdapters({
    storeDb,
    ...(sheinOpenApi ? { sheinOpenApi } : {}),
    appDb: dbCtx.db,
    now: () => new Date(),
  });
  const publishingStorePort = createInProcessPublishingStorePort({
    storeDb,
    appDb: dbCtx.db,
    ...(sheinOpenApi ? { sheinOpenApi } : {}),
    now: () => new Date(),
  });

  const selectionCollectionPort = createInProcessSelectionCollectionPort({
    collectionDb,
    appDb: dbCtx.db,
    mediaDir: resolvedMediaDir,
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
  const publishingDraftPollMs = parseNonNegativeInt(
    process.env.PUBLISHING_DRAFT_SCHEDULER_POLL_INTERVAL_MS,
    DEFAULT_PUBLISHING_DRAFT_SCHEDULER_POLL_INTERVAL_MS,
  );
  const settlementOrderSyncPollMs = parseNonNegativeInt(
    process.env.SETTLEMENT_ORDER_SYNC_POLL_INTERVAL_MS,
    DEFAULT_SETTLEMENT_ORDER_SYNC_POLL_INTERVAL_MS,
  );
  const settlementProductCatalogSyncPollMs = parseNonNegativeInt(
    process.env.SETTLEMENT_PRODUCT_CATALOG_SYNC_POLL_INTERVAL_MS,
    DEFAULT_SETTLEMENT_PRODUCT_CATALOG_SYNC_POLL_INTERVAL_MS,
  );

  const publishingCollectionPort = createInProcessPublishingCollectionPort({
    collectionDb,
    mediaDir: resolvedMediaDir,
  });
  const categoryAi = createPlatformDraftAi();
  const draftCopyAi = createDraftCopyAi();
  const draftCopyVision = createDraftCopyVision();
  const draftCopyConfig = readDraftCopyAiConfig();
  const imageGenAi = createImageGenAi();
  const imageGenConfig = readImageGenAiConfig();

  if (publishingDraftPollMs > 0) {
    const startupNow = new Date();
    void (async () => {
      await enqueueMissingMediaColorJobs(publishingDb, startupNow);
      await enqueueMissingMediaColorVisionJobs(publishingDb, startupNow);
      await enqueueMissingCategoryResolutionJobs(publishingDb, startupNow);
      await enqueueMissingDraftCopyJobs(publishingDb, draftCopyAi, startupNow);
    })().catch((error) => {
      console.error("Publishing draft startup backfill failed:", error);
    });
  }

  const shoePort = createInProcessSelectionPublishingPort({
    publishingDb, dataDir: resolvedPublishingDataDir, collectionPort: publishingCollectionPort,
    selectionPort: createInProcessPublishingSelectionPort({selectionDb}), now: () => new Date(),
  });
  const handles = [
    scheduleGuardedInterval(autoSelectionRunnerMs, "Shoe selection drafts", async () => {
      await processProductSelectionPublishing(selectionDb,new Date(),selectionCollectionPort,shoePort,true);
      await syncGeneratedShoes(publishingDb,new Date());
    }),
    scheduleGuardedInterval(autoSelectionCronMs, "Auto-selection cron scheduler", async () => {
      await triggerScheduledAutoSelectionRuns(selectionDb, new Date(), selectionStorePort);
    }),
    createAdaptiveScheduler({
      label: "Auto-selection runner",
      baseMs: autoSelectionRunnerMs,
      maxIdleMs: 60_000,
      topics: ["selection.auto"],
      tick: () => processAutoSelectionRuns(selectionDb, new Date(), selectionCollectionPort),
    }),
    scheduleGuardedInterval(
      logisticsRefreshMs > 0 ? logisticsPollMs : 0,
      "Logistics refresh scheduler",
      async () => {
        await withLogisticsDispatch(logisticsDb, async ({ database, appDb }) => {
          try {
            await checkLogisticsDispatch(database, "refresh");
          } catch (error) {
            if (error instanceof LogisticsRequestError) return;
            throw error;
          }
          await tickLogisticsRefreshScheduler({
            logisticsDb: database,
            appDb,
            refreshIntervalMs: logisticsRefreshMs,
            now: new Date(),
          });
        });
      },
    ),
    scheduleGuardedInterval(
      sheinOpenApi ? settlementOrderSyncPollMs : 0,
      "Settlement order sync scheduler",
      async () => {
        await tickSettlementOrderSyncScheduler({
          orderSync: settlementOrderSync,
        });
      },
    ),
    scheduleGuardedInterval(
      process.env.SETTLEMENT_PRODUCT_TRAFFIC_AT_BJT === "off" ? 0 : 5 * 60_000,
      "Settlement product traffic scheduler",
      async () => {
        await tickProductTraffic(dbCtx.db, settlementStoreCommercePort, new Date());
      },
    ),
    scheduleGuardedInterval(
      sheinOpenApi ? settlementProductCatalogSyncPollMs : 0,
      "Settlement product catalog sync scheduler",
      async () => {
        await tickSettlementProductCatalogSyncScheduler({
          productCatalogSync: settlementProductCatalogSync,
        });
      },
    ),
    createAdaptiveScheduler({
      label: "Publishing OpenAPI scheduler",
      baseMs: sheinOpenApi ? publishingPollMs : 0,
      maxIdleMs: 60_000,
      topics: ["publishing.openapi"],
      tick: async () => {
        const res = await tickPublishingScheduler({
          publishingDb,
          publishingDataDir: resolvedPublishingDataDir,
          adapters: publishingAdapters,
          storePort: publishingStorePort,
          onFirstListingListed: async (event) => {
            await triggerReadOnlyInspectionOnFirstListing({
              appDb: dbCtx.db,
              storeDb,
              storeId: event.storeId,
              spu: event.spu,
              skcNames: event.skcNames,
              now: event.listedAt,
            });
          },
          now: new Date(),
        });
        return res.processed || res.synced || res.firstListingScanned;
      },
    }),
    createAdaptiveScheduler({
      label: "Publishing draft copy scheduler",
      baseMs: publishingDraftPollMs,
      maxIdleMs: 30_000,
      topics: ["publishing.draft"],
      tick: async () =>
        (await drainBounded(() =>
          tickPublishingDraftCopyScheduler({
            publishingDb,
            draftCopyAi,
            collectionPort: publishingCollectionPort,
            now: new Date(),
            ...(draftCopyConfig?.concurrency !== undefined ? { concurrency: draftCopyConfig.concurrency } : {}),
            ...(draftCopyConfig?.maxAttempts !== undefined ? { maxAttempts: draftCopyConfig.maxAttempts } : {}),
            draftCopyVision,
          }),
        )) > 0,
    }),
    createAdaptiveScheduler({
      label: "Publishing category resolution scheduler",
      baseMs: publishingDraftPollMs,
      maxIdleMs: 30_000,
      topics: ["publishing.draft"],
      tick: async () =>
        (await drainBounded(() =>
          tickPublishingCategoryScheduler({
            publishingDb,
            publishingDataDir: resolvedPublishingDataDir,
            adapters: publishingAdapters,
            collectionPort: publishingCollectionPort,
            now: new Date(),
            categoryAi,
          }),
        )) > 0,
    }),
    createAdaptiveScheduler({
      label: "Publishing media backfill scheduler",
      baseMs: publishingDraftPollMs,
      maxIdleMs: 30_000,
      topics: ["publishing.draft"],
      tick: async () =>
        (await drainBounded(() =>
          tickPublishingMediaScheduler({
            publishingDb,
            collectionPort: publishingCollectionPort,
            publishingDataDir: resolvedPublishingDataDir,
            now: new Date(),
          }),
        )) > 0,
    }),
    createAdaptiveScheduler({
      label: "Publishing image gen scheduler",
      baseMs: publishingDraftPollMs,
      maxIdleMs: 30_000,
      topics: ["publishing.draft"],
      tick: async () =>
        (await drainBounded(() =>
          tickPublishingImageGenScheduler({
            publishingDb,
            imageGenAi,
            publishingDataDir: resolvedPublishingDataDir,
            now: new Date(),
            ...(imageGenConfig?.concurrency !== undefined ? { concurrency: imageGenConfig.concurrency } : {}),
            ...(imageGenConfig?.maxAttempts !== undefined ? { maxAttempts: imageGenConfig.maxAttempts } : {}),
          }),
        )) > 0,
    }),
  ].filter((handle): handle is { stop: () => void } => handle !== undefined);

  console.log(
    `Background schedulers started: autoSelectionCron=${autoSelectionCronMs}ms, autoSelectionRunner=${autoSelectionRunnerMs}ms (adaptive), logisticsRefresh=${logisticsRefreshMs}ms (poll ${logisticsPollMs}ms), settlementOrderSync=${sheinOpenApi ? settlementOrderSyncPollMs : 0}ms, settlementProductCatalogSync=${sheinOpenApi ? settlementProductCatalogSyncPollMs : 0}ms, publishing=${sheinOpenApi ? publishingPollMs : 0}ms (adaptive), publishingDraft=${publishingDraftPollMs}ms (adaptive)`,
  );

  return {
    stop: () => {
      for (const handle of handles) {
        handle.stop();
      }
    },
  };
}
