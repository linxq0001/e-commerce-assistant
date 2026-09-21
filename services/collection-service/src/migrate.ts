import { resolve } from "node:path";
import { migrateLocalService } from "@commerce/service-runtime";
import {
  createCloakBrowserSessionBoundary,
} from "./browser-session.js";
import { createCollectionServiceExtension } from "./collection-routes.js";
import { collectionServiceDefinition } from "./definition.js";
import { createSourceAdapters } from "./source-adapters.js";

const dataDir = resolve(
  process.env.COLLECTION_DATA_DIR ?? "../../data/collection-service",
);
migrateLocalService(
  collectionServiceDefinition,
  { dataDir },
  createCollectionServiceExtension({
    dataDir,
    browserSessions: createCloakBrowserSessionBoundary(),
    adapters: createSourceAdapters(),
    now: () => new Date(),
  }),
);
console.info(
  JSON.stringify({
    event: "migration_complete",
    service: collectionServiceDefinition.serviceName,
  }),
);
