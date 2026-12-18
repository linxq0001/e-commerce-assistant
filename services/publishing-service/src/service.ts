import {
  createAsyncLocalService,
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
import type { SelectionServiceConnection } from "./selection-service-client.js";
import { createStoreServiceClient, type StoreServiceClient, type StoreServiceConnection } from "./store-service-client.js";

export interface PublishingServiceOptions extends LocalServiceOptions {
  adapters?: PublishingAdapters;
  now?: () => Date;
  ai?: PublishingAiBoundary;
  categoryAi?: PlatformDraftAiBoundary;
  collectionService?: CollectionServiceConnection;
  selectionService?: SelectionServiceConnection;
  storeService?: StoreServiceConnection | StoreServiceClient;
  imageGenConfigured?: boolean;
}

export async function createPublishingService(
  options: PublishingServiceOptions,
): Promise<LocalService> {
  const storeService = options.storeService
    ? ("createStore" in options.storeService ? options.storeService : createStoreServiceClient(options.storeService))
    : undefined;
  return createAsyncLocalService(
    publishingServiceDefinition,
    options,
    createPublishingServiceExtension({
      dataDir: options.dataDir,
      adapters: options.adapters ?? unavailablePublishingAdapters(),
      now: options.now ?? (() => new Date()),
      ai: options.ai,
      categoryAi: options.categoryAi,
      collectionService: options.collectionService,
      selectionService: options.selectionService,
      storeService,
      imageGenConfigured: options.imageGenConfigured,
    }),
  );
}
