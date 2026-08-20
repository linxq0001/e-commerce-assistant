import { openServiceDatabase } from "./service-database.js";
import type {
  LocalServiceDefinition,
  LocalWorker,
  LocalWorkerOptions,
} from "./types.js";

export function createLocalWorker(
  definition: LocalServiceDefinition,
  options: LocalWorkerOptions,
): LocalWorker {
  const database = openServiceDatabase(definition, options);
  const updateHeartbeat = database.prepare(`
    INSERT INTO worker_state (worker_id, heartbeat_at)
    VALUES ('primary', ?)
    ON CONFLICT(worker_id) DO UPDATE SET heartbeat_at = excluded.heartbeat_at
  `);

  const heartbeat = () => updateHeartbeat.run(new Date().toISOString());
  heartbeat();
  const interval = setInterval(heartbeat, 2_000);

  return {
    close: () => {
      clearInterval(interval);
      database.close();
    },
  };
}
