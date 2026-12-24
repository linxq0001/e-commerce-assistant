import { resolve } from "node:path";
import { parseServicePort, runHttpServiceProcess } from "@commerce/service-runtime";
import { createCollectionServiceClient, createPublishingServiceClient } from "./collection-service-client.js";
import { createStoreServiceClient } from "./store-service-client.js";
import { createSettlementFeedbackClient } from "./radar/feedback/settlement-feedback-client.js";
import { selectionServiceDefinition } from "./definition.js";
import { createSelectionService } from "./service.js";

const token = process.env.SELECTION_SERVICE_TOKEN;
const collectionToken = process.env.COLLECTION_SERVICE_TOKEN;
const publishingToken = process.env.PUBLISHING_SERVICE_TOKEN;
const storeToken = process.env.STORE_SERVICE_TOKEN;
const settlementToken = process.env.SETTLEMENT_SERVICE_TOKEN;
if (!token) throw new Error("SELECTION_SERVICE_TOKEN is required.");
if (!collectionToken) throw new Error("COLLECTION_SERVICE_TOKEN is required.");

const service = await createSelectionService({
  dataDir: resolve(process.env.SELECTION_DATA_DIR ?? "../../data/selection-service"),
  token,
  collectionService: createCollectionServiceClient({
    baseUrl: process.env.COLLECTION_SERVICE_URL ?? "http://127.0.0.1:4101",
    token: collectionToken,
    ...(process.env.COLLECTION_BATCH_LOOKUP_URL?.trim()
      ? { batchLookupBaseUrl: process.env.COLLECTION_BATCH_LOOKUP_URL.trim() }
      : {}),
  }),
  ...(publishingToken ? {
    publishingService: createPublishingServiceClient({
      baseUrl: process.env.PUBLISHING_SERVICE_URL ?? "http://127.0.0.1:4102",
      token: publishingToken,
    }),
  } : {}),
  ...(storeToken ? {
    storeService: createStoreServiceClient({
      baseUrl: process.env.STORE_SERVICE_URL ?? "http://127.0.0.1:4104",
      token: storeToken,
      ...(process.env.SHEIN_OPENAPI_SERVICE_URL?.trim()
        ? { openApiBaseUrl: process.env.SHEIN_OPENAPI_SERVICE_URL.trim() }
        : {}),
      ...(process.env.INTERNAL_API_TOKEN?.trim()
        ? { internalToken: process.env.INTERNAL_API_TOKEN.trim() }
        : {}),
    }),
  } : {}),
  ...(settlementToken ? {
    settlementService: createSettlementFeedbackClient({
      baseUrl: process.env.SETTLEMENT_SERVICE_URL ?? "http://127.0.0.1:4105",
      token: settlementToken,
    }),
  } : {}),
});

await runHttpServiceProcess(selectionServiceDefinition.serviceName, service, {
  host: "127.0.0.1",
  port: parseServicePort(process.env.SELECTION_SERVICE_PORT, 4_103),
});
