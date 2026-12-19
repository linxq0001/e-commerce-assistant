import {
  createAsyncLocalWorker,
  openAsyncServiceDatabase,
  type LocalWorker,
  type LocalWorkerOptions,
} from "@commerce/service-runtime";
import type { CollectionServiceClient, PublishingServiceClient } from "./collection-service-client.js";
import { selectionServiceDefinition } from "./definition.js";
import { processAutoSelectionRuns } from "./auto-selection-runner.js";
import { triggerScheduledAutoSelectionRuns } from "./auto-selection-store.js";
import type { SelectionVlmReviewer } from "./auto-selection-vlm.js";
import { migrateProductSelections, processProductSelectionPublishing } from "./product-selection.js";
import { processRadarAutomationTick } from "./radar/radar-automation.js";
import type { StoreServiceClient } from "./store-service-client.js";

export interface SelectionWorkerOptions extends LocalWorkerOptions {
  collectionService: CollectionServiceClient;
  publishingService: PublishingServiceClient;
  storeService?: StoreServiceClient;
  now?: () => Date;
  pollIntervalMs?: number;
  autoSelectionThrottleMs?: number;
  vlmReviewer?: SelectionVlmReviewer | null;
}

export interface SelectionWorker extends LocalWorker {
  runOnce(): Promise<boolean>;
  runUntilIdle(): Promise<void>;
}

export async function createSelectionWorker(options: SelectionWorkerOptions): Promise<SelectionWorker> {
  const heartbeat = await createAsyncLocalWorker(selectionServiceDefinition, options);
  const database = await openAsyncServiceDatabase(
    selectionServiceDefinition,
    options,
    migrateProductSelections,
  );
  const now = options.now ?? (() => new Date());
  let closed = false;
  let running = false;
  const runOnce = async () => {
    if (closed || running) return false;
    running = true;
    try {
      const currentNow = now();
      const publishingAdvanced = await processProductSelectionPublishing(
        database,
        currentNow,
        options.collectionService,
        options.publishingService,
      );
      const scheduledSpawned = await triggerScheduledAutoSelectionRuns(
        database,
        currentNow,
        options.storeService,
      );
      const radarAdvanced = await processRadarAutomationTick(database, currentNow, {
        collectionService: options.collectionService,
        ...(options.storeService ? { storeService: options.storeService } : {}),
      });
      const autoSelectionAdvanced = await processAutoSelectionRuns(
        database,
        currentNow,
        options.collectionService,
        {
          ...(options.autoSelectionThrottleMs !== undefined
            ? { throttleMs: options.autoSelectionThrottleMs }
            : {}),
          ...(options.vlmReviewer !== undefined ? { vlmReviewer: options.vlmReviewer } : {}),
        },
      );
      return publishingAdvanced || scheduledSpawned > 0 || radarAdvanced || autoSelectionAdvanced;
    } finally {
      running = false;
    }
  };
  const polling = options.pollIntervalMs
    ? setInterval(() => void runOnce().catch(() => undefined), options.pollIntervalMs)
    : undefined;
  polling?.unref?.();
  return {
    runOnce,
    runUntilIdle: async () => { while (await runOnce()) { /* durable state advances one record at a time */ } },
    close: async () => {
      if (closed) return;
      closed = true;
      if (polling) clearInterval(polling);
      await heartbeat.close();
      await database.close();
    },
  };
}
