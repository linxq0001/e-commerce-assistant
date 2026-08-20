import type { DatabaseSync } from "node:sqlite";

export function migratePublishingWorkflow(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS claim_idempotency (
      idempotency_key TEXT PRIMARY KEY,
      request_hash TEXT NOT NULL,
      response_json TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS placement_tasks (
      task_id TEXT PRIMARY KEY,
      imported_product_id TEXT NOT NULL REFERENCES imported_products(imported_product_id),
      store_id TEXT NOT NULL REFERENCES target_stores(store_id),
      category_id TEXT,
      rule_version_id TEXT REFERENCES platform_rule_versions(rule_version_id),
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(imported_product_id, store_id)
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
      storage_path TEXT NOT NULL UNIQUE,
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
  `);
}
