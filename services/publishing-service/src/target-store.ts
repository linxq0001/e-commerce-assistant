import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { rmSync } from "node:fs";
import type {
  PlatformRuleSet,
  PublishingAdapters,
  TargetPlatform,
} from "./publishing-browser.js";
import { addSqliteColumnIfMissing } from "@commerce/service-runtime";
import { refreshDraftStatuses } from "./publishing-drafts.js";
import { hashJson } from "./json-hash.js";
import type { StoreServiceClient } from "./store-service-client.js";
import type { StoreConnectionRecoveryView } from "./store-service-client.js";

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
      platform_store_id TEXT,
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
  addSqliteColumnIfMissing(database, "target_stores", "platform_store_id", "TEXT");
  database.exec(`
    UPDATE target_stores SET platform_store_id = store_id WHERE platform_store_id IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS target_stores_platform_identity_unique
      ON target_stores(platform, platform_store_id);
  `);
}

export function createTargetStore(
  database: DatabaseSync,
  body: unknown,
  idempotencyKey: string,
  now: Date,
  storeId = randomUUID(),
) {
  const input = body as { name?: unknown; platform?: unknown; platformStoreId?: unknown };
  if (typeof input?.name !== "string" || !input.name.trim()) {
    throw new PublishingRequestError("invalid_request", "Store name is required.", 400);
  }
  if (input.platform !== "aliexpress-global" && input.platform !== "shein-us-marketplace") {
    throw new PublishingRequestError("invalid_target_platform", "Choose a supported target platform.", 422);
  }
  if (input.platform === "shein-us-marketplace" &&
    (typeof input.platformStoreId !== "string" || !input.platformStoreId.trim())) {
    throw new PublishingRequestError(
      "platform_store_id_required",
      "SHEIN store ID is required.",
      400,
    );
  }
  const platformStoreId = typeof input.platformStoreId === "string" && input.platformStoreId.trim()
    ? input.platformStoreId.trim()
    : null;
  const requestHash = hashJson({
    name: input.name.trim(),
    platform: input.platform,
    platformStoreId,
  });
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
  database.exec("BEGIN IMMEDIATE;");
  try {
    if (platformStoreId && database.prepare(`
      SELECT 1 FROM target_stores WHERE platform = ? AND platform_store_id = ?
    `).get(input.platform, platformStoreId)) {
      throw new PublishingRequestError(
        "platform_store_id_exists",
        "This platform store ID has already been added.",
        409,
      );
    }
    database.prepare(`
      INSERT INTO target_stores (
        store_id, name, platform, platform_store_id, created_at
      ) VALUES (?, ?, ?, ?, ?)
    `).run(storeId, input.name.trim(), input.platform, platformStoreId ?? storeId, now.toISOString());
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
    SELECT store_id AS storeId, name, platform, platform_store_id AS platformStoreId,
      connection_status AS connectionStatus,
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
  const keys = [
    "shipFrom", "warehouse", "currency", "logisticsTemplate", "serviceTemplate",
  ] as const;
  // 只保存调用方明确给出的项：不同平台/类目用到的发布配置不同，
  // 例如 SHEIN 半托管只用到币种和仓库，物流模板和服务模板留空即可。
  const provided = keys.filter((key) => input?.[key] !== undefined);
  if (!input || typeof input !== "object" || !provided.length ||
    provided.some((key) => typeof input[key] !== "string")) {
    throw new PublishingRequestError(
      "invalid_store_defaults",
      "Provide at least one publishing default as a string.",
      400,
    );
  }
  const existing = database.prepare(
    "SELECT defaults_json AS defaultsJson FROM target_stores WHERE store_id = ?",
  ).get(storeId) as { defaultsJson: string } | undefined;
  const current = existing ? JSON.parse(existing.defaultsJson) as Record<string, unknown> : {};
  const defaults = {
    ...current,
    ...Object.fromEntries(provided.map((key) => [key, String(input[key]).trim()])),
  };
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
  const store = ensureTargetStoreCanBeDeleted(database, storeId);
  database.exec("BEGIN IMMEDIATE;");
  try {
    // 店铺被删除后这些发布领域数据已经没有归属，按依赖顺序一并清理，
    // 否则预发布记录会留下悬空引用，店铺也就永远删不掉。
    database.prepare(`
      DELETE FROM ai_suggestions WHERE draft_id IN (
        SELECT d.draft_id FROM publishing_drafts d
        JOIN placement_tasks t ON t.task_id = d.task_id
        WHERE t.store_id = ?
      )
    `).run(storeId);
    database.prepare(`
      DELETE FROM draft_revisions WHERE draft_id IN (
        SELECT d.draft_id FROM publishing_drafts d
        JOIN placement_tasks t ON t.task_id = d.task_id
        WHERE t.store_id = ?
      )
    `).run(storeId);
    database.prepare("DELETE FROM store_media WHERE store_id = ?").run(storeId);
    database.prepare(`
      DELETE FROM publishing_drafts WHERE task_id IN (
        SELECT task_id FROM placement_tasks WHERE store_id = ?
      )
    `).run(storeId);
    database.prepare("DELETE FROM placement_tasks WHERE store_id = ?").run(storeId);
    database.prepare("DELETE FROM store_category_mappings WHERE store_id = ?").run(storeId);
    database.prepare("DELETE FROM platform_rule_versions WHERE store_id = ?").run(storeId);
    database.prepare("DELETE FROM target_store_idempotency WHERE store_id = ?").run(storeId);
    database.prepare("DELETE FROM target_stores WHERE store_id = ?").run(storeId);
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
  rmSync(
    targetStoreProfileDirectory(dataDir, store.platform, store.platformStoreId, storeId),
    { recursive: true, force: true },
  );
}

export function ensureTargetStoreCanBeDeleted(database: DatabaseSync, storeId: string) {
  const store = getStore(database, storeId);
  const submitted = database.prepare(`
    SELECT COUNT(*) AS count FROM publication_attempts WHERE store_id = ?
  `).get(storeId) as { count: number };
  if (Number(submitted.count) > 0) {
    throw new PublishingRequestError(
      "store_has_publishing_history",
      `This store already has ${Number(submitted.count)} publication attempt(s); delete them before removing the store.`,
      409,
    );
  }
  return store;
}

export interface TargetStoreConnectionResult {
  storeId: string;
  /**
   * 连接结果。恢复了持久恢复流程时这里是店铺服务给出的稳定恢复状态；
   * 旧平台仍然是直接连接的 connected / needs_login / store_mismatch。
   */
  status: "connected" | "needs_login" | "store_mismatch"
    | "waiting_login" | "identity_mismatch" | "needs_attention" | "proxy_unavailable" | "cancelled";
  /** 店铺服务启动的持久恢复流程；只有还在等待人工登录的场景才有这一项。 */
  recovery?: StoreConnectionRecoveryView;
}

export async function connectTargetStore(
  database: DatabaseSync,
  dataDir: string,
  adapters: PublishingAdapters,
  storeId: string,
  now = new Date(),
  storeService?: StoreServiceClient,
): Promise<TargetStoreConnectionResult> {
  const store = getStore(database, storeId);
  // SHEIN 店铺的连接由店铺服务拥有。这里只启动或复用它的恢复流程并立即返回，
  // 不在这个请求里等待人工登录，也不再把结果当成发布服务的权威连接状态。
  if (store.platform === "shein-us-marketplace" && storeService) {
    const recovery = await storeService.startConnectionRecovery(storeId);
    // 店铺服务的恢复状态本身就是稳定状态码：identity_mismatch 表示打开了别的店铺，
    // 必须和登录失效区分开，界面再按状态码给出中文说明。
    return {
      storeId,
      status: recovery.status,
      recovery,
    };
  }
  // 没有配置店铺服务时（旧平台，或单独运行发布服务的兼容模式）保留原来的直接连接：
  // 那条路径仍然会等完登录预算，所以它不是 SHEIN 在标准部署下的连接方式。
  const status = await withTargetStoreProfile(database, storeId, now, () =>
    adapters[store.platform].connect({
      storeId,
      platformStoreId: store.platformStoreId,
      profileDirectory: targetStoreProfileDirectory(
        dataDir, store.platform, store.platformStoreId, storeId,
      ),
      visible: true,
      maxPages: 2,
    }));
  if (status === "store_mismatch") {
    database.prepare(`
      UPDATE target_stores SET connection_status = 'needs_login' WHERE store_id = ?
    `).run(storeId);
    await mirrorStoreConnection(storeService, storeId, "needs_login");
    throw new PublishingRequestError(
      "store_identity_mismatch",
      "The logged-in SHEIN store does not match the configured store ID.",
      409,
    );
  }
  database.prepare(`
    UPDATE target_stores SET connection_status = ? WHERE store_id = ?
  `).run(status, storeId);
  await mirrorStoreConnection(storeService, storeId, status === "connected" ? "connected" : "needs_login");
  if (status === "connected") {
    database.prepare(`
      UPDATE placement_tasks SET status = 'awaiting_category'
      WHERE store_id = ? AND status = 'awaiting_connection'
    `).run(storeId);
    database.prepare(`
      UPDATE publication_attempts SET status = 'queued', execution_state = NULL, platform_reason = NULL,
        next_attempt_at = NULL, locked_by = NULL, locked_at = NULL, heartbeat_at = NULL
      WHERE store_id = ? AND status = 'awaiting_connection'
    `).run(storeId);
  }
  return { storeId, status };
}

// 旧平台（例如 AliExpress）还没有店铺服务，直接连接的结果要回写一份，
// 否则店铺管理页和发布流程会对同一家店显示不同状态。SHEIN 的连接由店铺服务拥有，
// 不再走这条兼容回写。
async function mirrorStoreConnection(
  storeService: StoreServiceClient | undefined,
  storeId: string,
  status: "connected" | "needs_login",
): Promise<void> {
  if (!storeService) return;
  try {
    await storeService.setConnectionStatus(storeId, status);
  } catch {
    // 回写失败不影响本次登录结果；登录状态仍以发布服务为准，下次连接会再次尝试回写。
  }
}

export async function readTargetStoreRules(
  database: DatabaseSync,
  dataDir: string,
  adapters: PublishingAdapters,
  storeId: string,
  categoryId: unknown,
  now: Date,
  options: { scope?: "publication" | "catalog"; categoryLabel?: string } = {},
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
      platformStoreId: store.platformStoreId,
      categoryId,
      profileDirectory: targetStoreProfileDirectory(
        dataDir, store.platform, store.platformStoreId, storeId,
      ),
      ...(options.scope ? { scope: options.scope } : {}),
      ...(options.categoryLabel ? { categoryLabel: options.categoryLabel } : {}),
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
      UPDATE placement_tasks SET rule_version_id = ?
      WHERE store_id = ? AND category_id = ? AND rule_version_id <> ?
    `).run(ruleVersionId, storeId, categoryId, ruleVersionId);
  }
  // 每次读到规则都按最新规则重判草稿状态：规则内容没变时草稿也可能已经可以发布，
  // 一律保留旧的 needs_input 会让确认发布一直失败。
  refreshDraftStatuses(database, storeId, categoryId);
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
  platformStoreId: string;
  status: string;
} {
  const row = database.prepare(`
    SELECT platform, platform_store_id AS platformStoreId,
      connection_status AS status FROM target_stores WHERE store_id = ?
  `).get(storeId) as {
    platform: TargetPlatform;
    platformStoreId: string;
    status: string;
  } | undefined;
  if (!row) throw new PublishingRequestError("not_found", "The target store does not exist.", 404);
  return row;
}

export function targetStoreProfileDirectory(
  dataDir: string,
  platform: TargetPlatform,
  platformStoreId: string,
  storeId: string,
): string {
  if (platform !== "shein-us-marketplace") {
    return join(dataDir, "profiles", storeId);
  }
  const safeId = /^[A-Za-z0-9_-]+$/.test(platformStoreId)
    ? platformStoreId
    : createHash("sha256").update(platformStoreId).digest("hex").slice(0, 16);
  return join(dataDir, "profiles", `shein-${safeId}`);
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
    if (rules.parserVersion.startsWith("shein-women-shoes-") && (!field.label || !field.control)) {
      throw new PublishingRequestError(
        "platform_rules_unrecognized",
        "SHEIN field labels and controls are required.",
        422,
      );
    }
    if (field.options && new Set(field.options).size !== field.options.length) {
      throw new PublishingRequestError(
        "platform_rules_unrecognized",
        "Platform field options are invalid.",
        422,
      );
    }
    ids.add(field.id);
  }
}
