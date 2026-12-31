import type { SchemaDatabase } from "../db/schema-db.js";
import type { MiaoshouOpenApiConfig } from "../modules/logistics/miaoshou-openapi.js";
import type { CollectionServiceConnection } from "../modules/publishing/collection-service-import.js";
import type { PublishingAdapters } from "../modules/publishing/publishing-browser.js";
import type { SelectionServiceConnection } from "../modules/publishing/selection-service-client.js";
import type { StoreServiceClient } from "../modules/publishing/store-service-client.js";
import type {
  SelectionCollectionPort,
  SelectionStorePort,
  SettlementFeedbackPort,
} from "../modules/selection/ports.js";
import type { SheinOpenApiClient } from "../modules/store/openapi/types.js";
import type { WorkerDomainDatabases } from "./result-handlers.js";

export interface WorkerRoutesOptions extends WorkerDomainDatabases {
  mediaDir?: string;
  selectionDb?: SchemaDatabase;
  marketingDb?: SchemaDatabase;
  sheinOpenApi?: SheinOpenApiClient;
  selectionCollectionPort?: SelectionCollectionPort;
  selectionStorePort?: SelectionStorePort;
  selectionSettlementFeedbackPort?: SettlementFeedbackPort;
  logisticsExportDir?: string;
  miaoshouOpenApiConfig?: MiaoshouOpenApiConfig;
  publishingDataDir?: string;
  publishingAdapters?: PublishingAdapters;
  publishingCollectionPort?: CollectionServiceConnection;
  publishingSelectionPort?: SelectionServiceConnection;
  publishingStorePort?: StoreServiceClient;
  now?: () => Date;
}
