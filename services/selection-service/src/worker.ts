import { resolve } from "node:path";
import { runWorkerProcess } from "@commerce/service-runtime";
import { createCollectionServiceClient, createPublishingServiceClient } from "./collection-service-client.js";
import { selectionServiceDefinition } from "./definition.js";
import { createStoreServiceClient } from "./store-service-client.js";
import { createSelectionWorker } from "./worker-runtime.js";

const collectionToken = process.env.COLLECTION_SERVICE_TOKEN;
const publishingToken = process.env.PUBLISHING_SERVICE_TOKEN;
if (!collectionToken || !publishingToken) {
  throw new Error("COLLECTION_SERVICE_TOKEN and PUBLISHING_SERVICE_TOKEN are required.");
}
const storeToken = process.env.STORE_SERVICE_TOKEN;
const storeService = storeToken
  ? createStoreServiceClient({
      baseUrl: process.env.STORE_SERVICE_URL ?? "http://127.0.0.1:4104",
      token: storeToken,
    })
  : undefined;

const worker = await createSelectionWorker({
  dataDir: resolve(process.env.SELECTION_DATA_DIR ?? "../../data/selection-service"),
  collectionService: createCollectionServiceClient({
    baseUrl: process.env.COLLECTION_SERVICE_URL ?? "http://127.0.0.1:4101",
    token: collectionToken,
  }),
  publishingService: createPublishingServiceClient({
    baseUrl: process.env.PUBLISHING_SERVICE_URL ?? "http://127.0.0.1:4102",
    token: publishingToken,
  }),
  ...(storeService ? { storeService } : {}),
  pollIntervalMs: 500,
});

await runWorkerProcess(selectionServiceDefinition.serviceName, worker);
