import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { PublishingRequestError } from "./target-store.js";
import { hashJson } from "./json-hash.js";

interface ClaimTarget {
  importedProductId: string;
  storeId: string;
  categoryId?: string;
}

export function listPlacementTasks(database: DatabaseSync, limit = 100) {
  return database.prepare(`
    SELECT task.task_id AS taskId, task.imported_product_id AS importedProductId,
      task.store_id AS storeId, task.category_id AS categoryId, task.status,
      draft.draft_id AS draftId, task.created_at AS createdAt
    FROM placement_tasks task
    LEFT JOIN publishing_drafts draft ON draft.task_id = task.task_id
    ORDER BY task.created_at DESC, task.rowid DESC LIMIT ?
  `).all(Number.isFinite(limit) ? Math.min(500, Math.max(1, limit)) : 100);
}

export function claimImportedProducts(
  database: DatabaseSync,
  body: unknown,
  idempotencyKey: string,
  now: Date,
  randomInventory: () => number,
  dataDir: string,
) {
  const targets = (body as { targets?: unknown })?.targets;
  if (!Array.isArray(targets) || targets.length === 0 || targets.length > 1_000) {
    throw new PublishingRequestError("invalid_request", "Provide claim targets.", 400);
  }
  const parsed = targets.map(parseTarget);
  const requestHash = hashJson(parsed);
  const replay = database.prepare(`
    SELECT request_hash AS requestHash, response_json AS responseJson
    FROM claim_idempotency WHERE idempotency_key = ?
  `).get(idempotencyKey) as { requestHash: string; responseJson: string } | undefined;
  if (replay) {
    if (replay.requestHash !== requestHash) {
      throw new PublishingRequestError("idempotency_key_reused", "The idempotency key was reused.", 409);
    }
    return { ...JSON.parse(replay.responseJson), idempotent: true };
  }
  const createdDirectories: string[] = [];
  database.exec("BEGIN IMMEDIATE;");
  try {
    const items = parsed.map((target, index) => claimTarget(
      database, target, index, now, randomInventory, dataDir, createdDirectories,
    ));
    const response = { items };
    database.prepare(`
      INSERT INTO claim_idempotency (idempotency_key, request_hash, response_json)
      VALUES (?, ?, ?)
    `).run(idempotencyKey, requestHash, JSON.stringify(response));
    database.exec("COMMIT;");
    return { ...response, idempotent: false };
  } catch (error) {
    database.exec("ROLLBACK;");
    cleanupDirectories(createdDirectories);
    throw error;
  }
}

function claimTarget(
  database: DatabaseSync,
  target: ClaimTarget,
  index: number,
  now: Date,
  randomInventory: () => number,
  dataDir: string,
  createdDirectories: string[],
) {
  const savepoint = `claim_target_${index}`;
  const targetDirectories: string[] = [];
  database.exec(`SAVEPOINT ${savepoint};`);
  try {
    const result = claimOne(
      database, target, now, randomInventory, dataDir, targetDirectories,
    );
    database.exec(`RELEASE ${savepoint};`);
    createdDirectories.push(...targetDirectories);
    return { ok: true as const, ...result };
  } catch (error) {
    database.exec(`ROLLBACK TO ${savepoint}; RELEASE ${savepoint};`);
    cleanupDirectories(targetDirectories);
    if (!(error instanceof PublishingRequestError)) throw error;
    return {
      ok: false as const,
      importedProductId: target.importedProductId,
      storeId: target.storeId,
      code: error.code,
      detail: error.message,
    };
  }
}

export function confirmPlacementTaskCategory(
  database: DatabaseSync,
  taskId: string,
  body: unknown,
  now: Date,
  randomInventory: () => number,
  dataDir: string,
) {
  const categoryId = (body as { categoryId?: unknown })?.categoryId;
  if (typeof categoryId !== "string" || !categoryId) {
    throw new PublishingRequestError("invalid_request", "Category ID is required.", 400);
  }
  const createdDirectories: string[] = [];
  database.exec("BEGIN IMMEDIATE;");
  try {
    const result = completePlacementTask(
      database, taskId, categoryId, now, randomInventory, dataDir, createdDirectories,
    );
    database.exec("COMMIT;");
    return result;
  } catch (error) {
    database.exec("ROLLBACK;");
    cleanupDirectories(createdDirectories);
    throw error;
  }
}

