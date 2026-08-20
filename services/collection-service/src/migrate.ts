import { resolve } from "node:path";
import { migrateLocalService } from "@commerce/service-runtime";
import { collectionServiceDefinition } from "./definition.js";

const dataDir = resolve(
  process.env.COLLECTION_DATA_DIR ?? "../../data/collection-service",
);
migrateLocalService(collectionServiceDefinition, { dataDir });
console.info(
  JSON.stringify({
    event: "migration_complete",
    service: collectionServiceDefinition.serviceName,
  }),
);
