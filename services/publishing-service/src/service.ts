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
import type { PlatformDraftAiBoundary } from "./platform-draft-ai.js";
import type { CollectionServiceConnection } from "./collection-service-import.js";
import { createStoreServiceClient, type StoreServiceClient, type StoreServiceConnection } from "./store-service-client.js";

export interface PublishingServiceOptions extends LocalServiceOptions {
  adapters?: PublishingAdapters;
  now?: () => Date;
  ai?: PublishingAiBoundary;
  categoryAi?: PlatformDraftAiBoundary;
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
      ai: options.ai,
      categoryAi: options.categoryAi,
      collectionService: options.collectionService,
      storeService,
    }),
  );
}
