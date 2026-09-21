import { resolve } from "node:path";
import { parseServicePort, runHttpServiceProcess } from "@commerce/service-runtime";
import { createCollectionServiceClient, createPublishingServiceClient } from "./collection-service-client.js";
import { selectionServiceDefinition } from "./definition.js";
import { createSelectionService } from "./service.js";

const token = process.env.SELECTION_SERVICE_TOKEN;
const collectionToken = process.env.COLLECTION_SERVICE_TOKEN;
const publishingToken = process.env.PUBLISHING_SERVICE_TOKEN;
if (!token) throw new Error("SELECTION_SERVICE_TOKEN is required.");
if (!collectionToken) throw new Error("COLLECTION_SERVICE_TOKEN is required.");

const service = createSelectionService({
  dataDir: resolve(process.env.SELECTION_DATA_DIR ?? "../../data/selection-service"),
  token,
  collectionService: createCollectionServiceClient({
    baseUrl: process.env.COLLECTION_SERVICE_URL ?? "http://127.0.0.1:4101",
    token: collectionToken,
  }),
  ...(publishingToken ? {
    publishingService: createPublishingServiceClient({
      baseUrl: process.env.PUBLISHING_SERVICE_URL ?? "http://127.0.0.1:4102",
      token: publishingToken,
    }),
  } : {}),
});

await runHttpServiceProcess(selectionServiceDefinition.serviceName, service, {
  host: "127.0.0.1",
  port: parseServicePort(process.env.SELECTION_SERVICE_PORT, 4_103),
});