function claimOne(
  database: DatabaseSync,
  target: ClaimTarget,
  now: Date,
  randomInventory: () => number,
  dataDir: string,
  createdDirectories: string[],
) {
  const existing = database.prepare(`
    SELECT t.task_id AS taskId, t.status, d.draft_id AS draftId
    FROM placement_tasks t LEFT JOIN publishing_drafts d ON d.task_id = t.task_id
    WHERE t.imported_product_id = ? AND t.store_id = ?
  `).get(target.importedProductId, target.storeId) as
    | { taskId: string; status: string; draftId: string | null }
    | undefined;
  if (existing) {
    const reusedCategory = target.categoryId
      ? undefined
      : reusableCategory(database, target.importedProductId, target.storeId);
    const categoryId = target.categoryId ?? reusedCategory;
    if (!existing.draftId && categoryId) {
      return {
        ...completePlacementTask(
          database, existing.taskId, categoryId, now,
          randomInventory, dataDir, createdDirectories,
        ),
        categoryReused: Boolean(reusedCategory),
        existing: true,
      };
    }
    return { ...existing, existing: true };
  }
  if (!database.prepare(`
    SELECT 1 FROM imported_products WHERE imported_product_id = ?
  `).get(target.importedProductId)) {
    throw new PublishingRequestError("not_found", "The imported product does not exist.", 404);
  }
  const store = database.prepare(`
    SELECT connection_status AS connectionStatus FROM target_stores WHERE store_id = ?
  `).get(target.storeId) as { connectionStatus: string } | undefined;
  if (!store) throw new PublishingRequestError("not_found", "The target store does not exist.", 404);
  const reusedCategory = target.categoryId
    ? undefined
    : reusableCategory(database, target.importedProductId, target.storeId);
  const categoryId = target.categoryId ?? reusedCategory;
  const taskId = randomUUID();
  if (store.connectionStatus !== "connected") {
    database.prepare(`
      INSERT INTO placement_tasks (
        task_id, imported_product_id, store_id, category_id, status, created_at
      ) VALUES (?, ?, ?, ?, 'awaiting_connection', ?)
    `).run(
      taskId, target.importedProductId, target.storeId,
      categoryId ?? null, now.toISOString(),
    );
    return { taskId, status: "awaiting_connection", draftId: null, existing: false };
  }
  database.prepare(`
    INSERT INTO placement_tasks (
      task_id, imported_product_id, store_id, category_id, status, created_at
    ) VALUES (?, ?, ?, ?, 'awaiting_category', ?)
  `).run(
    taskId, target.importedProductId, target.storeId,
    categoryId ?? null, now.toISOString(),
  );
  if (!categoryId) {
    return { taskId, status: "awaiting_category", draftId: null, existing: false };
  }
  return {
    ...completePlacementTask(
      database, taskId, categoryId, now,
      randomInventory, dataDir, createdDirectories,
    ),
    categoryReused: Boolean(reusedCategory),
    existing: false,
  };
}

