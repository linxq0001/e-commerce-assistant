import { resolve } from "node:path";
import { migrateAsyncLocalService } from "@commerce/service-runtime";
import { publishingServiceDefinition } from "./definition.js";
import { createPublishingServiceExtension } from "./publishing-routes.js";
import { unavailablePublishingAdapters } from "./publishing-browser.js";

const dataDir = resolve(
  process.env.PUBLISHING_DATA_DIR ?? "../../data/publishing-service",
);
const extension = createPublishingServiceExtension({
  dataDir,
  adapters: unavailablePublishingAdapters(),
  now: () => new Date(),
  ai: undefined,
  categoryAi: undefined,
  collectionService: undefined,
  storeService: undefined,
});
await migrateAsyncLocalService(
  publishingServiceDefinition,
  { dataDir },
  extension.migrateDatabase,
);
console.info(
  JSON.stringify({
    event: "migration_complete",
    service: publishingServiceDefinition.serviceName,
  }),
);
