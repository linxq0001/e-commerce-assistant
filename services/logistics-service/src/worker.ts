import { resolve } from "node:path";
import { runWorkerProcess } from "@commerce/service-runtime";
import { logisticsServiceDefinition } from "./definition.js";
import { createLogisticsWorker } from "./worker-runtime.js";

function resolvePollIntervalMs(remoteDbEnvVar: string, localDefaultMs: number): number {
  const override = Number(process.env.WORKER_POLL_INTERVAL_MS);
  if (Number.isInteger(override) && override > 0) return override;
  return process.env[remoteDbEnvVar]?.trim() ? 5_000 : localDefaultMs;
}

const worker = await createLogisticsWorker({
  dataDir: resolve(process.env.LOGISTICS_DATA_DIR ?? "../../data/logistics-service"),
  pollIntervalMs: resolvePollIntervalMs("LOGISTICS_SERVICE_REMOTE_DB_URL", 1_000),
});

await runWorkerProcess(logisticsServiceDefinition.serviceName, worker);
