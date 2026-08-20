import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { rmSync } from "node:fs";
import type {
  PlatformRuleSet,
  PublishingAdapters,
  TargetPlatform,
} from "./publishing-browser.js";
import { addSqliteColumnIfMissing } from "@commerce/service-runtime";
import { hashJson } from "./json-hash.js";

export class PublishingRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 400 | 404 | 409 | 422,
  ) {
    super(message);
  }
}

export function migrateTargetStores(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS target_stores (
      store_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      platform TEXT NOT NULL CHECK (platform IN ('aliexpress-global', 'shein-us-marketplace')),
      connection_status TEXT NOT NULL DEFAULT 'not_connected',
      submission_mode TEXT NOT NULL DEFAULT 'manual',
      defaults_json TEXT NOT NULL DEFAULT '{}',
      lease_owner TEXT,
      lease_expires_at TEXT,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS target_store_idempotency (
      idempotency_key TEXT PRIMARY KEY,
      request_hash TEXT NOT NULL,
      store_id TEXT NOT NULL REFERENCES target_stores(store_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS platform_rule_versions (
      rule_version_id TEXT PRIMARY KEY,
      store_id TEXT NOT NULL REFERENCES target_stores(store_id),
      category_id TEXT NOT NULL,
      parser_version TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      rules_json TEXT NOT NULL,
      fetched_at TEXT NOT NULL,
      UNIQUE(store_id, category_id, content_hash)
    ) STRICT;
  `);
  addSqliteColumnIfMissing(database, "target_stores", "lease_owner", "TEXT");
  addSqliteColumnIfMissing(database, "target_stores", "lease_expires_at", "TEXT");
  addSqliteColumnIfMissing(database, "target_stores", "defaults_json", "TEXT NOT NULL DEFAULT '{}'");
}

export function createTargetStore(
  database: DatabaseSync,
  body: unknown,
  idempotencyKey: string,
  now: Date,
) {
  const input = body as { name?: unknown; platform?: unknown };
  if (typeof input?.name !== "string" || !input.name.trim()) {
    throw new PublishingRequestError("invalid_request", "Store name is required.", 400);
  }
  if (input.platform !== "aliexpress-global" && input.platform !== "shein-us-marketplace") {
    throw new PublishingRequestError("invalid_target_platform", "Choose a supported target platform.", 422);
  }
  const requestHash = hashJson({ name: input.name.trim(), platform: input.platform });
  const existing = database.prepare(`
    SELECT request_hash AS requestHash, store_id AS storeId
    FROM target_store_idempotency WHERE idempotency_key = ?
  `).get(idempotencyKey) as { requestHash: string; storeId: string } | undefined;
  if (existing) {
    if (existing.requestHash !== requestHash) {
      throw new PublishingRequestError("idempotency_key_reused", "The idempotency key was reused.", 409);
    }
    return { storeId: existing.storeId, idempotent: true };
  }
  const storeId = randomUUID();
  database.exec("BEGIN IMMEDIATE;");
  try {
    database.prepare(`
      INSERT INTO target_stores (store_id, name, platform, created_at) VALUES (?, ?, ?, ?)
    `).run(storeId, input.name.trim(), input.platform, now.toISOString());
    database.prepare(`
      INSERT INTO target_store_idempotency (idempotency_key, request_hash, store_id)
      VALUES (?, ?, ?)
    `).run(idempotencyKey, requestHash, storeId);
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
  return { storeId, idempotent: false };
}

export function listTargetStores(database: DatabaseSync) {
  return (database.prepare(`
    SELECT store_id AS storeId, name, platform, connection_status AS connectionStatus,
      submission_mode AS submissionMode, defaults_json AS defaultsJson,
      created_at AS createdAt
    FROM target_stores ORDER BY created_at DESC, rowid DESC
  `).all() as Array<Record<string, unknown> & { defaultsJson: string }>).map(
    ({ defaultsJson, ...store }) => ({ ...store, defaults: JSON.parse(defaultsJson) }),
  );
}

export function setTargetStoreDefaults(
  database: DatabaseSync,
  storeId: string,
  body: unknown,
) {
  const input = body as Record<string, unknown>;
  const required = [
    "shipFrom", "warehouse", "currency", "logisticsTemplate", "serviceTemplate",
  ] as const;
  if (!input || typeof input !== "object" ||
    required.some((key) => typeof input[key] !== "string" || !input[key])) {
    throw new PublishingRequestError(
      "invalid_store_defaults",
      "Provide ship-from, warehouse, currency, logistics and service template defaults.",
      400,
    );
  }
  const defaults = Object.fromEntries(required.map((key) => [key, input[key]]));
  const result = database.prepare(`
    UPDATE target_stores SET defaults_json = ? WHERE store_id = ?
  `).run(JSON.stringify(defaults), storeId);
  if (result.changes !== 1) {
    throw new PublishingRequestError("not_found", "The target store does not exist.", 404);
  }
  database.prepare(`
    UPDATE publishing_drafts SET status = 'needs_input'
    WHERE task_id IN (SELECT task_id FROM placement_tasks WHERE store_id = ?)
  `).run(storeId);
  return { storeId, defaults };
}

export function deleteTargetStore(
  database: DatabaseSync,
  dataDir: string,
  storeId: string,
): void {
  if (!database.prepare("SELECT 1 FROM target_stores WHERE store_id = ?").get(storeId)) {
    throw new PublishingRequestError("not_found", "The target store does not exist.", 404);
  }
  if (database.prepare("SELECT 1 FROM placement_tasks WHERE store_id = ? LIMIT 1").get(storeId)) {
    throw new PublishingRequestError(
      "store_has_publishing_history",
      "A store with publishing history cannot be deleted.",
      409,
    );
  }
  database.exec("BEGIN IMMEDIATE;");
  try {
    database.prepare("DELETE FROM store_category_mappings WHERE store_id = ?").run(storeId);
    database.prepare("DELETE FROM platform_rule_versions WHERE store_id = ?").run(storeId);
    database.prepare("DELETE FROM target_store_idempotency WHERE store_id = ?").run(storeId);
    database.prepare("DELETE FROM target_stores WHERE store_id = ?").run(storeId);
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
  rmSync(join(dataDir, "profiles", storeId), { recursive: true, force: true });
}

export async function connectTargetStore(
  database: DatabaseSync,
  dataDir: string,
  adapters: PublishingAdapters,
  storeId: string,
  now = new Date(),
) {
  const store = getStore(database, storeId);
  const status = await withTargetStoreProfile(database, storeId, now, () =>
    adapters[store.platform].connect({
      storeId,
      profileDirectory: join(dataDir, "profiles", storeId),
      visible: true,
      maxPages: 2,
    }));
  database.prepare(`
    UPDATE target_stores SET connection_status = ? WHERE store_id = ?
  `).run(status, storeId);
  if (status === "connected") {
    database.prepare(`
      UPDATE placement_tasks SET status = 'awaiting_category'
      WHERE store_id = ? AND status = 'awaiting_connection'
    `).run(storeId);
    database.prepare(`
      UPDATE publication_attempts SET status = 'queued'
      WHERE store_id = ? AND status = 'awaiting_connection'
    `).run(storeId);
  }
  return { storeId, status };
}

export async function readTargetStoreRules(
  database: DatabaseSync,
  dataDir: string,
  adapters: PublishingAdapters,
  storeId: string,
  categoryId: unknown,
  now: Date,
) {
  if (typeof categoryId !== "string" || !categoryId) {
    throw new PublishingRequestError("invalid_request", "Category ID is required.", 400);
  }
  const store = getStore(database, storeId);
  if (store.status !== "connected") {
    throw new PublishingRequestError("store_connection_required", "Reconnect this store first.", 409);
  }
  const rules = await withTargetStoreProfile(database, storeId, now, () =>
    adapters[store.platform].readRules({
      storeId,
      categoryId,
      profileDirectory: join(dataDir, "profiles", storeId),
      maxPages: 2,
    }));
  validateRules(rules, categoryId);
  const contentHash = hashJson(rules);
  const existing = database.prepare(`
    SELECT rule_version_id AS ruleVersionId FROM platform_rule_versions
    WHERE store_id = ? AND category_id = ? AND content_hash = ?
  `).get(storeId, categoryId, contentHash) as { ruleVersionId: string } | undefined;
  const ruleVersionId = existing?.ruleVersionId ?? randomUUID();
  if (!existing) {
    database.prepare(`
      INSERT INTO platform_rule_versions (
        rule_version_id, store_id, category_id, parser_version,
        content_hash, rules_json, fetched_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      ruleVersionId, storeId, categoryId, rules.parserVersion,
      contentHash, JSON.stringify(rules), now.toISOString(),
    );
    database.prepare(`
      UPDATE publishing_drafts SET status = 'needs_input'
      WHERE draft_id IN (
        SELECT d.draft_id FROM publishing_drafts d
        JOIN placement_tasks t ON t.task_id = d.task_id
        WHERE t.store_id = ? AND t.category_id = ?
          AND t.rule_version_id <> ?
      )
    `).run(storeId, categoryId, ruleVersionId);
  }
  return { ruleVersionId, storeId, categoryId, contentHash, ...rules };
}

export async function withTargetStoreProfile<T>(
  database: DatabaseSync,
  storeId: string,
  now: Date,
  action: () => Promise<T>,
): Promise<T> {
  const owner = randomUUID();
  const expiresAt = new Date(now.getTime() + 5 * 60_000).toISOString();
  database.exec("BEGIN IMMEDIATE;");
  try {
    const result = database.prepare(`
      UPDATE target_stores SET lease_owner = ?, lease_expires_at = ?
      WHERE store_id = ? AND (lease_owner IS NULL OR lease_expires_at <= ?)
    `).run(owner, expiresAt, storeId, now.toISOString());
    if (result.changes !== 1) {
      if (!database.prepare("SELECT 1 FROM target_stores WHERE store_id = ?").get(storeId)) {
        throw new PublishingRequestError("not_found", "The target store does not exist.", 404);
      }
      throw new PublishingRequestError(
        "store_profile_busy",
        "Another browser operation is using this store profile.",
        409,
      );
    }
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
  let leaseLost = false;
  const renewal = setInterval(() => {
    try {
      const renewedUntil = new Date(Date.now() + 5 * 60_000).toISOString();
      const result = database.prepare(`
        UPDATE target_stores SET lease_expires_at = ?
        WHERE store_id = ? AND lease_owner = ?
      `).run(renewedUntil, storeId, owner);
      if (result.changes !== 1) leaseLost = true;
    } catch {
      leaseLost = true;
    }
  }, 60_000);
  renewal.unref();
  try {
    const result = await action();
    if (leaseLost) {
      throw new PublishingRequestError(
        "store_profile_lease_lost",
        "The browser operation lost its store profile lease.",
        409,
      );
    }
    return result;
  } finally {
    clearInterval(renewal);
    database.prepare(`
      UPDATE target_stores SET lease_owner = NULL, lease_expires_at = NULL
      WHERE store_id = ? AND lease_owner = ?
    `).run(storeId, owner);
  }
}

function getStore(database: DatabaseSync, storeId: string): {
  platform: TargetPlatform;
  status: string;
} {
  const row = database.prepare(`
    SELECT platform, connection_status AS status FROM target_stores WHERE store_id = ?
  `).get(storeId) as { platform: TargetPlatform; status: string } | undefined;
  if (!row) throw new PublishingRequestError("not_found", "The target store does not exist.", 404);
  return row;
}

function validateRules(rules: PlatformRuleSet, categoryId: string): void {
  if (!rules.parserVersion || !rules.categories.some((entry) => entry.id === categoryId)) {
    throw new PublishingRequestError(
      "platform_rules_unrecognized",
      "The target platform rules could not be identified reliably.",
      422,
    );
  }
  const ids = new Set<string>();
  for (const field of rules.fields) {
    if (!field.id || ids.has(field.id)) {
      throw new PublishingRequestError("platform_rules_unrecognized", "Platform field IDs are invalid.", 422);
    }
    ids.add(field.id);
  }
}
