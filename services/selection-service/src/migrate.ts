import { resolve } from "node:path";
import { migrateLocalService } from "@commerce/service-runtime";
import { selectionServiceDefinition } from "./definition.js";
import { createSelectionServiceExtension } from "./selection-routes.js";
import { createCollectionServiceClient } from "./collection-service-client.js";

const dataDir = resolve(process.env.SELECTION_DATA_DIR ?? "../../data/selection-service");
migrateLocalService(selectionServiceDefinition, { dataDir }, createSelectionServiceExtension({
  dataDir,
  now: () => new Date(),
  collectionService: createCollectionServiceClient({
    baseUrl: process.env.COLLECTION_SERVICE_URL ?? "http://127.0.0.1:4101",
    token: process.env.COLLECTION_SERVICE_TOKEN ?? "",
  }),
}));
console.info(JSON.stringify({ event: "migration_complete", service: selectionServiceDefinition.serviceName }));
