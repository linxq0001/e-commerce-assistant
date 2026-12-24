import { resolve } from "node:path";
import { serve } from "@hono/node-server";
import { createApiApp } from "./app.js";
import { runAllMigrations } from "./db/migrate.js";
import { createDatabaseContext } from "./db/pool.js";
import { createSchemaDatabase } from "./db/schema-db.js";
import { reclaimExpiredLeases } from "./jobs/queue.js";
import { stopUnattendedTasks } from "./modules/maintenance/store.js";

const LEASE_RECLAIM_INTERVAL_MS = 30_000;

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required to start @commerce/api.");
  }

  const port = Number(process.env.API_PORT ?? process.env.PORT ?? 4000);
  const hostname = process.env.API_HOST ?? process.env.SERVICE_HOST ?? "127.0.0.1";
  const mediaDir = resolve(process.env.MEDIA_DATA_DIR ?? "./data/media");

  const dbCtx = createDatabaseContext(databaseUrl);
  await runAllMigrations(dbCtx.pool);
  await stopUnattendedTasks(createSchemaDatabase(dbCtx.pool, "maintenance"), new Date());
  await dbCtx.pool.query(`
    UPDATE "settlement"."order_sync_runs"
    SET status = 'failed', error_detail = '服务重启前同步未完成。',
      completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
    WHERE status IN ('queued', 'running')
  `);

  const app = createApiApp({ dbCtx, mediaDir });
  const server = serve({
    fetch: app.fetch,
    port,
    hostname,
  });

  const reclaimTimer = setInterval(() => {
    void reclaimExpiredLeases(dbCtx.pool).catch((error) => {
      console.error("Failed to reclaim expired job leases:", error);
    });
  }, LEASE_RECLAIM_INTERVAL_MS);
  reclaimTimer.unref();

  const shutdown = async () => {
    clearInterval(reclaimTimer);
    server.close();
    await dbCtx.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  console.log(`@commerce/api listening on http://${hostname}:${port}`);
}

await main();
