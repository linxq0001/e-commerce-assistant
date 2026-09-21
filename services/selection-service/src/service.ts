import { createLocalService, type LocalService, type LocalServiceOptions } from "@commerce/service-runtime";
import { createCollectionServiceClient, type CollectionServiceClient, type CollectionServiceConnection, type PublishingServiceClient, type PublishingServiceConnection, createPublishingServiceClient } from "./collection-service-client.js";
import { selectionServiceDefinition } from "./definition.js";
import { createSelectionServiceExtension } from "./selection-routes.js";

export interface SelectionServiceOptions extends LocalServiceOptions {
  collectionService: CollectionServiceConnection | CollectionServiceClient;
  publishingService?: PublishingServiceConnection | PublishingServiceClient;
  now?: () => Date;
}

export function createSelectionService(options: SelectionServiceOptions): LocalService {
  const collectionService = "createBatch" in options.collectionService
    ? options.collectionService
    : createCollectionServiceClient(options.collectionService);
  const publishingService = options.publishingService
    ? ("claimPublishingDraft" in options.publishingService
      ? options.publishingService
      : createPublishingServiceClient(options.publishingService))
    : undefined;
  return createLocalService(selectionServiceDefinition, options, createSelectionServiceExtension({
    dataDir: options.dataDir,
    now: options.now ?? (() => new Date()),
    collectionService,
    ...(publishingService ? { publishingService } : {}),
  }));
}
