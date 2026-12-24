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
import type { SelectionServiceConnection } from "./selection-service-client.js";
import type { CollectionServiceConnection } from "./collection-service-import.js";
import {
  enqueueMissingMediaColorJobs,
  enqueueMissingMediaColorVisionJobs,
  processGeneratedSwatchRefresh,
  processMediaColorBackfill,
  processMediaColorVisionBackfill,
} from "./media-color-backfill.js";
import {
  enqueueMissingCategoryResolutionJobs,
  processCategoryResolution,
} from "./platform-category-resolution.js";
import { processCategoryCollectionJob } from "./platform-rule-prefetch.js";
import type { PlatformDraftAiBoundary } from "./platform-draft-ai.js";
import { queueAutoReviewedSheinDrafts } from "./platform-draft-publication.js";
import { enqueueMissingDraftCopyJobs, processDraftCopyJobs } from "./draft-copy-job.js";
import { createDraftCopyAi, type DraftCopyAiBoundary } from "./draft-copy-ai.js";
import { createDraftCopyVision, type DraftCopyVisionBoundary } from "./draft-copy-vision.js";
import { readDraftCopyAiConfig } from "./draft-copy-ai-config.js";
import { createImageGenAi, type ImageGenAiBoundary } from "./image-gen-ai.js";
import { readImageGenAiConfig } from "./image-gen-ai-config.js";
import { processImageGenJobs } from "./image-gen-job.js";
import { recoverAwaitingConnectionPublications, syncTargetStoreConnections } from "./store-connection-recovery.js";
import {
  processScheduledFirstListings,
  resumeBlockedInitialStock,
  scheduleManualRecolorReviews,
} from "./first-listing-workflow.js";
import type { FirstListingBrowser } from "./first-listing-workflow.js";
import { processCloudPublishingJobs } from "./cloud-job-consumer.js";
import {
  createStoreServiceClient,
  type StoreConnectionRecoveryBoundary,
  type StoreServiceClient,
  type StoreServiceConnection,
} from "./store-service-client.js";

export interface PublishingWorkerOptions extends LocalWorkerOptions {
  adapters?: PublishingAdapters;
  collectionService?: CollectionServiceConnection;
  selectionService?: SelectionServiceConnection;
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
  const draftCopyConcurrency = draftCopyConfig?.concurrency ?? 5;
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
  let running = false;
  if (firstListingBrowser) await resumeBlockedInitialStock(database, now());
  if (firstListingBrowser) await scheduleManualRecolorReviews(database, now());
  await enqueueMissingMediaColorJobs(database, now());
  await enqueueMissingMediaColorVisionJobs(database, now());
  await enqueueMissingCategoryResolutionJobs(database, now());
  await enqueueMissingDraftCopyJobs(database, draftCopyAi, now());
  const runOnce = async () => {
    if (closed || running) return false;
    running = true;
    try {
      const cycleNow = now();
      // 连接恢复是业务关键路径：先让店铺服务确认登录并把原任务放回队列，
      // 同一周期里的领取才能立刻从保留的当前步骤继续。
      const recovered = storeService
        ? await recoverAwaitingConnectionPublications({
          database, boundary: storeService, now: cycleNow,
        })
        : false;
      if (storeService) {
        await syncTargetStoreConnections(database, storeService, { onlyDisconnected: true })
          .catch(() => 0);
      }
      const cloudBatchQueued = await processCloudPublishingJobs(database, {
        dataDir: options.dataDir,
        adapters,
        now: cycleNow,
        ...(options.collectionService ? { collectionService: options.collectionService } : {}),
        ...(options.selectionService ? { selectionService: options.selectionService } : {}),
        ...(storeService && "createStore" in storeService ? { storeService: storeService as StoreServiceClient } : {}),
      });
      // 发布批次是长浏览器步骤；类目识别、文案、生图和图片分色互相独立且不占用店铺浏览器，
      // 全部并行推进，避免慢文案作业阻塞快速的类目识别与属性自动填充。
      const publication = processPublicationBatch(
        database, options.dataDir, adapters, cycleNow, claimOwner, now,
      );
      const categoryTask = processCategoryResolution(
        database, options.dataDir, adapters, options.collectionService, cycleNow, options.categoryAi,
      );
      const copyTask = processDraftCopyJobs(
        database, draftCopyAi, options.collectionService, cycleNow,
        draftCopyConcurrency, draftCopyMaxAttempts, draftCopyVision,
      );
      const imageGenTask = processImageGenJobs(
        database, imageGenAi, options.dataDir, cycleNow,
        imageGenConcurrency, imageGenMaxAttempts,
      );
      const mediaBackfillTask = (async () => {
        if (await processMediaColorVisionBackfill(
          database, options.collectionService, options.dataDir, cycleNow,
        )) return true;
        if (await processGeneratedSwatchRefresh(
          database, options.collectionService, options.dataDir, cycleNow,
        )) return true;
        return processMediaColorBackfill(database, options.collectionService, options.dataDir, cycleNow);
      })();
      const syncTask = syncDueApiPublications(database, options.dataDir, adapters, cycleNow, firstListingBrowser?.observeFirstListing);
      const firstListingsTask = firstListingBrowser
        ? processScheduledFirstListings(database, {
          now, observeFirstListing: firstListingBrowser.observeFirstListing, applyFirstListing: firstListingBrowser.applyFirstListing,
          review: listingReviewer(database, options.dataDir, adapters),
        }, cycleNow)
        : Promise.resolve(false);
      const [published, categoryProgressed, copyProgressed, imageGenProgressed, mediaProgressed, synced, firstListingsProgressed] = await Promise.all([
        publication,
        categoryTask,
        copyTask,
        imageGenTask,
        mediaBackfillTask,
        syncTask,
        firstListingsTask,
      ]);
      const backgroundProgressed = categoryProgressed || copyProgressed || imageGenProgressed || mediaProgressed;
      const autoQueued = await queueAutoReviewedSheinDrafts(
        database, options.dataDir, adapters, options.collectionService, cycleNow,
        {
          selectionService: options.selectionService,
          storeService: storeService && "createStore" in storeService ? storeService as StoreServiceClient : undefined,
        },
      );
      if (cloudBatchQueued || published || backgroundProgressed || synced || firstListingsProgressed || autoQueued) return true;
      // 采集作业只由 Settings 页显式排队，启动时不会自动生成；它要用店铺浏览器，所以只在发布空闲时运行。
      if (await processCategoryCollectionJob(database, options.dataDir, adapters, cycleNow, storeService)) return true;
      return recovered;
    } finally { running = false; }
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
      await heartbeat.close();
      await database.close();
    },
  };
}
