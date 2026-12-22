import { hostname as osHostname } from "node:os";
import { openAsyncServiceDatabase } from "./async-database.js";
import { parseCapabilitiesCsv } from "./job-queue.js";
import type {
  LocalServiceDefinition,
  LocalWorker,
  LocalWorkerOptions,
} from "./types.js";

export interface WorkerIdentity {
  workerId: string;
  capabilities: string[];
  hostname: string;
}

export function resolveWorkerIdentity(
  environment: NodeJS.ProcessEnv = process.env,
): WorkerIdentity {
  const workerId = environment.WORKER_ID?.trim() || "primary";
  const capabilities = parseCapabilitiesCsv(environment.WORKER_CAPABILITIES);
  return {
    workerId,
    capabilities,
    hostname: osHostname(),
  };
}

export async function createAsyncLocalWorker(
  definition: LocalServiceDefinition,
  options: LocalWorkerOptions,
): Promise<LocalWorker> {
  const database = await openAsyncServiceDatabase(definition, options);
  const identity = resolveWorkerIdentity();
  const capabilitiesJson = JSON.stringify(identity.capabilities);

  const heartbeat = () =>
    database.execute(
      `
        INSERT INTO worker_state (
          worker_id,
          heartbeat_at,
          capabilities_json,
          hostname,
          service_name
        )
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT(worker_id) DO UPDATE SET
          heartbeat_at = excluded.heartbeat_at,
          capabilities_json = excluded.capabilities_json,
          hostname = excluded.hostname,
          service_name = excluded.service_name
      `,
      [
        identity.workerId,
        new Date().toISOString(),
        capabilitiesJson,
        identity.hostname,
        definition.serviceName,
      ],
    );

  await heartbeat();
  const interval = setInterval(() => void heartbeat().catch(() => undefined), 2_000);
  interval.unref?.();

  return {
    close: async () => {
      clearInterval(interval);
      await database.close();
    },
  };
}
