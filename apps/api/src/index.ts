import { resolve } from "node:path";
import { serve } from "@hono/node-server";
import { createApiApp } from "./app.js";
import { runAllMigrations } from "./db/migrate.js";
import { createDatabaseContext } from "./db/pool.js";
import { createSchemaDatabase } from "./db/schema-db.js";
import { reclaimExpiredLeases } from "./jobs/queue.js";
import { stopUnattendedTasks } from "./modules/maintenance/store.js";
import {
  createSheinOpenApiClient,
  createSheinOpenApiConfigFromEnv,
} from "./modules/store/openapi/index.js";
import { syncStaleStorePublishQuotas } from "./modules/store/publish-quotas.js";
import { getStoreOpenApiCredentials } from "./modules/store/stores.js";
import { startBackgroundSchedulers } from "./schedulers.js";
import { dispatchWorkerJobFailure } from "./worker-api/result-handlers.js";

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
  await dbCtx.pool.query(`
    UPDATE "settlement"."product_catalog_sync_runs"
    SET status = 'failed', error_detail = '服务重启前同步未完成。',
      completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
    WHERE status IN ('queued', 'running')
  `);

  const openApiConfig = createSheinOpenApiConfigFromEnv();
  const sheinOpenApi = openApiConfig ? createSheinOpenApiClient(openApiConfig) : undefined;
  const app = createApiApp({
    dbCtx,
    mediaDir,
    ...(sheinOpenApi ? { sheinOpenApi } : {}),
  });
  const server = serve({
    fetch: app.fetch,
    port,
    hostname,
  });

  const storeDb = createSchemaDatabase(dbCtx.pool, "store");
  const marketingDb = createSchemaDatabase(dbCtx.pool, "marketing");
  const logisticsDb = createSchemaDatabase(dbCtx.pool, "logistics");
  const publishingDb = createSchemaDatabase(dbCtx.pool, "publishing");

  const reclaimTimer = setInterval(() => {
    void reclaimExpiredLeases(dbCtx.pool, new Date(), {
      onJobFailed: async (job) => {
        await dispatchWorkerJobFailure(
          { marketingDb, logisticsDb, publishingDb },
          job,
          job.errorCode ?? "lease_expired",
          job.errorDetail ?? "Worker lease expired after maximum attempts.",
          new Date(),
        );
      },
    }).catch((error) => {
      console.error("Failed to reclaim expired job leases:", error);
    });
  }, LEASE_RECLAIM_INTERVAL_MS);
  reclaimTimer.unref();

  const quotaSyncIntervalMs = Number(
    process.env.STORE_PUBLISH_QUOTA_SYNC_INTERVAL_MS ?? 15 * 60_000,
  );
  const quotaSyncTimer =
    sheinOpenApi && quotaSyncIntervalMs > 0
      ? setInterval(() => {
          void syncStaleStorePublishQuotas(
            storeDb,
            async (storeId) => {
              const creds = await getStoreOpenApiCredentials(storeDb, storeId);
              if (!creds || creds.environment !== sheinOpenApi.env) return null;
              return sheinOpenApi.queryPublishQuota(creds);
            },
            new Date(),
          ).catch((error) => {
            console.error("Failed to sync stale store publish quotas:", error);
          });
        }, quotaSyncIntervalMs)
      : undefined;
  quotaSyncTimer?.unref();

  const schedulers = startBackgroundSchedulers({ dbCtx, mediaDir });

  const shutdown = async () => {
    clearInterval(reclaimTimer);
    if (quotaSyncTimer) clearInterval(quotaSyncTimer);
    schedulers.stop();
    server.close();
    await dbCtx.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  console.log(`@commerce/api listening on http://${hostname}:${port}`);
}

await main();
