import { addColumnIfMissing, type SchemaDatabase } from "../../db/schema-db.js";

import { migrateTargetStores } from "./target-store.js";
import { migratePublicationLifecycle } from "./publication-lifecycle.js";
import { migratePublishingAi } from "./publishing-ai.js";
import { migratePublishingOperationLog } from "./publishing-operation-log.js";

export async function migratePublishingWorkflow(database: SchemaDatabase): Promise<void> {
  await migrateTargetStores(database);
  await database.exec(`
    CREATE TABLE IF NOT EXISTS persisted_jobs (
      job_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS claim_idempotency (
      idempotency_key TEXT PRIMARY KEY,
      request_hash TEXT NOT NULL,
      response_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS placement_tasks (
      task_id TEXT PRIMARY KEY,
      source_product_id TEXT NOT NULL,
      store_id TEXT NOT NULL REFERENCES target_stores(store_id),
      category_id TEXT,
      rule_version_id TEXT REFERENCES platform_rule_versions(rule_version_id),
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(source_product_id, store_id)
    );
    CREATE TABLE IF NOT EXISTS publishing_drafts (
      draft_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL UNIQUE REFERENCES placement_tasks(task_id),
      status TEXT NOT NULL,
      current_revision_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS draft_revisions (
      revision_id TEXT PRIMARY KEY,
      draft_id TEXT NOT NULL REFERENCES publishing_drafts(draft_id),
      version INTEGER NOT NULL,
      rule_version_id TEXT NOT NULL REFERENCES platform_rule_versions(rule_version_id),
      content_hash TEXT NOT NULL,
      content_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(draft_id, version)
    );
    CREATE TABLE IF NOT EXISTS store_media (
      store_media_id TEXT PRIMARY KEY,
      draft_id TEXT NOT NULL REFERENCES publishing_drafts(draft_id),
      store_id TEXT NOT NULL REFERENCES target_stores(store_id),
      source_asset_ref TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS store_category_mappings (
      store_id TEXT NOT NULL REFERENCES target_stores(store_id),
      standard_category_id TEXT NOT NULL,
      category_id TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (store_id, standard_category_id)
    );
    CREATE INDEX IF NOT EXISTS placement_tasks_store_status_idx
      ON placement_tasks(store_id, status, created_at DESC);
    CREATE INDEX IF NOT EXISTS publishing_drafts_status_idx
      ON publishing_drafts(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS draft_revisions_draft_version_idx
      ON draft_revisions(draft_id, version DESC);
    CREATE TABLE IF NOT EXISTS platform_category_catalogs (
      catalog_version_id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      source_store_id TEXT NOT NULL,
      parser_version TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      categories_json TEXT NOT NULL,
      fetched_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS platform_category_catalogs_platform_idx
      ON platform_category_catalogs(platform, fetched_at DESC);
    CREATE TABLE IF NOT EXISTS platform_category_catalog_entries (
      platform TEXT NOT NULL,
      category_id TEXT NOT NULL,
      label TEXT NOT NULL,
      path_json TEXT NOT NULL,
      leaf INTEGER NOT NULL,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      PRIMARY KEY (platform, category_id)
    );
  `);
  await migratePlatformProducts(database);
  await database.exec("DROP TABLE IF EXISTS import_idempotency; DROP TABLE IF EXISTS imported_products;");
  const hasPersistedJobs = await database.queryOne(
    "SELECT 1 FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'persisted_jobs'",
  );
  if (hasPersistedJobs) {
    await database.execute(`
      UPDATE persisted_jobs
      SET status = 'cancelled', updated_at = COALESCE(updated_at, created_at)
      WHERE kind = 'platform_rule_prefetch' AND status = 'queued'
    `);
  }
}

export async function migratePlatformProducts(database: SchemaDatabase): Promise<void> {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS platform_products (
      platform_product_id TEXT PRIMARY KEY,
      source_product_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      current_revision_id TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(source_product_id, platform)
    );
    CREATE TABLE IF NOT EXISTS platform_product_revisions (
      revision_id TEXT PRIMARY KEY,
      platform_product_id TEXT NOT NULL REFERENCES platform_products(platform_product_id),
      version INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      content_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(platform_product_id, version)
    );
    CREATE TABLE IF NOT EXISTS platform_product_idempotency (
      idempotency_key TEXT PRIMARY KEY,
      request_hash TEXT NOT NULL,
      response_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS platform_draft_publication_idempotency (
      idempotency_key TEXT PRIMARY KEY,
      request_hash TEXT NOT NULL,
      response_json TEXT NOT NULL,
      completed INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS platform_draft_batch_publications (
      idempotency_key TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      response_json TEXT NOT NULL,
      completed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS platform_products_platform_created_idx
      ON platform_products(platform, created_at DESC);
  `);
  await addColumnIfMissing(database, "platform_draft_publication_idempotency", "completed", "INTEGER NOT NULL DEFAULT 0");
  await addColumnIfMissing(database, "placement_tasks", "platform_product_id", "TEXT");
  await addColumnIfMissing(database, "placement_tasks", "platform_product_revision_id", "TEXT");
  await addColumnIfMissing(database, "platform_products", "copy_generation_json", "TEXT");
  await addColumnIfMissing(database, "platform_products", "ai_generated_media_json", "TEXT");
  await database.exec(`
    CREATE INDEX IF NOT EXISTS placement_tasks_platform_product_store_idx
      ON placement_tasks(platform_product_id, store_id);
  `);
}

export async function migratePublishing(database: SchemaDatabase): Promise<void> {
  await migrateTargetStores(database);
  await migratePublishingWorkflow(database);
  await migratePublicationLifecycle(database);
  await migratePublishingAi(database);
  await migratePublishingOperationLog(database);
}

export async function migrateShoeDraftScope(database: SchemaDatabase) {
  await database.exec(`
    ALTER TABLE platform_products ADD COLUMN IF NOT EXISTS shoe_store_id TEXT NOT NULL DEFAULT '';
    ALTER TABLE platform_products ADD COLUMN IF NOT EXISTS shoe_selection_id TEXT NOT NULL DEFAULT '';
    ALTER TABLE platform_products ADD COLUMN IF NOT EXISTS shoe_parent_revision TEXT;
    ALTER TABLE platform_products ADD COLUMN IF NOT EXISTS shoe_overrides JSONB NOT NULL DEFAULT '[]';
    CREATE UNIQUE INDEX IF NOT EXISTS scoped_platform_product_idx
      ON platform_products(source_product_id, platform, shoe_selection_id, shoe_store_id);
    ALTER TABLE platform_products DROP CONSTRAINT IF EXISTS platform_products_source_product_id_platform_key;
  `);
}
