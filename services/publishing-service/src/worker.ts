import { resolve } from "node:path";
import { runWorkerProcess } from "@commerce/service-runtime";
import { publishingServiceDefinition } from "./definition.js";
import { createPublishingWorker } from "./worker-runtime.js";
import { createProductionPublishingAdapters } from "./shein-publishing-adapter.js";
import { createPlatformDraftAi } from "./platform-draft-ai.js";

function resolvePollIntervalMs(remoteDbEnvVar: string, localDefaultMs: number): number {
  const override = Number(process.env.WORKER_POLL_INTERVAL_MS);
  if (Number.isInteger(override) && override > 0) return override;
  return process.env[remoteDbEnvVar]?.trim() ? 5_000 : localDefaultMs;
}

const categoryAi = createPlatformDraftAi();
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
  pollIntervalMs: resolvePollIntervalMs("PUBLISHING_SERVICE_REMOTE_DB_URL", 500),
  ...(categoryAi ? { categoryAi } : {}),
});

await runWorkerProcess(publishingServiceDefinition.serviceName, worker);
