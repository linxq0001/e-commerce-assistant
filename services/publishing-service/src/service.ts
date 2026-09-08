import {
  createLocalService,
  type LocalService,
  type LocalServiceOptions,
} from "@commerce/service-runtime";
import { publishingServiceDefinition } from "./definition.js";
import { createPublishingServiceExtension } from "./publishing-routes.js";
import {
  unavailablePublishingAdapters,
  type PublishingAdapters,
} from "./publishing-browser.js";
import type { PublishingAiBoundary } from "./publishing-ai.js";
import type { CollectionServiceConnection } from "./collection-service-import.js";
import { createStoreServiceClient, type StoreServiceClient, type StoreServiceConnection } from "./store-service-client.js";

export interface PublishingServiceOptions extends LocalServiceOptions {
  adapters?: PublishingAdapters;
  now?: () => Date;
  randomInventory?: () => number;
  ai?: PublishingAiBoundary;
  collectionService?: CollectionServiceConnection;
  storeService?: StoreServiceConnection | StoreServiceClient;
}

export function createPublishingService(
  options: PublishingServiceOptions,
): LocalService {
  const storeService = options.storeService
    ? ("createStore" in options.storeService ? options.storeService : createStoreServiceClient(options.storeService))
    : undefined;
  return createLocalService(
    publishingServiceDefinition,
    options,
    createPublishingServiceExtension({
      dataDir: options.dataDir,
      adapters: options.adapters ?? unavailablePublishingAdapters(),
      now: options.now ?? (() => new Date()),
      randomInventory: options.randomInventory ?? (() => 100 + Math.floor(Math.random() * 201)),
      ai: options.ai,
      collectionService: options.collectionService,
      storeService,
    }),
  );
}
