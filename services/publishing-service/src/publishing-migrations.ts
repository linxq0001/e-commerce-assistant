import type { DatabaseSync } from "node:sqlite";
import { addSqliteColumnIfMissing } from "@commerce/service-runtime";

export function migratePublishingWorkflow(database: DatabaseSync): void {
  migrateLegacyPlacementTasks(database);
  database.exec(`
    CREATE TABLE IF NOT EXISTS claim_idempotency (
      idempotency_key TEXT PRIMARY KEY,
      request_hash TEXT NOT NULL,
      response_json TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS placement_tasks (
      task_id TEXT PRIMARY KEY,
      source_product_id TEXT NOT NULL,
      store_id TEXT NOT NULL REFERENCES target_stores(store_id),
      category_id TEXT,
      rule_version_id TEXT REFERENCES platform_rule_versions(rule_version_id),
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(source_product_id, store_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS publishing_drafts (
      draft_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL UNIQUE REFERENCES placement_tasks(task_id),
      status TEXT NOT NULL,
      current_revision_id TEXT,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS draft_revisions (
      revision_id TEXT PRIMARY KEY,
      draft_id TEXT NOT NULL REFERENCES publishing_drafts(draft_id),
      version INTEGER NOT NULL,
      rule_version_id TEXT NOT NULL REFERENCES platform_rule_versions(rule_version_id),
      content_hash TEXT NOT NULL,
      content_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(draft_id, version)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS store_media (
      store_media_id TEXT PRIMARY KEY,
      draft_id TEXT NOT NULL REFERENCES publishing_drafts(draft_id),
      store_id TEXT NOT NULL REFERENCES target_stores(store_id),
      source_asset_ref TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS store_category_mappings (
      store_id TEXT NOT NULL REFERENCES target_stores(store_id),
      standard_category_id TEXT NOT NULL,
      category_id TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (store_id, standard_category_id)
    ) STRICT;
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
    ) STRICT;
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
    ) STRICT;
  `);
  migratePlatformProducts(database);
  migrateStoreMedia(database);
  database.exec("DROP TABLE IF EXISTS import_idempotency; DROP TABLE IF EXISTS imported_products;");
}

function migratePlatformProducts(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS platform_products (
      platform_product_id TEXT PRIMARY KEY,
      source_product_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      current_revision_id TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(source_product_id, platform)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS platform_product_revisions (
      revision_id TEXT PRIMARY KEY,
      platform_product_id TEXT NOT NULL REFERENCES platform_products(platform_product_id),
      version INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      content_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(platform_product_id, version)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS platform_product_idempotency (
      idempotency_key TEXT PRIMARY KEY,
      request_hash TEXT NOT NULL,
      response_json TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS platform_draft_publication_idempotency (
      idempotency_key TEXT PRIMARY KEY,
      request_hash TEXT NOT NULL,
      response_json TEXT NOT NULL,
      completed INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE IF NOT EXISTS platform_draft_batch_publications (
      idempotency_key TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      response_json TEXT NOT NULL,
      completed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS platform_products_platform_created_idx
      ON platform_products(platform, created_at DESC);
  `);
  const publicationIdempotencyColumns = database.prepare(
    "PRAGMA table_info(platform_draft_publication_idempotency)",
  ).all() as Array<{ name: string }>;
  if (!publicationIdempotencyColumns.some(({ name }) => name === "completed")) {
    database.exec("ALTER TABLE platform_draft_publication_idempotency ADD COLUMN completed INTEGER NOT NULL DEFAULT 0;");
  }
  const columns = database.prepare("PRAGMA table_info(placement_tasks)").all() as Array<{ name: string }>;
  if (!columns.some(({ name }) => name === "platform_product_id")) {
    database.exec("ALTER TABLE placement_tasks ADD COLUMN platform_product_id TEXT;");
  }
  if (!columns.some(({ name }) => name === "platform_product_revision_id")) {
    database.exec("ALTER TABLE placement_tasks ADD COLUMN platform_product_revision_id TEXT;");
  }
  addSqliteColumnIfMissing(database, "platform_products", "copy_generation_json", "TEXT");
  database.exec(`
    CREATE INDEX IF NOT EXISTS placement_tasks_platform_product_store_idx
      ON placement_tasks(platform_product_id, store_id);
  `);
}

function migrateStoreMedia(database: DatabaseSync): void {
  const indexes = database.prepare("PRAGMA index_list(store_media)").all() as Array<{
    name: string;
    unique: number;
  }>;
  const hasStoragePathUnique = indexes.some((index) => {
    if (!index.unique) return false;
    const columns = database.prepare(`PRAGMA index_info(${index.name})`).all() as Array<{ name: string }>;
    return columns.length === 1 && columns[0]?.name === "storage_path";
  });
  if (!hasStoragePathUnique) return;
  database.exec("PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE;");
  try {
    database.exec(`
      CREATE TABLE store_media_new (
        store_media_id TEXT PRIMARY KEY,
        draft_id TEXT NOT NULL REFERENCES publishing_drafts(draft_id),
        store_id TEXT NOT NULL REFERENCES target_stores(store_id),
        source_asset_ref TEXT NOT NULL,
        storage_path TEXT NOT NULL,
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
      INSERT INTO store_media_new SELECT * FROM store_media;
      DROP TABLE store_media;
      ALTER TABLE store_media_new RENAME TO store_media;
    `);
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  } finally {
    database.exec("PRAGMA foreign_keys = ON;");
  }
}

function migrateLegacyPlacementTasks(database: DatabaseSync): void {
  const columns = database.prepare("PRAGMA table_info(placement_tasks)").all() as Array<{ name: string }>;
  if (!columns.some(({ name }) => name === "imported_product_id")) return;
  database.exec("PRAGMA foreign_keys = OFF;");
  database.exec("BEGIN IMMEDIATE;");
  try {
    database.exec(`
      CREATE TABLE placement_tasks_new (
        task_id TEXT PRIMARY KEY,
        source_product_id TEXT NOT NULL,
        store_id TEXT NOT NULL REFERENCES target_stores(store_id),
        category_id TEXT,
        rule_version_id TEXT REFERENCES platform_rule_versions(rule_version_id),
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(source_product_id, store_id)
      ) STRICT;
      INSERT INTO placement_tasks_new (
        task_id, source_product_id, store_id, category_id,
        rule_version_id, status, created_at
      ) SELECT task_id, imported_product_id, store_id, category_id,
        rule_version_id, status, created_at FROM placement_tasks;
      DROP TABLE placement_tasks;
      ALTER TABLE placement_tasks_new RENAME TO placement_tasks;
      DROP TABLE IF EXISTS import_idempotency;
      DROP TABLE IF EXISTS imported_products;
    `);
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  } finally {
    database.exec("PRAGMA foreign_keys = ON;");
  }
}
