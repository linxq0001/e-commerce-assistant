import { resolve } from "node:path";
import { runWorkerProcess } from "@commerce/service-runtime";
import { publishingServiceDefinition } from "./definition.js";
import { createPublishingWorker } from "./worker-runtime.js";
import { createProductionPublishingAdapters } from "./shein-publishing-adapter.js";
import { createPlatformDraftAi } from "./platform-draft-ai.js";

const categoryAi = createPlatformDraftAi();
const storeService = process.env.STORE_SERVICE_URL && process.env.STORE_SERVICE_TOKEN
  ? { baseUrl: process.env.STORE_SERVICE_URL, token: process.env.STORE_SERVICE_TOKEN }
  : undefined;
const worker = await createPublishingWorker({
  dataDir: resolve(
    process.env.PUBLISHING_DATA_DIR ?? "../../data/publishing-service",
  ),
  adapters: createProductionPublishingAdapters(
    storeService,
  ),
  ...(storeService ? { storeService } : {}),
  ...(process.env.COLLECTION_SERVICE_URL && process.env.COLLECTION_SERVICE_TOKEN
    ? {
        collectionService: {
          baseUrl: process.env.COLLECTION_SERVICE_URL,
          token: process.env.COLLECTION_SERVICE_TOKEN,
        },
      }
    : {}),
  ...(process.env.SELECTION_SERVICE_URL && process.env.SELECTION_SERVICE_TOKEN
    ? {
        selectionService: {
          baseUrl: process.env.SELECTION_SERVICE_URL,
          token: process.env.SELECTION_SERVICE_TOKEN,
        },
      }
    : {}),
  pollIntervalMs: 500,
  ...(categoryAi ? { categoryAi } : {}),
});

await runWorkerProcess(publishingServiceDefinition.serviceName, worker);
