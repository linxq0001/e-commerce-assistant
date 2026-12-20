import { randomUUID } from "node:crypto";
import {
  createAsyncLocalWorker,
  openAsyncServiceDatabase,
  type LocalWorker,
  type LocalWorkerOptions,
} from "@commerce/service-runtime";
import { publishingServiceDefinition } from "./definition.js";
import { migrateTargetStores } from "./target-store.js";
import { migratePublishingWorkflow } from "./publishing-migrations.js";
import {
  listingReviewer,
  migratePublicationLifecycle,
  processPublicationBatch,
  syncDueApiPublications,
  recoverInterruptedPublications,
} from "./publication-lifecycle.js";
import {
  unavailablePublishingAdapters,
  type PublishingAdapters,
} from "./publishing-browser.js";
import { migratePublishingAi } from "./publishing-ai.js";
import { migratePublishingOperationLog } from "./publishing-operation-log.js";
import type { CollectionServiceConnection } from "./collection-service-import.js";
import {
  enqueueMissingMediaColorJobs,
  enqueueMissingMediaColorVisionJobs,
  processMediaColorBackfill,
  processMediaColorVisionBackfill,
} from "./media-color-backfill.js";
import {
  enqueueMissingCategoryResolutionJobs,
  processCategoryResolution,
} from "./platform-category-resolution.js";
import { processCategoryCollectionJob } from "./platform-rule-prefetch.js";
import type { PlatformDraftAiBoundary } from "./platform-draft-ai.js";
import { enqueueMissingDraftCopyJobs, processDraftCopyJobs, recoverStaleDraftCopyJobs } from "./draft-copy-job.js";
import { createDraftCopyAi, type DraftCopyAiBoundary } from "./draft-copy-ai.js";
import { createDraftCopyVision, type DraftCopyVisionBoundary } from "./draft-copy-vision.js";
import { readDraftCopyAiConfig } from "./draft-copy-ai-config.js";
import { createImageGenAi, type ImageGenAiBoundary } from "./image-gen-ai.js";
import { readImageGenAiConfig } from "./image-gen-ai-config.js";
import { processImageGenJobs } from "./image-gen-job.js";
import { recoverAwaitingConnectionPublications, syncTargetStoreConnections } from "./store-connection-recovery.js";
import { processScheduledFirstListings, resumeBlockedInitialStock } from "./first-listing-workflow.js";
import type { FirstListingBrowser } from "./first-listing-workflow.js";
import {
  createStoreServiceClient,
  type StoreConnectionRecoveryBoundary,
  type StoreServiceConnection,
} from "./store-service-client.js";

export interface PublishingWorkerOptions extends LocalWorkerOptions {
  adapters?: PublishingAdapters;
  collectionService?: CollectionServiceConnection;
  /** 店铺连接恢复的权威来源；没配置时等待连接的任务不会被自动恢复。 */
  storeService?: StoreServiceConnection | StoreConnectionRecoveryBoundary;
  now?: () => Date;
  pollIntervalMs?: number;
  categoryAi?: PlatformDraftAiBoundary;
  draftCopyAi?: DraftCopyAiBoundary;
  draftCopyVision?: DraftCopyVisionBoundary;
  imageGenAi?: ImageGenAiBoundary;
}

export interface PublishingWorker extends LocalWorker {
  runOnce(): Promise<boolean>;
  runUntilIdle(): Promise<void>;
}

