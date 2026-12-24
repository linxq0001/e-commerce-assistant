import { randomUUID } from "node:crypto";
import type { SchemaDatabase, SchemaQueryable } from "../../db/schema-db.js";
import type { MaintenanceStore, OnlineProductList } from "./types.js";

export type TaskStatus =
  | "queued"
  | "running"
  | "completed"
  | "waiting_connection"
  | "failed"
  | "stop_requested"
  | "stopped";

export type ProductStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "reviewing"
  | "skipped"
  | "failed"
  | "result_unknown"
  | "stopped";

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

export async function migrateMaintenance(database: SchemaDatabase): Promise<void> {
  await database.exec(`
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
  await database.exec(`
    ALTER TABLE maintenance_task_products ADD COLUMN IF NOT EXISTS verification_json TEXT;
    ALTER TABLE maintenance_task_products ADD COLUMN IF NOT EXISTS receipt TEXT;
  `);
}

export async function createTask(
  database: SchemaDatabase,
  idempotencyKey: string,
  stores: MaintenanceStore[],
  now: Date,
): Promise<{ taskId: string; idempotent: boolean }> {
  return database.transaction(async (tx) => {
    const existing = await tx.queryOne<{ taskId: string }>(
      `SELECT task_id AS "taskId" FROM maintenance_tasks WHERE idempotency_key = $1`,
      [idempotencyKey],
    );
    if (existing) return { taskId: existing.taskId, idempotent: true };

    const storeIds = [...new Set(stores.map((store) => store.storeId))];
    if (storeIds.length > 0) {
      const placeholders = storeIds.map((_, index) => `$${index + 1}`).join(", ");
      const active = await tx.queryOne<{ taskId: string }>(
        `
          SELECT task.task_id AS "taskId"
          FROM maintenance_tasks AS task
          JOIN maintenance_task_stores AS store ON store.task_id = task.task_id
          WHERE task.status IN ('queued', 'running', 'waiting_connection', 'stop_requested')
            AND store.status NOT IN ('completed', 'failed', 'stopped')
            AND store.store_id IN (${placeholders})
          ORDER BY task.created_at, task.ctid
          LIMIT 1
        `,
        storeIds,
      );
      if (active) return { taskId: active.taskId, idempotent: true };
    }

    const taskId = randomUUID();
    const timestamp = now.toISOString();
    await tx.execute(
      `
        INSERT INTO maintenance_tasks (
          task_id, idempotency_key, status, source_size, target_size, created_at, updated_at
        ) VALUES ($1, $2, 'queued', 'CN32', 'CN46', $3, $4)
      `,
      [taskId, idempotencyKey, timestamp, timestamp],
    );
    for (let index = 0; index < stores.length; index += 1) {
      const store = stores[index]!;
      await tx.execute(
        `
          INSERT INTO maintenance_task_stores (task_id, store_id, name, store_order, status)
          VALUES ($1, $2, $3, $4, 'queued')
        `,
        [taskId, store.storeId, store.name, index],
      );
    }
    return { taskId, idempotent: false };
  });
}

export async function setTaskStatus(
  database: SchemaQueryable,
  taskId: string,
  status: TaskStatus,
  now: Date,
): Promise<void> {
  await database.execute(
    `UPDATE maintenance_tasks SET status = $1, updated_at = $2 WHERE task_id = $3`,
    [status, now.toISOString(), taskId],
  );
}

export async function taskStatus(
  database: SchemaQueryable,
  taskId: string,
): Promise<TaskStatus | undefined> {
  const row = await database.queryOne<{ status: TaskStatus }>(
    `SELECT status FROM maintenance_tasks WHERE task_id = $1`,
    [taskId],
  );
  return row?.status;
}

export async function requestTaskStop(
  database: SchemaQueryable,
  taskId: string,
  now: Date,
): Promise<TaskStatus | undefined> {
  const status = await taskStatus(database, taskId);
  if (!status || ["completed", "failed", "stopped"].includes(status)) return status;
  await database.execute(
    `
      UPDATE maintenance_tasks
      SET status = 'stop_requested', updated_at = $1
      WHERE status IN ('queued', 'running', 'waiting_connection', 'stop_requested')
        AND EXISTS (
          SELECT 1
          FROM maintenance_task_stores AS requested_store
          JOIN maintenance_task_stores AS candidate_store
            ON candidate_store.store_id = requested_store.store_id
          WHERE requested_store.task_id = $2
            AND candidate_store.task_id = maintenance_tasks.task_id
        )
    `,
    [now.toISOString(), taskId],
  );
  return "stop_requested";
}

export async function listStopRequestedTaskIds(
  database: SchemaDatabase,
): Promise<string[]> {
  const rows = await database.query<{ taskId: string }>(
    `
      SELECT task_id AS "taskId" FROM maintenance_tasks
      WHERE status = 'stop_requested'
      ORDER BY created_at, ctid
    `,
  );
  return rows.map((row) => row.taskId);
}

export async function finalizeTaskStop(
  database: SchemaDatabase,
  taskId: string,
  now: Date,
): Promise<void> {
  const timestamp = now.toISOString();
  await database.transaction(async (tx) => {
    await tx.execute(
      `
        UPDATE maintenance_task_products
        SET status = 'stopped', reason_code = 'task_stopped', reason = '任务已由用户停止。', updated_at = $1
        WHERE task_id = $2 AND status IN ('queued', 'running')
      `,
      [timestamp, taskId],
    );
    await tx.execute(
      `
        UPDATE maintenance_task_stores
        SET status = 'stopped', reason = COALESCE(reason, '任务已由用户停止。')
        WHERE task_id = $1 AND status NOT IN ('completed', 'failed')
      `,
      [taskId],
    );
    await tx.execute(
      `UPDATE maintenance_tasks SET status = 'stopped', updated_at = $1 WHERE task_id = $2`,
      [timestamp, taskId],
    );
  });
}

export async function listResumableTaskIds(
  database: SchemaQueryable,
): Promise<string[]> {
  const rows = await database.query<{ taskId: string }>(
    `
      SELECT task_id AS "taskId" FROM maintenance_tasks
      WHERE status IN ('queued', 'running', 'waiting_connection')
      ORDER BY created_at
    `,
  );
  return rows.map((row) => row.taskId);
}

export async function stopUnattendedTasks(
  database: SchemaDatabase,
  now: Date,
): Promise<void> {
  const taskIds = new Set([
    ...(await listResumableTaskIds(database)),
    ...(await listStopRequestedTaskIds(database)),
  ]);
  for (const taskId of taskIds) {
    await finalizeTaskStop(database, taskId, now);
  }
}

export async function listTaskStores(
  database: SchemaQueryable,
  taskId: string,
): Promise<StoreRow[]> {
  return database.query<StoreRow & Record<string, unknown>>(
    `
      SELECT task_id AS "taskId", store_id AS "storeId", name, store_order AS "storeOrder",
        status, expected_count AS "expectedCount", scanned_at AS "scannedAt", reason
      FROM maintenance_task_stores WHERE task_id = $1 ORDER BY store_order
    `,
    [taskId],
  );
}

export async function recordStoreScan(
  database: SchemaDatabase,
  taskId: string,
  storeId: string,
  list: OnlineProductList,
  now: Date,
): Promise<void> {
  await database.transaction(async (tx) => {
    await tx.execute(
      `
        UPDATE maintenance_task_stores
        SET status = 'running', expected_count = $1, scanned_at = $2, reason = NULL
        WHERE task_id = $3 AND store_id = $4
      `,
      [list.expectedCount, list.scannedAt, taskId, storeId],
    );
    for (const product of list.items) {
      const prior = await tx.queryOne<{ status: ProductStatus; reason: string | null }>(
        `
          SELECT product.status, product.reason
          FROM maintenance_task_products AS product
          JOIN maintenance_tasks AS task ON task.task_id = product.task_id
          WHERE product.task_id <> $1 AND product.store_id = $2 AND product.spu = $3
            AND (
              product.status IN ('reviewing', 'result_unknown')
              OR (
                product.status IN ('queued', 'running')
                AND task.status IN ('queued', 'running', 'waiting_connection', 'stop_requested')
              )
            )
          ORDER BY product.updated_at DESC
          LIMIT 1
        `,
        [taskId, storeId, product.spu],
      );
      const duplicate = priorProductStatus(prior);
      await tx.execute(
        `
          INSERT INTO maintenance_task_products (
            task_id, store_id, spu, item_code, title, status, reason_code, reason, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
          ON CONFLICT(task_id, store_id, spu) DO UPDATE SET
            item_code = excluded.item_code,
            title = excluded.title
        `,
        [
          taskId,
          storeId,
          product.spu,
          product.itemCode,
          product.title ?? null,
          duplicate.status,
          duplicate.reasonCode,
          duplicate.reason,
          now.toISOString(),
        ],
      );
    }
  });
}

function priorProductStatus(
  prior: { status: ProductStatus; reason: string | null } | undefined,
): {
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

export async function listPendingProducts(
  database: SchemaDatabase,
  taskId: string,
  storeId: string,
): Promise<ProductRow[]> {
  return database.query<ProductRow & Record<string, unknown>>(
    `
      SELECT task_id AS "taskId", store_id AS "storeId", spu, item_code AS "itemCode", title,
        status, reason_code AS "reasonCode", reason, source_json AS "sourceJson",
        target_json AS "targetJson", verification_json AS "verificationJson", receipt,
        submitted_at AS "submittedAt", updated_at AS "updatedAt"
      FROM maintenance_task_products
      WHERE task_id = $1 AND store_id = $2 AND status IN ('queued', 'running')
      ORDER BY ctid
    `,
    [taskId, storeId],
  );
}

export async function setProductStatus(
  database: SchemaQueryable,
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
): Promise<void> {
  await database.execute(
    `
      UPDATE maintenance_task_products SET status = $1, reason_code = $2, reason = $3,
        source_json = COALESCE($4, source_json), target_json = COALESCE($5, target_json),
        verification_json = COALESCE($6, verification_json), receipt = COALESCE($7, receipt),
        submitted_at = CASE WHEN $8 = 1 THEN $9 ELSE submitted_at END, updated_at = $10
      WHERE task_id = $11 AND store_id = $12 AND spu = $13
    `,
    [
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
      row.taskId,
      row.storeId,
      row.spu,
    ],
  );
}

export async function setStoreStatus(
  database: SchemaQueryable,
  taskId: string,
  storeId: string,
  status: string,
  reason?: string,
): Promise<void> {
  await database.execute(
    `UPDATE maintenance_task_stores SET status = $1, reason = $2 WHERE task_id = $3 AND store_id = $4`,
    [status, reason ?? null, taskId, storeId],
  );
}

export async function listTasks(database: SchemaDatabase, limit = 10) {
  const clamped = Math.max(1, Math.min(limit, 50));
  const rows = await database.query<{ taskId: string }>(
    `
      SELECT task_id AS "taskId"
      FROM maintenance_tasks
      ORDER BY created_at DESC, ctid DESC
      LIMIT $1
    `,
    [clamped],
  );
  const tasks = await Promise.all(rows.map((row) => getTask(database, row.taskId)));
  return tasks.filter((task): task is NonNullable<typeof task> => Boolean(task));
}

export async function getTask(database: SchemaDatabase, taskId: string) {
  const task = await database.queryOne<TaskRow & Record<string, unknown>>(
    `
      SELECT task_id AS "taskId", idempotency_key AS "idempotencyKey", status,
        source_size AS "sourceSize", target_size AS "targetSize",
        created_at AS "createdAt", updated_at AS "updatedAt"
      FROM maintenance_tasks WHERE task_id = $1
    `,
    [taskId],
  );
  if (!task) return undefined;
  const [products, taskStores] = await Promise.all([
    database.query<ProductRow & Record<string, unknown>>(
      `
        SELECT task_id AS "taskId", store_id AS "storeId", spu, item_code AS "itemCode", title,
          status, reason_code AS "reasonCode", reason, source_json AS "sourceJson",
          target_json AS "targetJson", verification_json AS "verificationJson", receipt,
          submitted_at AS "submittedAt", updated_at AS "updatedAt"
        FROM maintenance_task_products WHERE task_id = $1 ORDER BY ctid
      `,
      [taskId],
    ),
    listTaskStores(database, taskId),
  ]);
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
  const stores = taskStores.map((store) => {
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
    stopped: products.filter((item) => item.status === "stopped").length,
    pending: products.filter((item) => item.status === "queued" || item.status === "running").length,
  };
}

function parseJson(value: string | null): unknown {
  return value ? JSON.parse(value) : null;
}
