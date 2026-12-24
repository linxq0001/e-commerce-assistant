import { fileURLToPath } from "node:url";
import type pg from "pg";
import { createDatabaseContext } from "./pool.js";
import { createSchemaDatabase } from "./schema-db.js";
import { DOMAIN_SCHEMAS } from "./schema/domains.js";
import { migrateCollectionConnections } from "../modules/collection/connections.js";
import { migrateCollectionStore } from "../modules/collection/store.js";
import { migrateLogistics } from "../modules/logistics/store.js";
import { migrateMaintenance } from "../modules/maintenance/store.js";
import { migratePublishing } from "../modules/publishing/publishing-migrations.js";
import { migrateProductSelections } from "../modules/selection/product-selection.js";
import { migrateSettlement } from "../modules/settlement/store.js";
import { migrateStore } from "../modules/store/migrate.js";

const PLATFORM_DDL = `
CREATE SCHEMA IF NOT EXISTS "platform";

CREATE TABLE IF NOT EXISTS "platform"."jobs" (
  "id" uuid PRIMARY KEY,
  "type" text NOT NULL,
  "capability" text NOT NULL,
  "status" text NOT NULL DEFAULT 'queued',
  "payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "result" jsonb,
  "checkpoint" jsonb,
  "worker_id" text,
  "lease_expires_at" timestamptz,
  "attempts" integer NOT NULL DEFAULT 0,
  "max_attempts" integer NOT NULL DEFAULT 3,
  "error_code" text,
  "error_detail" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "platform_jobs_status_capability_idx"
  ON "platform"."jobs" ("status", "capability", "created_at");

CREATE INDEX IF NOT EXISTS "platform_jobs_lease_idx"
  ON "platform"."jobs" ("status", "lease_expires_at");

CREATE TABLE IF NOT EXISTS "platform"."workers" (
  "worker_id" text PRIMARY KEY,
  "capabilities" text[] NOT NULL DEFAULT ARRAY[]::text[],
  "status" text NOT NULL DEFAULT 'idle',
  "last_heartbeat_at" timestamptz NOT NULL DEFAULT now(),
  "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "platform"."media" (
  "media_id" text PRIMARY KEY,
  "relative_path" text NOT NULL,
  "mime_type" text NOT NULL,
  "size_bytes" integer NOT NULL,
  "sha256" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
`;

export async function runPlatformMigrations(pool: pg.Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('eca_platform_migrations_v1'))");
    for (const schemaName of DOMAIN_SCHEMAS) {
      await client.query(`CREATE SCHEMA IF NOT EXISTS "${schemaName}"`);
    }
    await client.query(PLATFORM_DDL);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function runAllMigrations(pool: pg.Pool): Promise<void> {
  await runPlatformMigrations(pool);
  const collectionDb = createSchemaDatabase(pool, "collection");
  await migrateCollectionConnections(collectionDb);
  await migrateCollectionStore(collectionDb);
  await migrateMaintenance(createSchemaDatabase(pool, "maintenance"));
  await migratePublishing(createSchemaDatabase(pool, "publishing"));
  await migrateProductSelections(createSchemaDatabase(pool, "selection"));
  await migrateSettlement(createSchemaDatabase(pool, "settlement"));
  await migrateStore(createSchemaDatabase(pool, "store"));
  await migrateLogistics(createSchemaDatabase(pool, "logistics"));
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required to run migrations.");
  }
  const ctx = createDatabaseContext(databaseUrl, { maxConnections: 2 });
  try {
    await runAllMigrations(ctx.pool);
    console.log("Platform and domain schemas migrated successfully.");
  } finally {
    await ctx.close();
  }
}

const isEntrypoint =
  process.argv[1] !== undefined
  && fileURLToPath(import.meta.url) === process.argv[1];

if (isEntrypoint) {
  await main();
}
