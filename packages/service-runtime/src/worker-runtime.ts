import { openAsyncServiceDatabase } from "./async-database.js";
import type {
  LocalServiceDefinition,
  LocalWorker,
  LocalWorkerOptions,
} from "./types.js";

export async function createAsyncLocalWorker(
  definition: LocalServiceDefinition,
  options: LocalWorkerOptions,
): Promise<LocalWorker> {
  const database = await openAsyncServiceDatabase(definition, options);
  const heartbeat = () =>
    database.execute(
      `
        INSERT INTO worker_state (worker_id, heartbeat_at)
        VALUES ('primary', $1)
        ON CONFLICT(worker_id) DO UPDATE SET heartbeat_at = excluded.heartbeat_at
      `,
      [new Date().toISOString()],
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
