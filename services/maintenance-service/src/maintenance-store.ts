import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { MaintenanceStore, OnlineProductList } from "./maintenance-types.js";

export type TaskStatus = "queued" | "running" | "completed" | "waiting_connection" | "failed";
export type ProductStatus = "queued" | "running" | "succeeded" | "reviewing" | "skipped" | "failed" | "result_unknown";

interface TaskRow {
  taskId: string;
  idempotencyKey: string;
  status: TaskStatus;
  sourceSize: string;
  targetSize: string;
  createdAt: string;
  updatedAt: string;
}

interface StoreRow {
  taskId: string;
  storeId: string;
  name: string;
  storeOrder: number;
  status: string;
  expectedCount: number | null;
  scannedAt: string | null;
  reason: string | null;
}

interface ProductRow {
  taskId: string;
  storeId: string;
  spu: string;
  itemCode: string;
  title: string | null;
  status: ProductStatus;
  reasonCode: string | null;
  reason: string | null;
  sourceJson: string | null;
  targetJson: string | null;
  verificationJson: string | null;
  receipt: string | null;
  submittedAt: string | null;
  updatedAt: string;
}

export function migrateMaintenance(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS maintenance_tasks (
      task_id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL,
      source_size TEXT NOT NULL,
      target_size TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS maintenance_task_stores (
      task_id TEXT NOT NULL,
      store_id TEXT NOT NULL,
      name TEXT NOT NULL,
      store_order INTEGER NOT NULL,
      status TEXT NOT NULL,
      expected_count INTEGER,
      scanned_at TEXT,
      reason TEXT,
      PRIMARY KEY (task_id, store_id)
    );
    CREATE TABLE IF NOT EXISTS maintenance_task_products (
      task_id TEXT NOT NULL,
      store_id TEXT NOT NULL,
      spu TEXT NOT NULL,
      item_code TEXT NOT NULL,
      title TEXT,
      status TEXT NOT NULL,
      reason_code TEXT,
      reason TEXT,
      source_json TEXT,
      target_json TEXT,
      verification_json TEXT,
      receipt TEXT,
      submitted_at TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (task_id, store_id, spu)
    );
    CREATE INDEX IF NOT EXISTS maintenance_products_status_idx
      ON maintenance_task_products(task_id, status);
  `);
  for (const statement of [
    "ALTER TABLE maintenance_task_products ADD COLUMN verification_json TEXT",
    "ALTER TABLE maintenance_task_products ADD COLUMN receipt TEXT",
  ]) {
    try {
      database.exec(statement);
    } catch {
      // 新表已包含字段；旧库只在字段尚不存在时执行成功。
    }
  }
}

export function createTask(
  database: DatabaseSync,
  idempotencyKey: string,
  stores: MaintenanceStore[],
  now: Date,
): { taskId: string; idempotent: boolean } {
  const existing = database.prepare(`
    SELECT task_id AS taskId FROM maintenance_tasks WHERE idempotency_key = ?
  `).get(idempotencyKey) as { taskId: string } | undefined;
  if (existing) return { taskId: existing.taskId, idempotent: true };
  const taskId = randomUUID();
  const timestamp = now.toISOString();
  database.exec("BEGIN");
  try {
    database.prepare(`
      INSERT INTO maintenance_tasks (
        task_id, idempotency_key, status, source_size, target_size, created_at, updated_at
      ) VALUES (?, ?, 'queued', 'CN32', 'CN46', ?, ?)
    `).run(taskId, idempotencyKey, timestamp, timestamp);
    const insertStore = database.prepare(`
      INSERT INTO maintenance_task_stores (task_id, store_id, name, store_order, status)
      VALUES (?, ?, ?, ?, 'queued')
    `);
    stores.forEach((store, index) => insertStore.run(taskId, store.storeId, store.name, index));
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
  return { taskId, idempotent: false };
}

export function setTaskStatus(database: DatabaseSync, taskId: string, status: TaskStatus, now: Date): void {
  database.prepare(`UPDATE maintenance_tasks SET status = ?, updated_at = ? WHERE task_id = ?`)
    .run(status, now.toISOString(), taskId);
}

export function listResumableTaskIds(database: DatabaseSync): string[] {
  return (database.prepare(`
    SELECT task_id AS taskId FROM maintenance_tasks
    WHERE status IN ('queued', 'running', 'waiting_connection')
    ORDER BY created_at
  `).all() as unknown as Array<{ taskId: string }>).map((row) => row.taskId);
}

export function listTaskStores(database: DatabaseSync, taskId: string): StoreRow[] {
  return database.prepare(`
    SELECT task_id AS taskId, store_id AS storeId, name, store_order AS storeOrder,
      status, expected_count AS expectedCount, scanned_at AS scannedAt, reason
    FROM maintenance_task_stores WHERE task_id = ? ORDER BY store_order
  `).all(taskId) as unknown as StoreRow[];
}

export function recordStoreScan(
  database: DatabaseSync,
  taskId: string,
  storeId: string,
  list: OnlineProductList,
  now: Date,
): void {
  database.exec("BEGIN");
  try {
    database.prepare(`
      UPDATE maintenance_task_stores
      SET status = 'running', expected_count = ?, scanned_at = ?, reason = NULL
      WHERE task_id = ? AND store_id = ?
    `).run(list.expectedCount, list.scannedAt, taskId, storeId);
    const insert = database.prepare(`
      INSERT INTO maintenance_task_products (
        task_id, store_id, spu, item_code, title, status, reason_code, reason, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(task_id, store_id, spu) DO UPDATE SET
        item_code = excluded.item_code,
        title = excluded.title
    `);
    const findPrior = database.prepare(`
      SELECT status, reason FROM maintenance_task_products
      WHERE task_id <> ? AND store_id = ? AND spu = ?
        AND status IN ('queued', 'running', 'reviewing', 'result_unknown')
      ORDER BY updated_at DESC
      LIMIT 1
    `);
    for (const product of list.items) {
      const prior = findPrior.get(taskId, storeId, product.spu) as {
        status: ProductStatus;
        reason: string | null;
      } | undefined;
      const duplicate = priorProductStatus(prior);
      insert.run(
        taskId,
        storeId,
        product.spu,
        product.itemCode,
        product.title ?? null,
        duplicate.status,
        duplicate.reasonCode,
        duplicate.reason,
        now.toISOString(),
      );
    }
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function priorProductStatus(prior: { status: ProductStatus; reason: string | null } | undefined): {
  status: ProductStatus;
  reasonCode: string | null;
  reason: string | null;
} {
  if (!prior) return { status: "queued", reasonCode: null, reason: null };
  if (prior.status === "reviewing") {
    return {
      status: "reviewing",
      reasonCode: "prior_submission_reviewing",
      reason: prior.reason ?? "同一店铺商品已有补码提交正在审核。",
    };
  }
  if (prior.status === "result_unknown") {
    return {
      status: "result_unknown",
      reasonCode: "prior_submission_result_unknown",
      reason: prior.reason ?? "同一店铺商品已有补码提交结果未知，请先人工核对。",
    };
  }
  return {
    status: "skipped",
    reasonCode: "overlapping_cn46_task",
    reason: "同一店铺商品正在另一个补码任务中处理。",
  };
}

export function listPendingProducts(database: DatabaseSync, taskId: string, storeId: string): ProductRow[] {
  return database.prepare(`
    SELECT task_id AS taskId, store_id AS storeId, spu, item_code AS itemCode, title,
      status, reason_code AS reasonCode, reason, source_json AS sourceJson,
      target_json AS targetJson, verification_json AS verificationJson, receipt,
      submitted_at AS submittedAt, updated_at AS updatedAt
    FROM maintenance_task_products
    WHERE task_id = ? AND store_id = ? AND status IN ('queued', 'running')
    ORDER BY rowid
  `).all(taskId, storeId) as unknown as ProductRow[];
}

export function setProductStatus(
  database: DatabaseSync,
  row: Pick<ProductRow, "taskId" | "storeId" | "spu">,
  status: ProductStatus,
  now: Date,
  detail: {
    reasonCode?: string;
    reason?: string;
    source?: unknown;
    target?: unknown;
    verification?: unknown;
    receipt?: string;
    submitted?: boolean;
  } = {},
): void {
  database.prepare(`
    UPDATE maintenance_task_products SET status = ?, reason_code = ?, reason = ?,
      source_json = COALESCE(?, source_json), target_json = COALESCE(?, target_json),
      verification_json = COALESCE(?, verification_json), receipt = COALESCE(?, receipt),
      submitted_at = CASE WHEN ? = 1 THEN ? ELSE submitted_at END, updated_at = ?
    WHERE task_id = ? AND store_id = ? AND spu = ?
  `).run(
    status,
    detail.reasonCode ?? null,
    detail.reason ?? null,
    detail.source === undefined ? null : JSON.stringify(detail.source),
    detail.target === undefined ? null : JSON.stringify(detail.target),
    detail.verification === undefined ? null : JSON.stringify(detail.verification),
    detail.receipt ?? null,
    detail.submitted ? 1 : 0,
    now.toISOString(),
    now.toISOString(),
    row.taskId, row.storeId, row.spu,
  );
}

export function setStoreStatus(
  database: DatabaseSync,
  taskId: string,
  storeId: string,
  status: string,
  reason?: string,
): void {
  database.prepare(`
    UPDATE maintenance_task_stores SET status = ?, reason = ? WHERE task_id = ? AND store_id = ?
  `).run(status, reason ?? null, taskId, storeId);
}

export function getTask(database: DatabaseSync, taskId: string) {
  const task = database.prepare(`
    SELECT task_id AS taskId, idempotency_key AS idempotencyKey, status,
      source_size AS sourceSize, target_size AS targetSize,
      created_at AS createdAt, updated_at AS updatedAt
    FROM maintenance_tasks WHERE task_id = ?
  `).get(taskId) as TaskRow | undefined;
  if (!task) return undefined;
  const products = database.prepare(`
    SELECT task_id AS taskId, store_id AS storeId, spu, item_code AS itemCode, title,
      status, reason_code AS reasonCode, reason, source_json AS sourceJson,
      target_json AS targetJson, verification_json AS verificationJson, receipt,
      submitted_at AS submittedAt, updated_at AS updatedAt
    FROM maintenance_task_products WHERE task_id = ? ORDER BY rowid
  `).all(taskId) as unknown as ProductRow[];
  const productViews = products.map((product) => ({
    taskId: product.taskId,
    storeId: product.storeId,
    spu: product.spu,
    itemCode: product.itemCode,
    title: product.title,
    status: product.status,
    reasonCode: product.reasonCode,
    reason: product.reason,
    source: parseJson(product.sourceJson),
    target: parseJson(product.targetJson),
    verification: parseJson(product.verificationJson),
    receipt: product.receipt,
    submittedAt: product.submittedAt,
    updatedAt: product.updatedAt,
  }));
  const stores = listTaskStores(database, taskId).map((store) => {
    const matching = productViews.filter((product) => product.storeId === store.storeId);
    return {
      storeId: store.storeId,
      name: store.name,
      order: Number(store.storeOrder),
      status: store.status,
      expectedCount: store.expectedCount,
      scannedAt: store.scannedAt,
      reason: store.reason,
      totals: totals(matching),
    };
  });
  return { ...task, totals: totals(productViews), stores, products: productViews };
}

function totals(products: Array<{ status: ProductStatus }>) {
  return {
    total: products.length,
    succeeded: products.filter((item) => item.status === "succeeded").length,
    reviewing: products.filter((item) => item.status === "reviewing").length,
    skipped: products.filter((item) => item.status === "skipped").length,
    failed: products.filter((item) => item.status === "failed").length,
    resultUnknown: products.filter((item) => item.status === "result_unknown").length,
    pending: products.filter((item) => item.status === "queued" || item.status === "running").length,
  };
}

function parseJson(value: string | null): unknown {
  return value ? JSON.parse(value) : null;
}
