import { migrateShoePerformance } from "../modules/selection/shoe-performance.js";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { createDatabaseContext } from "./pool.js";
import { createSchemaDatabase } from "./schema-db.js";
import { DOMAIN_SCHEMAS } from "./schema/domains.js";
import { migrateCollectionConnections } from "../modules/collection/connections.js";
import { migrateCollectionStore } from "../modules/collection/store.js";
import { migrateLogistics } from "../modules/logistics/store.js";
import { migrateMaintenance } from "../modules/maintenance/store.js";
import { migrateMarketing } from "../modules/marketing/store.js";
import { migrateFirstListing } from "../modules/publishing/first-listing-workflow.js";
import { migratePublicationLifecycle } from "../modules/publishing/publication-lifecycle.js";
import { migratePublishingAi } from "../modules/publishing/publishing-ai.js";
import {
  migratePlatformProducts,
  migratePublishing,
  migratePublishingWorkflow,
  migrateShoeDraftScope,
} from "../modules/publishing/publishing-migrations.js";
import { migratePublishingOperationLog } from "../modules/publishing/publishing-operation-log.js";
import { migrateTargetStores } from "../modules/publishing/target-store.js";
import { migrateProductSelections } from "../modules/selection/product-selection.js";
import { migrateShoeReview } from "../modules/selection/shoe-review.js";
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

CREATE INDEX IF NOT EXISTS "platform_jobs_queued_claim_idx"
  ON "platform"."jobs" ("capability", "created_at" ASC)
  WHERE "status" = 'queued';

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

CREATE INDEX IF NOT EXISTS "platform_media_sha256_idx"
  ON "platform"."media" ("sha256", "mime_type");

CREATE TABLE IF NOT EXISTS "platform"."schema_migrations" (
  "domain" text PRIMARY KEY,
  "checksum" text NOT NULL,
  "applied_at" timestamptz NOT NULL DEFAULT now()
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

export function computeMigrationChecksum(domain: string, fnRefs: readonly unknown[]): string {
  const hash = createHash("sha256");
  hash.update(domain);
  for (const fn of fnRefs) {
    hash.update("\0");
    hash.update(String(fn));
  }
  return hash.digest("hex");
}

async function loadAppliedMigrationChecksums(pool: pg.Pool): Promise<Map<string, string>> {
  const result = await pool.query<{ domain: string; checksum: string }>(
    `SELECT "domain", "checksum" FROM "platform"."schema_migrations"`,
  );
  return new Map(result.rows.map((row) => [row.domain, row.checksum]));
}

async function recordAppliedMigration(
  pool: pg.Pool,
  domain: string,
  checksum: string,
): Promise<void> {
  await pool.query(
    `
      INSERT INTO "platform"."schema_migrations" ("domain", "checksum", "applied_at")
      VALUES ($1, $2, now())
      ON CONFLICT ("domain") DO UPDATE SET
        "checksum" = excluded."checksum",
        "applied_at" = now()
    `,
    [domain, checksum],
  );
}

export async function runAllMigrations(pool: pg.Pool): Promise<void> {
  await runPlatformMigrations(pool);
  const applied = await loadAppliedMigrationChecksums(pool);

  const tasks: Array<{
    domain: string;
    checksum: string;
    run: () => Promise<void>;
  }> = [
    {
      domain: "collection",
      checksum: computeMigrationChecksum("collection", [
        migrateCollectionConnections,
        migrateCollectionStore,
      ]),
      run: async () => {
        const collectionDb = createSchemaDatabase(pool, "collection");
        await migrateCollectionConnections(collectionDb);
        await migrateCollectionStore(collectionDb);
      },
    },
    {
      domain: "maintenance",
      checksum: computeMigrationChecksum("maintenance", [migrateMaintenance]),
      run: async () => migrateMaintenance(createSchemaDatabase(pool, "maintenance")),
    },
    {
      domain: "publishing",
      checksum: computeMigrationChecksum("publishing", [
        migratePublishing,
        migrateTargetStores,
        migratePublishingWorkflow,
        migratePlatformProducts,
        migratePublicationLifecycle,
        migrateFirstListing,
        migratePublishingAi,
        migratePublishingOperationLog,
      ]),
      run: async () => migratePublishing(createSchemaDatabase(pool, "publishing")),
    },
    {
      domain: "publishing.shoe-store-v1",
      checksum: computeMigrationChecksum("publishing.shoe-store-v1", [migrateShoeDraftScope]),
      run: async () => migrateShoeDraftScope(createSchemaDatabase(pool, "publishing")),
    },
    {
      domain: "selection",
      checksum: computeMigrationChecksum("selection", [migrateProductSelections]),
      run: async () => migrateProductSelections(createSchemaDatabase(pool, "selection")),
    },
    {
      domain: "selection.shoe-review-v1",
      checksum: computeMigrationChecksum("selection.shoe-review-v1", [migrateShoeReview]),
      run: async () => migrateShoeReview(createSchemaDatabase(pool, "selection")),
    },
    {
      domain: "selection.shoe-performance-v1",
      checksum: computeMigrationChecksum("selection.shoe-performance-v1", [migrateShoePerformance]),
      run: async () => migrateShoePerformance(createSchemaDatabase(pool, "selection")),
    },
    {
      domain: "settlement",
      checksum: computeMigrationChecksum("settlement", [migrateSettlement]),
      run: async () => migrateSettlement(createSchemaDatabase(pool, "settlement")),
    },
    {
      domain: "store",
      checksum: computeMigrationChecksum("store", [migrateStore]),
      run: async () => migrateStore(createSchemaDatabase(pool, "store")),
    },
    {
      domain: "logistics",
      checksum: computeMigrationChecksum("logistics", [migrateLogistics]),
      run: async () => migrateLogistics(createSchemaDatabase(pool, "logistics")),
    },
    {
      domain: "marketing",
      checksum: computeMigrationChecksum("marketing", [migrateMarketing]),
      run: async () => migrateMarketing(createSchemaDatabase(pool, "marketing")),
    },
  ];

  for (const task of tasks) {
    if (applied.get(task.domain) === task.checksum) {
      continue;
    }
    await task.run();
    await recordAppliedMigration(pool, task.domain, task.checksum);
  }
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
