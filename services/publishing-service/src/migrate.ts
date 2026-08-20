import { resolve } from "node:path";
import { migrateLocalService } from "@commerce/service-runtime";
import { publishingServiceDefinition } from "./definition.js";
import { createPublishingServiceExtension } from "./publishing-routes.js";

const dataDir = resolve(
  process.env.PUBLISHING_DATA_DIR ?? "../../data/publishing-service",
);
migrateLocalService(
  publishingServiceDefinition,
  { dataDir },
  createPublishingServiceExtension(dataDir),
);
console.info(
  JSON.stringify({
    event: "migration_complete",
    service: publishingServiceDefinition.serviceName,
  }),
);
