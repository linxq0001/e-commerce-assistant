import { resolve } from "node:path";
import { runWorkerProcess } from "@commerce/service-runtime";
import { storeServiceDefinition } from "./definition.js";
import { createStoreWorker } from "./worker-runtime.js";

function resolvePollIntervalMs(remoteDbEnvVar: string, localDefaultMs: number): number {
  const override = Number(process.env.WORKER_POLL_INTERVAL_MS);
  if (Number.isInteger(override) && override > 0) return override;
  return process.env[remoteDbEnvVar]?.trim() ? 5_000 : localDefaultMs;
}

const worker = await createStoreWorker({
  dataDir: resolve(process.env.STORE_DATA_DIR ?? "../../data/store-service"),
  pollIntervalMs: resolvePollIntervalMs("STORE_SERVICE_REMOTE_DB_URL", 1_000),
});

await runWorkerProcess(storeServiceDefinition.serviceName, worker);
