import {
  createLocalWorker,
  openServiceDatabase,
  type LocalWorker,
  type LocalWorkerOptions,
} from "@commerce/service-runtime";
import type { CollectionServiceClient, PublishingServiceClient } from "./collection-service-client.js";
import { selectionServiceDefinition } from "./definition.js";
import { migrateProductSelections, processProductSelectionPublishing } from "./product-selection.js";

export interface SelectionWorkerOptions extends LocalWorkerOptions {
  collectionService: CollectionServiceClient;
  publishingService: PublishingServiceClient;
  now?: () => Date;
  pollIntervalMs?: number;
}

export interface SelectionWorker extends LocalWorker {
  runOnce(): Promise<boolean>;
  runUntilIdle(): Promise<void>;
}

export function createSelectionWorker(options: SelectionWorkerOptions): SelectionWorker {
  const heartbeat = createLocalWorker(selectionServiceDefinition, options);
  const database = openServiceDatabase(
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
      return await processProductSelectionPublishing(
        database,
        now(),
        options.collectionService,
        options.publishingService,
      );
    } finally {
      running = false;
    }
  };
  const polling = options.pollIntervalMs
    ? setInterval(() => void runOnce().catch(() => undefined), options.pollIntervalMs)
    : undefined;
  return {
    runOnce,
    runUntilIdle: async () => { while (await runOnce()) { /* durable state advances one record at a time */ } },
    close: () => {
      if (closed) return;
      closed = true;
      if (polling) clearInterval(polling);
      heartbeat.close();
      database.close();
    },
  };
}
