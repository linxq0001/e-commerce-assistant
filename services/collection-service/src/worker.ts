import { resolve } from "node:path";
import { runWorkerProcess } from "@commerce/service-runtime";
import { collectionServiceDefinition } from "./definition.js";
import { createCollectionWorker } from "./worker-runtime.js";

function resolvePollIntervalMs(remoteDbEnvVar: string, localDefaultMs: number): number {
  const override = Number(process.env.WORKER_POLL_INTERVAL_MS);
  if (Number.isInteger(override) && override > 0) return override;
  return process.env[remoteDbEnvVar]?.trim() ? 5_000 : localDefaultMs;
}

const worker = await createCollectionWorker({
  dataDir: resolve(
    process.env.COLLECTION_DATA_DIR ?? "../../data/collection-service",
  ),
  pollIntervalMs: resolvePollIntervalMs("COLLECTION_SERVICE_REMOTE_DB_URL", 500),
});

await runWorkerProcess(collectionServiceDefinition.serviceName, worker);
