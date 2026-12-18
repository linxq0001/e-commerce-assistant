import { createAsyncLocalService, type LocalService, type LocalServiceOptions } from "@commerce/service-runtime";
import { createCollectionServiceClient, type CollectionServiceClient, type CollectionServiceConnection, type PublishingServiceClient, type PublishingServiceConnection, createPublishingServiceClient } from "./collection-service-client.js";
import { createStoreServiceClient, type StoreServiceClient, type StoreServiceConnection } from "./store-service-client.js";
import { createSettlementFeedbackClient, type SettlementFeedbackClient, type SettlementServiceConnection } from "./radar/feedback/settlement-feedback-client.js";
import { selectionServiceDefinition } from "./definition.js";
import { createSelectionServiceExtension } from "./selection-routes.js";

export interface SelectionServiceOptions extends LocalServiceOptions {
  collectionService: CollectionServiceConnection | CollectionServiceClient;
  publishingService?: PublishingServiceConnection | PublishingServiceClient;
  storeService?: StoreServiceConnection | StoreServiceClient;
  settlementService?: SettlementServiceConnection | SettlementFeedbackClient;
  now?: () => Date;
}

export async function createSelectionService(options: SelectionServiceOptions): Promise<LocalService> {
  const collectionService = "createBatch" in options.collectionService
    ? options.collectionService
    : createCollectionServiceClient(options.collectionService);
  const publishingService = options.publishingService
    ? ("claimPublishingDraft" in options.publishingService
      ? options.publishingService
      : createPublishingServiceClient(options.publishingService))
    : undefined;
  const storeService = options.storeService
    ? ("fetchSheinMarketKeywords" in options.storeService
      ? options.storeService
      : createStoreServiceClient(options.storeService))
    : undefined;
  const settlementService = options.settlementService
    ? ("fetchOrderProfits" in options.settlementService
      ? options.settlementService
      : createSettlementFeedbackClient(options.settlementService))
    : undefined;
  return await createAsyncLocalService(selectionServiceDefinition, options, createSelectionServiceExtension({
    dataDir: options.dataDir,
    now: options.now ?? (() => new Date()),
    collectionService,
    ...(publishingService ? { publishingService } : {}),
    ...(storeService ? { storeService } : {}),
    ...(settlementService ? { settlementService } : {}),
  }));
}
