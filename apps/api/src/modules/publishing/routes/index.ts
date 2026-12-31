import { Hono } from "hono";
import type { AppDatabase } from "../../../db/pool.js";
import type { SchemaDatabase } from "../../../db/schema-db.js";
import type { CollectionServiceConnection } from "../collection-service-import.js";
import type { PlatformDraftAiBoundary } from "../platform-draft-ai.js";
import type { PublishingAiBoundary } from "../publishing-ai.js";
import type { PublishingAdapters } from "../publishing-browser.js";
import type { SelectionServiceConnection } from "../selection-service-client.js";
import type { FirstListingListedEvent } from "../first-listing-workflow.js";
import type { StoreServiceClient } from "../store-service-client.js";
import { createPublishingAdminRoutes } from "./admin.js";
import { createPublishingDraftRoutes } from "./drafts.js";
import { createPublishingFirstListingRoutes } from "./first-listing.js";
import { createPublishingPublicationRoutes } from "./publications.js";

export interface PublishingRoutesOptions {
  database: SchemaDatabase;
  appDb: AppDatabase;
  dataDir: string;
  adapters: PublishingAdapters;
  collectionPort?: CollectionServiceConnection;
  selectionPort?: SelectionServiceConnection;
  storePort?: StoreServiceClient;
  onFirstListingListed?: (event: FirstListingListedEvent) => Promise<void> | void;
  ai?: PublishingAiBoundary;
  categoryAi?: PlatformDraftAiBoundary;
  imageGenConfigured?: boolean;
  batchPublishExecuteInline?: boolean;
  now?: () => Date;
}

export function createPublishingRoutes(options: PublishingRoutesOptions) {
  const now = options.now ?? (() => new Date());
  return new Hono()
    .route(
      "/",
      createPublishingFirstListingRoutes({
        database: options.database,
        dataDir: options.dataDir,
        adapters: options.adapters,
        ...(options.storePort ? { storePort: options.storePort } : {}),
        ...(options.onFirstListingListed ? { onFirstListingListed: options.onFirstListingListed } : {}),
        now,
      }),
    )
    .route(
      "/",
      createPublishingAdminRoutes({
        database: options.database,
        dataDir: options.dataDir,
        adapters: options.adapters,
        ...(options.storePort ? { storePort: options.storePort } : {}),
        now,
      }),
    )
    .route(
      "/",
      createPublishingDraftRoutes({
        database: options.database,
        appDb: options.appDb,
        dataDir: options.dataDir,
        adapters: options.adapters,
        ...(options.collectionPort ? { collectionPort: options.collectionPort } : {}),
        ...(options.selectionPort ? { selectionPort: options.selectionPort } : {}),
        ...(options.storePort ? { storePort: options.storePort } : {}),
        ...(options.ai ? { ai: options.ai } : {}),
        ...(options.categoryAi ? { categoryAi: options.categoryAi } : {}),
        ...(options.imageGenConfigured !== undefined
          ? { imageGenConfigured: options.imageGenConfigured }
          : {}),
        ...(options.batchPublishExecuteInline !== undefined
          ? { batchPublishExecuteInline: options.batchPublishExecuteInline }
          : {}),
        now,
      }),
    )
    .route(
      "/",
      createPublishingPublicationRoutes({
        database: options.database,
        dataDir: options.dataDir,
        adapters: options.adapters,
        ...(options.storePort ? { storePort: options.storePort } : {}),
        now,
      }),
    );
}
