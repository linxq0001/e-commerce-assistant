import { resolve } from "node:path";
import { migrateAsyncLocalService } from "@commerce/service-runtime";
import { migrateCollectionConnections } from "./collection-connections.js";
import { migrateCollectionStore } from "./collection-store.js";
import { collectionServiceDefinition } from "./definition.js";

const dataDir = resolve(
  process.env.COLLECTION_DATA_DIR ?? "../../data/collection-service",
);
await migrateAsyncLocalService(
  collectionServiceDefinition,
  { dataDir },
  async (database) => {
    await migrateCollectionConnections(database);
    await migrateCollectionStore(database);
  },
);
console.info(
  JSON.stringify({
    event: "migration_complete",
    service: collectionServiceDefinition.serviceName,
  }),
);