export async function createPublishingWorker(
  options: PublishingWorkerOptions,
): Promise<PublishingWorker> {
  const heartbeat = await createAsyncLocalWorker(publishingServiceDefinition, options);
  const database = await openAsyncServiceDatabase(publishingServiceDefinition, options, async (openedDatabase) => {
    await migrateTargetStores(openedDatabase);
    await migratePublishingWorkflow(openedDatabase);
    await migratePublicationLifecycle(openedDatabase);
    await migratePublishingAi(openedDatabase);
    await migratePublishingOperationLog(openedDatabase);
  });
  await recoverInterruptedPublications(database);
  const adapters = options.adapters ?? unavailablePublishingAdapters();
  const now = options.now ?? (() => new Date());
  // 没注入替身时按环境变量建边界；没有配置就保持未定义，作业会记录可见的失败原因。
  const draftCopyAi = options.draftCopyAi ?? createDraftCopyAi();
  const draftCopyVision = options.draftCopyVision ?? createDraftCopyVision();
  const draftCopyConfig = readDraftCopyAiConfig();
  const draftCopyMaxAttempts = draftCopyConfig?.maxAttempts;
  const draftCopyConcurrency = draftCopyConfig?.concurrency ?? 2;
  const imageGenAi = options.imageGenAi ?? createImageGenAi();
  const imageGenConfig = readImageGenAiConfig();
  const imageGenMaxAttempts = imageGenConfig?.maxAttempts;
  const imageGenConcurrency = imageGenConfig?.concurrency ?? 2;
  const storeService = options.storeService
    ? ("startConnectionRecovery" in options.storeService
      ? options.storeService
      : createStoreServiceClient(options.storeService))
    : undefined;
  const firstListingBrowser = storeService && "observeFirstListing" in storeService && "applyFirstListing" in storeService
    ? storeService as FirstListingBrowser : undefined;
  // 每个 worker 进程一个稳定的 claim owner，便于区分存活工作与被遗弃的工作。
  const claimOwner = `worker-${randomUUID()}`;
  let closed = false;
  const active = new Map<string, Promise<boolean>>();
  const backfillIntervalMs = 5 * 60_000;
  const initialCopyScanAt = now();
  let nextCopyBackfillAt = initialCopyScanAt.getTime() + backfillIntervalMs;
  if (firstListingBrowser) await resumeBlockedInitialStock(database, now());
  await enqueueMissingMediaColorJobs(database, now());
  await enqueueMissingMediaColorVisionJobs(database, now());
  await enqueueMissingCategoryResolutionJobs(database, now());
  await recoverStaleDraftCopyJobs(database, initialCopyScanAt);
  await enqueueMissingDraftCopyJobs(database, draftCopyAi, initialCopyScanAt);

  const lanes: Record<string, (cycleNow: Date) => Promise<boolean>> = {
    publication: async (cycleNow) => {
      const recovered = storeService
        ? await recoverAwaitingConnectionPublications({ database, boundary: storeService, now: cycleNow })
        : false;
      if (storeService) {
        await syncTargetStoreConnections(database, storeService, { onlyDisconnected: true }).catch(() => 0);
      }
      if (await processPublicationBatch(database, options.dataDir, adapters, cycleNow, claimOwner)) return true;
      // 类目采集也占用店铺浏览器，在同一通道内等待发布批次空闲。
      return await processCategoryCollectionJob(database, options.dataDir, adapters, cycleNow) || recovered;
    },
    category: (cycleNow) => processCategoryResolution(
      database, options.dataDir, adapters, options.collectionService, cycleNow, options.categoryAi,
    ),
    copyMaintenance: async (cycleNow) => {
      if (cycleNow.getTime() < nextCopyBackfillAt) return false;
      const recovered = await recoverStaleDraftCopyJobs(database, cycleNow);
      const enqueued = await enqueueMissingDraftCopyJobs(database, draftCopyAi, cycleNow);
      nextCopyBackfillAt = cycleNow.getTime() + backfillIntervalMs;
      return recovered || enqueued;
    },
    images: (cycleNow) => processImageGenJobs(
      database, imageGenAi, options.dataDir, cycleNow, imageGenConcurrency, imageGenMaxAttempts,
    ),
    media: async (cycleNow) => {
      if (await processMediaColorVisionBackfill(
        database, options.collectionService, options.dataDir, cycleNow,
      )) return true;
      return processMediaColorBackfill(database, options.collectionService, options.dataDir, cycleNow);
    },
    sync: (cycleNow) => syncDueApiPublications(
      database, options.dataDir, adapters, cycleNow, firstListingBrowser?.observeFirstListing,
    ),
    firstListings: (cycleNow) => firstListingBrowser
      ? processScheduledFirstListings(database, {
        now, observeFirstListing: firstListingBrowser.observeFirstListing, applyFirstListing: firstListingBrowser.applyFirstListing,
        review: listingReviewer(database, options.dataDir, adapters),
      }, cycleNow)
      : Promise.resolve(false),
  };

  for (let index = 0; index < draftCopyConcurrency; index += 1) {
    lanes[`copy-${index}`] = () => processDraftCopyJobs(
      database, draftCopyAi, options.collectionService, now,
      draftCopyMaxAttempts, draftCopyVision, () => !closed,
    );
  }

  const runOnce = async () => {
    if (closed) return false;
    const cycleNow = now();
    const started: Promise<boolean>[] = [];
    for (const [name, run] of Object.entries(lanes)) {
      if (active.has(name)) continue;
      const task = run(cycleNow).finally(() => { active.delete(name); });
      active.set(name, task);
      started.push(task);
    }
    const results = await Promise.allSettled(started);
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
    }
    return results.some((result) => result.status === "fulfilled" && result.value);
  };
  const polling = options.pollIntervalMs
    ? setInterval(() => void runOnce().catch(() => undefined), options.pollIntervalMs)
    : undefined;
  return {
    runOnce,
    runUntilIdle: async () => { while (await runOnce()) { /* bounded durable work */ } },
    close: async () => {
      if (closed) return;
      closed = true;
      if (polling) clearInterval(polling);
      await Promise.allSettled(active.values());
      await heartbeat.close();
      await database.close();
    },
  };
}
