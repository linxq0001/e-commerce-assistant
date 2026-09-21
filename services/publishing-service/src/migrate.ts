import { resolve } from "node:path";
import { migrateLocalService } from "@commerce/service-runtime";
import { publishingServiceDefinition } from "./definition.js";
import { createPublishingServiceExtension } from "./publishing-routes.js";
import { unavailablePublishingAdapters } from "./publishing-browser.js";

const dataDir = resolve(
  process.env.PUBLISHING_DATA_DIR ?? "../../data/publishing-service",
);
migrateLocalService(
  publishingServiceDefinition,
  { dataDir },
  createPublishingServiceExtension({
    dataDir,
    adapters: unavailablePublishingAdapters(),
    now: () => new Date(),
    ai: undefined,
    categoryAi: undefined,
    collectionService: undefined,
    storeService: undefined,
  }),
);
console.info(
  JSON.stringify({
    event: "migration_complete",
    service: publishingServiceDefinition.serviceName,
  }),
);