function completePlacementTask(
  database: DatabaseSync,
  taskId: string,
  categoryId: string,
  now: Date,
  randomInventory: () => number,
  dataDir: string,
  createdDirectories: string[],
) {
  const task = database.prepare(`
    SELECT t.imported_product_id AS importedProductId, t.store_id AS storeId,
      s.connection_status AS connectionStatus, p.snapshot_json AS snapshotJson,
      s.defaults_json AS defaultsJson, p.storage_directory AS storageDirectory,
      d.draft_id AS draftId
    FROM placement_tasks t
    JOIN target_stores s ON s.store_id = t.store_id
    JOIN imported_products p ON p.imported_product_id = t.imported_product_id
    LEFT JOIN publishing_drafts d ON d.task_id = t.task_id
    WHERE t.task_id = ?
  `).get(taskId) as PlacementTaskContext | undefined;
  if (!task) throw new PublishingRequestError("not_found", "The placement task does not exist.", 404);
  if (task.draftId) return { taskId, status: "drafting", draftId: task.draftId };
  if (task.connectionStatus !== "connected") {
    throw new PublishingRequestError("store_connection_required", "Reconnect this store first.", 409);
  }
  const rule = database.prepare(`
    SELECT rule_version_id AS ruleVersionId, rules_json AS rulesJson
    FROM platform_rule_versions WHERE store_id = ? AND category_id = ?
    ORDER BY fetched_at DESC, rowid DESC LIMIT 1
  `).get(task.storeId, categoryId) as { ruleVersionId: string; rulesJson: string } | undefined;
  if (!rule) throw new PublishingRequestError("platform_rules_required", "Read current store rules first.", 409);
  const snapshot = JSON.parse(task.snapshotJson) as SnapshotForDraft;
  const draftId = randomUUID();
  const revisionId = randomUUID();
  const defaults = JSON.parse(task.defaultsJson) as Record<string, unknown>;
  const ruleSet = JSON.parse(rule.rulesJson) as { fields?: Array<{ id: string }> };
  const content = {
    title: { value: "", source: "snapshot_mapping" },
    description: { value: "", source: "snapshot_mapping" },
    sourceTitle: snapshot.content.sourceTitle.text,
    dynamicFields: Object.fromEntries((ruleSet.fields ?? []).map(({ id }) => [
      id,
      id === "brand"
        ? { value: "no-brand", source: "platform_rule" }
        : { value: "", source: "platform_rule" },
    ])),
    skus: snapshot.variants.skus.map((sku) => ({
      sourceSkuId: sku.sourceSkuId,
      storeSku: stableStoreSku(task.storeId, task.importedProductId, sku.sourceSkuId),
      storeSkuSource: "generated",
      name: "",
      nameSource: "snapshot_mapping",
      enabled: sku.enabled,
      inventory: Math.min(300, Math.max(100, Math.trunc(randomInventory()))),
      inventorySource: "generated",
      price: null,
      priceSource: "unconfirmed",
    })),
    defaults,
    defaultSources: Object.fromEntries(Object.keys(defaults).map((key) => [key, "store_default"])),
    media: deriveStoreMedia(dataDir, task, snapshot, draftId, createdDirectories),
  };
  database.prepare(`
    UPDATE placement_tasks SET category_id = ?, rule_version_id = ?, status = 'drafting'
    WHERE task_id = ?
  `).run(categoryId, rule.ruleVersionId, taskId);
  if (snapshot.standardCategoryId) {
    database.prepare(`
      INSERT INTO store_category_mappings (
        store_id, standard_category_id, category_id, updated_at
      ) VALUES (?, ?, ?, ?)
      ON CONFLICT(store_id, standard_category_id) DO UPDATE SET
        category_id = excluded.category_id,
        updated_at = excluded.updated_at
    `).run(task.storeId, snapshot.standardCategoryId, categoryId, now.toISOString());
  }
  database.prepare(`
    INSERT INTO publishing_drafts (draft_id, task_id, status, current_revision_id, created_at)
    VALUES (?, ?, 'needs_input', ?, ?)
  `).run(draftId, taskId, revisionId, now.toISOString());
  const insertMedia = database.prepare(`
    INSERT INTO store_media (
      store_media_id, draft_id, store_id, source_asset_ref,
      storage_path, width, height, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const media of content.media) {
    insertMedia.run(
      randomUUID(), draftId, task.storeId, media.sourceAssetRef,
      media.assetRef, media.width, media.height, now.toISOString(),
    );
  }
  database.prepare(`
    INSERT INTO draft_revisions (
      revision_id, draft_id, version, rule_version_id,
      content_hash, content_json, created_at
    ) VALUES (?, ?, 1, ?, ?, ?, ?)
  `).run(
    revisionId, draftId, rule.ruleVersionId,
    hashJson(content), JSON.stringify(content), now.toISOString(),
  );
  return { taskId, status: "drafting", draftId };
}

function deriveStoreMedia(
  dataDir: string,
  task: PlacementTaskContext,
  snapshot: SnapshotForDraft,
  draftId: string,
  createdDirectories: string[],
) {
  const directory = join(dataDir, "store-media", task.storeId, draftId);
  if (snapshot.media.length) createdDirectories.push(directory);
  return snapshot.media.map((media) => {
    const storagePath = `store-media/${task.storeId}/${draftId}/${media.assetRef}`;
    const finalPath = join(dataDir, storagePath);
    mkdirSync(dirname(finalPath), { recursive: true });
    copyFileSync(join(dataDir, "imports", task.storageDirectory, media.assetRef), finalPath);
    return {
      assetRef: storagePath,
      sourceAssetRef: media.assetRef,
      width: media.width,
      height: media.height,
    };
  });
}

interface PlacementTaskContext {
  importedProductId: string;
  storeId: string;
  connectionStatus: string;
  snapshotJson: string;
  defaultsJson: string;
  storageDirectory: string;
  draftId: string | null;
}

interface SnapshotForDraft {
  standardCategoryId?: string;
  content: { sourceTitle: { text: string } };
  variants: { skus: Array<{ sourceSkuId: string; enabled: boolean }> };
  media: Array<{ assetRef: string; width: number; height: number }>;
}

function reusableCategory(
  database: DatabaseSync,
  importedProductId: string,
  storeId: string,
): string | undefined {
  const row = database.prepare(`
    SELECT mapping.category_id AS categoryId
    FROM imported_products product
    JOIN store_category_mappings mapping
      ON mapping.store_id = ?
      AND mapping.standard_category_id = json_extract(product.snapshot_json, '$.standardCategoryId')
    WHERE product.imported_product_id = ?
      AND EXISTS (
        SELECT 1 FROM platform_rule_versions rules
        WHERE rules.store_id = mapping.store_id
          AND rules.category_id = mapping.category_id
      )
  `).get(storeId, importedProductId) as { categoryId: string } | undefined;
  return row?.categoryId;
}

function parseTarget(value: unknown): ClaimTarget {
  const target = value as Partial<ClaimTarget>;
  if (typeof target?.importedProductId !== "string" || typeof target.storeId !== "string") {
    throw new PublishingRequestError("invalid_request", "Every claim target needs product and store IDs.", 400);
  }
  return {
    importedProductId: target.importedProductId,
    storeId: target.storeId,
    ...(typeof target.categoryId === "string" ? { categoryId: target.categoryId } : {}),
  };
}

function stableStoreSku(storeId: string, productId: string, sourceSkuId: string): string {
  return `SKU-${createHash("sha256")
    .update(`${storeId}:${productId}:${sourceSkuId}`)
    .digest("hex").slice(0, 16).toUpperCase()}`;
}

function cleanupDirectories(directories: string[]): void {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
}
