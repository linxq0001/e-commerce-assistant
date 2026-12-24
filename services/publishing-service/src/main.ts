import { resolve } from "node:path";
import {
  parseServicePort,
  runHttpServiceProcess,
} from "@commerce/service-runtime";
import { publishingServiceDefinition } from "./definition.js";
import { createPublishingService } from "./service.js";
import { createProductionPublishingAdapters } from "./shein-publishing-adapter.js";
import { createPlatformDraftAi } from "./platform-draft-ai.js";

const token = process.env.PUBLISHING_SERVICE_TOKEN;
if (!token) {
  throw new Error("PUBLISHING_SERVICE_TOKEN is required.");
}

const storeService = process.env.STORE_SERVICE_URL && process.env.STORE_SERVICE_TOKEN
  ? {
      baseUrl: process.env.STORE_SERVICE_URL,
      token: process.env.STORE_SERVICE_TOKEN,
      ...(process.env.SHEIN_OPENAPI_SERVICE_URL?.trim()
        ? { openApiBaseUrl: process.env.SHEIN_OPENAPI_SERVICE_URL.trim() }
        : {}),
      ...(process.env.INTERNAL_API_TOKEN?.trim()
        ? { internalToken: process.env.INTERNAL_API_TOKEN.trim() }
        : {}),
    }
  : undefined;
const categoryAi = createPlatformDraftAi();

const service = await createPublishingService({
  dataDir: resolve(
    process.env.PUBLISHING_DATA_DIR ?? "../../data/publishing-service",
  ),
  token,
  adapters: createProductionPublishingAdapters(storeService),
  ...(categoryAi ? { categoryAi } : {}),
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
});

await runHttpServiceProcess(publishingServiceDefinition.serviceName, service, {
  host: "127.0.0.1",
  port: parseServicePort(process.env.PUBLISHING_SERVICE_PORT, 4_102),
});
