import { randomUUID } from "node:crypto";
import {
  addColumnIfMissing,
  type SchemaDatabase,
  type SchemaQueryable,
} from "../../db/schema-db.js";
import { buildInboundWorkbookBytes } from "./inbound-excel.js";
import type {
  LogisticsInboundExport,
  LogisticsInboundExportRow,
  LogisticsInboundExportStatus,
  LogisticsNodeKey,
  LogisticsNodeStatus,
  LogisticsRefreshRun,
  LogisticsRefreshRunStatus,
  LogisticsSystem,
  ShopmellBindItemResult,
  ShopmellBindRun,
  ShopmellBindRunItem,
  ShopmellBindRunStatus,
} from "./types.js";

export type SyncTrigger = "manual";
export type RefreshTrigger = "manual" | "scheduled";
export type BindTrigger = "manual" | "export";
export type SyncRunStatus =
  | "queued"
  | "running"
  | "completed"
  | "completed_with_errors"
  | "needs_login"
  | "failed";

export const syncNodeDefinitions: ReadonlyArray<{
  key: LogisticsNodeKey;
  order: number;
  title: string;
}> = [
  { key: "collect_miaoshou", order: 1, title: "采集妙手物流" },
  { key: "sync_shopmell_orders", order: 2, title: "同步 ShopMell 店铺订单" },
  { key: "bind_shopmell_products", order: 3, title: "绑定 ShopMell 商品" },
  { key: "online_fulfill_shopmell", order: 4, title: "线上履行订单" },
  { key: "import_shopmell_inbound", order: 5, title: "导入 ShopMell 建立入库单" },
];

export async function migrateLogistics(database: SchemaDatabase): Promise<void> {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS logistics_connections (
      system TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      last_verified_at TEXT
    );
    CREATE TABLE IF NOT EXISTS logistics_sync_runs (
      run_id TEXT PRIMARY KEY,
      trigger_kind TEXT NOT NULL,
      status TEXT NOT NULL,
      source_count INTEGER NOT NULL DEFAULT 0,
      linked_count INTEGER NOT NULL DEFAULT 0,
      updated_count INTEGER NOT NULL DEFAULT 0,
      unchanged_count INTEGER NOT NULL DEFAULT 0,
      pending_count INTEGER NOT NULL DEFAULT 0,
      error_count INTEGER NOT NULL DEFAULT 0,
      error_detail TEXT,
      created_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS logistics_order_links (
      order_no TEXT PRIMARY KEY,
      purchase_order_no TEXT NOT NULL,
      shopmell_plan_no TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS logistics_sync_items (
      run_id TEXT NOT NULL,
      order_no TEXT NOT NULL,
      purchase_order_no TEXT NOT NULL,
      carrier TEXT NOT NULL,
      tracking TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      shopmell_plan_no TEXT,
      status TEXT NOT NULL,
      detail TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (run_id, order_no)
    );
    CREATE TABLE IF NOT EXISTS logistics_sync_nodes (
      run_id TEXT NOT NULL,
      node_key TEXT NOT NULL,
      node_order INTEGER NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      processed_count INTEGER NOT NULL DEFAULT 0,
      total_count INTEGER NOT NULL DEFAULT 0,
      summary TEXT,
      data_json TEXT,
      error_detail TEXT,
      started_at TEXT,
      completed_at TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (run_id, node_key)
    );
    CREATE TABLE IF NOT EXISTS logistics_inbound_exports (
      export_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL UNIQUE,
      file_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      row_count INTEGER NOT NULL,
      rows_json TEXT NOT NULL,
      import_status TEXT NOT NULL,
      import_detail TEXT,
      created_at TEXT NOT NULL,
      imported_at TEXT,
      logistics_refreshed_at TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS logistics_inbound_export_orders (
      order_no TEXT PRIMARY KEY,
      export_id TEXT NOT NULL,
      purchase_order_no TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS logistics_refresh_runs (
      refresh_id TEXT PRIMARY KEY,
      trigger_kind TEXT NOT NULL,
      status TEXT NOT NULL,
      checked_export_count INTEGER NOT NULL DEFAULT 0,
      checked_order_count INTEGER NOT NULL DEFAULT 0,
      updated_order_count INTEGER NOT NULL DEFAULT 0,
      shopmell_updated_count INTEGER NOT NULL DEFAULT 0,
      error_count INTEGER NOT NULL DEFAULT 0,
      error_detail TEXT,
      created_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS logistics_bind_runs (
      bind_id TEXT PRIMARY KEY,
      trigger_kind TEXT NOT NULL,
      export_id TEXT,
      status TEXT NOT NULL,
      total_item_count INTEGER NOT NULL DEFAULT 0,
      bound_count INTEGER NOT NULL DEFAULT 0,
      already_bound_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      skipped_count INTEGER NOT NULL DEFAULT 0,
      error_detail TEXT,
      created_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS logistics_bind_items (
      bind_id TEXT NOT NULL,
      item_key TEXT NOT NULL,
      order_no TEXT NOT NULL,
      order_sku TEXT NOT NULL,
      spu TEXT,
      matched_sku0 TEXT,
      matched_spsku TEXT,
      status TEXT NOT NULL,
      detail TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (bind_id, item_key)
    );
    CREATE TABLE IF NOT EXISTS logistics_settings (
      setting_key TEXT PRIMARY KEY,
      setting_value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS logistics_sync_runs_created_idx
      ON logistics_sync_runs(created_at);
    CREATE INDEX IF NOT EXISTS logistics_sync_items_status_idx
      ON logistics_sync_items(run_id, status);
    CREATE INDEX IF NOT EXISTS logistics_sync_nodes_run_idx
      ON logistics_sync_nodes(run_id, node_order);
    CREATE INDEX IF NOT EXISTS logistics_inbound_exports_created_idx
      ON logistics_inbound_exports(created_at DESC);
    CREATE INDEX IF NOT EXISTS logistics_inbound_export_orders_export_idx
      ON logistics_inbound_export_orders(export_id);
    CREATE INDEX IF NOT EXISTS logistics_refresh_runs_created_idx
      ON logistics_refresh_runs(created_at DESC);
    CREATE INDEX IF NOT EXISTS logistics_bind_runs_created_idx
      ON logistics_bind_runs(created_at DESC);
    CREATE INDEX IF NOT EXISTS logistics_bind_items_bind_idx
      ON logistics_bind_items(bind_id, status);
    CREATE INDEX IF NOT EXISTS logistics_order_links_plan_idx
      ON logistics_order_links(shopmell_plan_no);
  `);
  await ensureSharedShopmellPlanLinks(database);
  await addColumnIfMissing(database, "logistics_inbound_exports", "logistics_refreshed_at", "TEXT");
  await addColumnIfMissing(database, "logistics_inbound_export_orders", "purchase_order_no", "TEXT");
  await addColumnIfMissing(database, "logistics_inbound_exports", "deleted_at", "TEXT");
  await addColumnIfMissing(database, "logistics_inbound_exports", "file_content", "BYTEA");
  await addColumnIfMissing(database, "logistics_bind_runs", "fulfill_summary", "TEXT");

  const seedConnection = `
    INSERT INTO logistics_connections (system, status)
    VALUES ($1, 'not_connected')
    ON CONFLICT (system) DO NOTHING
  `;
  await database.execute(seedConnection, ["miaoshou"]);
  await database.execute(seedConnection, ["shopmell"]);
  await database.execute(`
    UPDATE logistics_sync_runs
    SET status = 'failed', error_detail = '服务重启前任务未完成，未自动重放外部写入。',
      completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
    WHERE status IN ('queued', 'running')
      AND NOT EXISTS (
        SELECT 1 FROM platform.jobs WHERE type = 'logistics.sync_run'
          AND status IN ('queued','running','paused_auth') AND payload->>'runId' = run_id
      )
  `);
  await database.execute(`
    UPDATE logistics_sync_nodes
    SET status = CASE WHEN status = 'running' THEN 'failed' ELSE 'skipped' END,
      error_detail = CASE WHEN status = 'running' THEN COALESCE(error_detail, '服务重启前节点未完成。') ELSE error_detail END,
      completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
    WHERE status IN ('pending', 'running')
      AND run_id IN (SELECT run_id FROM logistics_sync_runs WHERE status = 'failed')
  `);
  await database.execute(`
    UPDATE logistics_refresh_runs
    SET status = 'failed', error_detail = '服务重启前物流刷新任务未完成。',
      completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
    WHERE status IN ('queued', 'running')
      AND NOT EXISTS (
        SELECT 1 FROM platform.jobs WHERE type = 'logistics.refresh_run'
          AND status IN ('queued','running','paused_auth') AND payload->>'refreshId' = refresh_id
      )
  `);
  await database.execute(`
    UPDATE logistics_bind_runs
    SET status = 'failed', error_detail = '服务重启前 ShopMell 商品绑定任务未完成。',
      completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
    WHERE status IN ('queued', 'running')
      AND NOT EXISTS (
        SELECT 1 FROM platform.jobs WHERE type = 'logistics.bind_run'
          AND status IN ('queued','running','paused_auth') AND payload->>'bindId' = bind_id
      )
  `);
  const existingExports = await database.query<{
    exportId: string;
    rowsJson: string;
    createdAt: string;
  }>(`
    SELECT export_id AS "exportId", rows_json AS "rowsJson", created_at AS "createdAt"
    FROM logistics_inbound_exports WHERE deleted_at IS NULL
  `);
  for (const existingExport of existingExports) {
    for (const row of parseExportRows(existingExport.rowsJson)) {
      if (!row.orderNo) continue;
      const fallbackPurchaseNo =
        row.purchaseOrderNo?.trim()
        || (row.carrier === "xxx" && /^\d{12,}$/.test(row.tracking.trim()) ? row.tracking.trim() : null);
      await database.execute(
        `
          INSERT INTO logistics_inbound_export_orders (order_no, export_id, purchase_order_no, created_at)
          VALUES ($1, $2, $3, $4)
          ON CONFLICT (order_no) DO UPDATE SET
            purchase_order_no = COALESCE(logistics_inbound_export_orders.purchase_order_no, excluded.purchase_order_no)
        `,
        [row.orderNo, existingExport.exportId, fallbackPurchaseNo, existingExport.createdAt],
      );
    }
  }
}

async function ensureSharedShopmellPlanLinks(database: SchemaDatabase): Promise<void> {
  await database.exec(`
    ALTER TABLE logistics_order_links DROP CONSTRAINT IF EXISTS logistics_order_links_shopmell_plan_no_key;
    DROP INDEX IF EXISTS logistics_order_links_shopmell_plan_no_key;
  `);
}

export async function listConnections(database: SchemaQueryable) {
  return database.query(`
    SELECT system, status, last_verified_at AS "lastVerifiedAt"
    FROM logistics_connections ORDER BY system
  `);
}

export async function markConnection(
  database: SchemaQueryable,
  system: LogisticsSystem,
  status: "connected" | "needs_login",
  now: Date,
): Promise<void> {
  await database.execute(
    `
      UPDATE logistics_connections
      SET status = $1, last_verified_at = CASE WHEN $2 = 'connected' THEN $3 ELSE last_verified_at END
      WHERE system = $4
    `,
    [status, status, now.toISOString(), system],
  );
}

export async function createSyncRun(
  database: SchemaDatabase,
  trigger: SyncTrigger,
  now: Date,
): Promise<{ runId: string; reused: boolean }> {
  return database.transaction(async (tx) => {
    const active = await tx.queryOne<{ runId: string }>(`
      SELECT run_id AS "runId" FROM logistics_sync_runs
      WHERE status IN ('queued', 'running') ORDER BY created_at LIMIT 1
    `);
    if (active) return { runId: active.runId, reused: true };
    const runId = randomUUID();
    const timestamp = now.toISOString();
    await tx.execute(
      `
        INSERT INTO logistics_sync_runs (
          run_id, trigger_kind, status, created_at, updated_at
        ) VALUES ($1, $2, 'queued', $3, $4)
      `,
      [runId, trigger, timestamp, timestamp],
    );
    for (const node of syncNodeDefinitions) {
      await tx.execute(
        `
          INSERT INTO logistics_sync_nodes (
            run_id, node_key, node_order, title, status, updated_at
          ) VALUES ($1, $2, $3, $4, 'pending', $5)
        `,
        [runId, node.key, node.order, node.title, timestamp],
      );
    }
    return { runId, reused: false };
  });
}

export async function startSyncRun(
  database: SchemaQueryable,
  runId: string,
  now: Date,
): Promise<boolean> {
  const timestamp = now.toISOString();
  const result = await database.execute(
    `
      UPDATE logistics_sync_runs
      SET status = 'running', started_at = COALESCE(started_at, $1), updated_at = $2
      WHERE run_id = $3 AND status = 'queued'
    `,
    [timestamp, timestamp, runId],
  );
  return result.rowCount === 1;
}

export type RetrySyncPreparationResult =
  | { ok: true; runId: string; nodeKey: LogisticsNodeKey }
  | {
    ok: false;
    reason:
      | "sync_in_progress"
      | "run_not_found"
      | "node_not_found"
      | "no_failed_node"
      | "node_not_failed"
      | "missing_inbound_export";
    nodeKey?: LogisticsNodeKey;
  };

export async function prepareRetrySyncRun(
  database: SchemaDatabase,
  runId: string,
  requestedNodeKey: LogisticsNodeKey | undefined,
  now: Date,
): Promise<RetrySyncPreparationResult> {
  return database.transaction(async (tx) => {
    const active = await tx.queryOne<{ runId: string }>(`
      SELECT run_id AS "runId" FROM logistics_sync_runs
      WHERE status IN ('queued', 'running') ORDER BY created_at LIMIT 1
    `);
    if (active) {
      return { ok: false, reason: "sync_in_progress" };
    }
    const existingRun = await tx.queryOne<{ runId: string }>(
      `SELECT run_id AS "runId" FROM logistics_sync_runs WHERE run_id = $1 FOR UPDATE`,
      [runId],
    );
    if (!existingRun) {
      return { ok: false, reason: "run_not_found" };
    }
    if (
      await tx.queryOne(
        `SELECT 1 FROM logistics_inbound_exports WHERE run_id = $1 AND (deleted_at IS NOT NULL OR import_status IN ('imported', 'importing'))`,
        [runId],
      )
    ) {
      return { ok: false, reason: "missing_inbound_export" };
    }
    const timestamp = now.toISOString();
    for (const def of syncNodeDefinitions) {
      await tx.execute(
        `
          INSERT INTO logistics_sync_nodes (
            run_id, node_key, node_order, title, status, updated_at
          ) VALUES ($1, $2, $3, $4, 'pending', $5)
          ON CONFLICT (run_id, node_key) DO UPDATE SET
            node_order = excluded.node_order,
            title = excluded.title
        `,
        [runId, def.key, def.order, def.title, timestamp],
      );
    }
    const nodes = await tx.query<{
      nodeKey: LogisticsNodeKey;
      nodeOrder: number;
      status: LogisticsNodeStatus;
    }>(
      `
        SELECT node_key AS "nodeKey", node_order AS "nodeOrder", status
        FROM logistics_sync_nodes
        WHERE run_id = $1
        ORDER BY node_order
      `,
      [runId],
    );
    const targetNode = requestedNodeKey
      ? nodes.find((node) => node.nodeKey === requestedNodeKey)
      : nodes.find((node) => node.status === "failed");
    if (!targetNode) {
      return { ok: false, reason: requestedNodeKey ? "node_not_found" : "no_failed_node" };
    }
    if (targetNode.status !== "failed") {
      return { ok: false, reason: "node_not_failed", nodeKey: targetNode.nodeKey };
    }
    if (targetNode.nodeKey !== "collect_miaoshou") {
      const exportRow = await tx.queryOne<{ exportId: string }>(
        `SELECT export_id AS "exportId" FROM logistics_inbound_exports WHERE run_id = $1 AND deleted_at IS NULL`,
        [runId],
      );
      if (!exportRow) {
        return { ok: false, reason: "missing_inbound_export", nodeKey: targetNode.nodeKey };
      }
    }
    await tx.execute(
      `
        UPDATE logistics_sync_runs
        SET status = 'queued', error_detail = NULL, completed_at = NULL, updated_at = $1
        WHERE run_id = $2
      `,
      [timestamp, runId],
    );
    await tx.execute(
      `
        UPDATE logistics_sync_nodes
        SET status = 'completed',
          completed_at = COALESCE(completed_at, $1),
          updated_at = $1
        WHERE run_id = $2 AND node_order < $3 AND status = 'running'
      `,
      [timestamp, runId, targetNode.nodeOrder],
    );
    await tx.execute(
      `
        UPDATE logistics_sync_nodes
        SET status = 'pending',
          processed_count = 0,
          total_count = 0,
          summary = NULL,
          data_json = NULL,
          error_detail = NULL,
          started_at = NULL,
          completed_at = NULL,
          updated_at = $1
        WHERE run_id = $2 AND node_order >= $3
      `,
      [timestamp, runId, targetNode.nodeOrder],
    );
    return { ok: true, runId, nodeKey: targetNode.nodeKey };
  });
}

export async function clearSyncRunItems(database: SchemaQueryable, runId: string): Promise<void> {
  await database.execute(`DELETE FROM logistics_sync_items WHERE run_id = $1`, [runId]);
}

export async function recordSyncItem(
  database: SchemaQueryable,
  input: {
    runId: string;
    orderNo: string;
    purchaseOrderNo: string;
    carrier: string;
    tracking: string;
    quantity: number;
    planNo?: string;
    status: string;
    detail?: string;
  },
  now: Date,
): Promise<void> {
  await database.execute(
    `
      INSERT INTO logistics_sync_items (
        run_id, order_no, purchase_order_no, carrier, tracking, quantity,
        shopmell_plan_no, status, detail, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      ON CONFLICT (run_id, order_no) DO UPDATE SET
        purchase_order_no = EXCLUDED.purchase_order_no,
        carrier = EXCLUDED.carrier,
        tracking = EXCLUDED.tracking,
        quantity = EXCLUDED.quantity,
        shopmell_plan_no = EXCLUDED.shopmell_plan_no,
        status = EXCLUDED.status,
        detail = EXCLUDED.detail,
        updated_at = EXCLUDED.updated_at
    `,
    [
      input.runId,
      input.orderNo,
      input.purchaseOrderNo,
      input.carrier,
      input.tracking,
      input.quantity,
      input.planNo ?? null,
      input.status,
      input.detail ?? null,
      now.toISOString(),
    ],
  );
}

export interface LogisticsSyncNodeUpdateInput {
  runId: string;
  nodeKey: LogisticsNodeKey;
  status: LogisticsNodeStatus;
  processedCount?: number;
  totalCount?: number;
  summary?: string | null;
  data?: Record<string, unknown> | null;
  errorDetail?: string | null;
}

export async function updateSyncNode(
  database: SchemaQueryable,
  input: LogisticsSyncNodeUpdateInput,
  now: Date,
): Promise<void> {
  const definition = syncNodeDefinitions.find((item) => item.key === input.nodeKey);
  if (!definition) {
    throw new Error(`Unknown logistics node key: ${input.nodeKey}`);
  }
  const timestamp = now.toISOString();
  const startedAt =
    input.status === "running" || input.status === "completed" || input.status === "failed"
      ? timestamp
      : null;
  const completedAt =
    input.status === "completed" || input.status === "failed" || input.status === "skipped"
      ? timestamp
      : null;
  const dataJson =
    input.data === undefined ? undefined : input.data === null ? null : JSON.stringify(input.data);
  await database.execute(
    `
      INSERT INTO logistics_sync_nodes (
        run_id, node_key, node_order, title, status,
        processed_count, total_count, summary, data_json, error_detail,
        started_at, completed_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      ON CONFLICT (run_id, node_key) DO UPDATE SET
        status = excluded.status,
        processed_count = COALESCE($14, logistics_sync_nodes.processed_count),
        total_count = COALESCE($15, logistics_sync_nodes.total_count),
        summary = CASE WHEN $16 = 1 THEN excluded.summary ELSE logistics_sync_nodes.summary END,
        data_json = CASE WHEN $17 = 1 THEN excluded.data_json ELSE logistics_sync_nodes.data_json END,
        error_detail = CASE
          WHEN $18 = 1 THEN excluded.error_detail
          WHEN excluded.status IN ('pending', 'running', 'completed', 'skipped') THEN NULL
          ELSE logistics_sync_nodes.error_detail
        END,
        started_at = CASE
          WHEN excluded.status = 'pending' THEN NULL
          ELSE COALESCE(logistics_sync_nodes.started_at, excluded.started_at)
        END,
        completed_at = CASE
          WHEN excluded.status IN ('pending', 'running') THEN NULL
          ELSE COALESCE(excluded.completed_at, logistics_sync_nodes.completed_at)
        END,
        updated_at = excluded.updated_at
    `,
    [
      input.runId,
      input.nodeKey,
      definition.order,
      definition.title,
      input.status,
      input.processedCount ?? 0,
      input.totalCount ?? 0,
      input.summary ?? null,
      dataJson ?? null,
      input.errorDetail ?? null,
      startedAt,
      completedAt,
      timestamp,
      input.processedCount ?? null,
      input.totalCount ?? null,
      input.summary !== undefined ? 1 : 0,
      dataJson !== undefined ? 1 : 0,
      input.errorDetail !== undefined ? 1 : 0,
    ],
  );
}

export async function skipPendingNodes(
  database: SchemaQueryable,
  runId: string,
  summary: string,
  now: Date,
): Promise<void> {
  const timestamp = now.toISOString();
  await database.execute(
    `
      UPDATE logistics_sync_nodes
      SET status = 'skipped', summary = COALESCE(summary, $1),
        completed_at = $2, updated_at = $3
      WHERE run_id = $4 AND status = 'pending'
    `,
    [summary, timestamp, timestamp, runId],
  );
}

export async function listExportedOrderNos(
  database: SchemaQueryable,
  orderNos: string[],
): Promise<Set<string>> {
  const links = await listExportOrderLinks(database, orderNos);
  return new Set(links.keys());
}

export async function finishSyncRun(
  database: SchemaQueryable,
  runId: string,
  status: Exclude<SyncRunStatus, "queued" | "running">,
  counts: {
    sourceCount: number;
    linkedCount: number;
    updatedCount: number;
    unchangedCount: number;
    pendingCount: number;
    errorCount: number;
  },
  now: Date,
  errorDetail?: string,
): Promise<void> {
  const timestamp = now.toISOString();
  await database.execute(
    `
      UPDATE logistics_sync_runs SET
        status = $1, source_count = GREATEST(source_count, $2), linked_count = $3, updated_count = $4,
        unchanged_count = $5, pending_count = $6, error_count = $7, error_detail = $8,
        completed_at = $9, updated_at = $10
      WHERE run_id = $11
    `,
    [
      status,
      counts.sourceCount,
      counts.linkedCount,
      counts.updatedCount,
      counts.unchangedCount,
      counts.pendingCount,
      counts.errorCount,
      errorDetail ?? null,
      timestamp,
      timestamp,
      runId,
    ],
  );
  if (status === "failed" || status === "needs_login") {
    await database.execute(
      `UPDATE logistics_inbound_exports SET import_status = 'import_failed',
        import_detail = '导入结果未确认，请核对 ShopMell 后再重试。', updated_at = $1
        WHERE run_id = $2 AND import_status = 'importing' AND deleted_at IS NULL`,
      [timestamp, runId],
    );
    await database.execute(
      `
        UPDATE logistics_sync_nodes
        SET status = 'failed', error_detail = COALESCE(error_detail, $1), updated_at = $2
        WHERE run_id = $3 AND status = 'running'
      `,
      [errorDetail ?? null, timestamp, runId],
    );
  } else if (status === "completed" || status === "completed_with_errors") {
    await database.execute(
      `
        UPDATE logistics_sync_nodes
        SET status = 'completed', completed_at = COALESCE(completed_at, $1), updated_at = $1
        WHERE run_id = $2 AND status = 'running'
      `,
      [timestamp, runId],
    );
  }
}

export async function findLink(database: SchemaQueryable, orderNo: string) {
  return database.queryOne<{ orderNo: string; purchaseOrderNo: string; planNo: string }>(
    `
      SELECT order_no AS "orderNo", purchase_order_no AS "purchaseOrderNo",
        shopmell_plan_no AS "planNo"
      FROM logistics_order_links WHERE order_no = $1
    `,
    [orderNo],
  );
}

export async function linkOrder(
  database: SchemaQueryable,
  orderNo: string,
  purchaseOrderNo: string,
  planNo: string,
  now: Date,
): Promise<boolean> {
  const timestamp = now.toISOString();
  try {
    await database.execute(
      `
        INSERT INTO logistics_order_links (
          order_no, purchase_order_no, shopmell_plan_no, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT(order_no) DO UPDATE SET
          purchase_order_no = excluded.purchase_order_no,
          shopmell_plan_no = excluded.shopmell_plan_no,
          updated_at = excluded.updated_at
      `,
      [orderNo, purchaseOrderNo, planNo, timestamp, timestamp],
    );
    return true;
  } catch (error) {
    if (error instanceof Error && /unique|duplicate/i.test(error.message)) return false;
    throw error;
  }
}

export async function listExportOrderLinks(
  database: SchemaQueryable,
  orderNos: string[],
): Promise<Map<string, string>> {
  const unique = [...new Set(orderNos.map((value) => value.trim()).filter(Boolean))];
  const links = new Map<string, string>();
  const chunkSize = 200;
  for (let offset = 0; offset < unique.length; offset += chunkSize) {
    const chunk = unique.slice(offset, offset + chunkSize);
    const placeholders = chunk.map((_, index) => `$${index + 1}`).join(", ");
    const rows = await database.query<{ orderNo: string; exportId: string }>(
      `
        SELECT orders.order_no AS "orderNo", orders.export_id AS "exportId"
        FROM logistics_inbound_export_orders AS orders
        WHERE orders.order_no IN (${placeholders})
          AND NOT EXISTS (
            SELECT 1 FROM logistics_inbound_exports AS previous
            WHERE previous.export_id = orders.export_id
              AND previous.deleted_at IS NOT NULL AND previous.import_status = 'generated'
          )
      `,
      chunk,
    );
    for (const row of rows) {
      links.set(row.orderNo, row.exportId);
    }
  }
  return links;
}

export async function createInboundExport(
  database: SchemaQueryable,
  input: {
    runId: string;
    fileName: string;
    filePath: string;
    rows: LogisticsInboundExportRow[];
  },
  now: Date,
): Promise<LogisticsInboundExport> {
  const exportId = randomUUID();
  const timestamp = now.toISOString();
  const rowsJson = JSON.stringify(input.rows);
  const fileContent = Buffer.from(buildInboundWorkbookBytes(input.rows));
  await database.execute(
    `
      INSERT INTO logistics_inbound_exports (
        export_id, run_id, file_name, file_path, row_count, rows_json,
        file_content, import_status, import_detail, created_at, imported_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'generated', NULL, $8, NULL, $9)
      ON CONFLICT (run_id) DO UPDATE SET
        file_name = excluded.file_name,
        file_path = excluded.file_path,
        row_count = excluded.row_count,
        rows_json = excluded.rows_json,
        file_content = excluded.file_content,
        import_status = 'generated',
        import_detail = NULL,
        imported_at = NULL,
        updated_at = excluded.updated_at
    `,
    [
      exportId,
      input.runId,
      input.fileName,
      input.filePath,
      input.rows.length,
      rowsJson,
      fileContent,
      timestamp,
      timestamp,
    ],
  );
  const created = (await getInboundExportByRun(database, input.runId))!;
  for (const row of input.rows) {
    const purchaseNo =
      row.purchaseOrderNo?.trim()
      || (row.carrier === "xxx" && /^\d{12,}$/.test(row.tracking.trim()) ? row.tracking.trim() : null);
    await database.execute(
      `
        INSERT INTO logistics_inbound_export_orders (order_no, export_id, purchase_order_no, created_at)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (order_no) DO UPDATE SET
          export_id = CASE WHEN EXISTS (
            SELECT 1 FROM logistics_inbound_exports AS previous
            WHERE previous.export_id = logistics_inbound_export_orders.export_id
              AND previous.deleted_at IS NOT NULL AND previous.import_status = 'generated'
          ) THEN excluded.export_id ELSE logistics_inbound_export_orders.export_id END,
          purchase_order_no = COALESCE(excluded.purchase_order_no, logistics_inbound_export_orders.purchase_order_no)
      `,
      [row.orderNo, created.exportId, purchaseNo, timestamp],
    );
  }
  return created;
}

export async function getInboundExport(
  database: SchemaQueryable,
  exportId: string,
): Promise<(LogisticsInboundExport & { filePath: string }) | undefined> {
  const row = await database.queryOne<{
    exportId: string;
    runId: string;
    fileName: string;
    filePath: string;
    rowCount: number;
    rowsJson: string;
    importStatus: LogisticsInboundExportStatus;
    importDetail: string | null;
    createdAt: string;
    importedAt: string | null;
    logisticsRefreshedAt: string | null;
  }>(
    `
      SELECT export_id AS "exportId", run_id AS "runId", file_name AS "fileName",
        file_path AS "filePath", row_count AS "rowCount", rows_json AS "rowsJson",
        import_status AS "importStatus", import_detail AS "importDetail",
        created_at AS "createdAt", imported_at AS "importedAt",
        logistics_refreshed_at AS "logisticsRefreshedAt"
      FROM logistics_inbound_exports WHERE export_id = $1 AND deleted_at IS NULL
    `,
    [exportId],
  );
  if (!row) return undefined;
  return {
    exportId: row.exportId,
    runId: row.runId,
    fileName: row.fileName,
    filePath: row.filePath,
    rowCount: row.rowCount,
    rows: parseExportRows(row.rowsJson),
    importStatus: row.importStatus,
    importDetail: row.importDetail,
    createdAt: row.createdAt,
    importedAt: row.importedAt,
    logisticsRefreshedAt: row.logisticsRefreshedAt,
  };
}

export async function getInboundExportContent(
  database: SchemaQueryable,
  exportId: string,
): Promise<(LogisticsInboundExport & { filePath: string; fileContent: Buffer | null }) | undefined> {
  const row = await database.queryOne<{
    exportId: string;
    runId: string;
    fileName: string;
    filePath: string;
    fileContent: Buffer | Uint8Array | null;
    rowCount: number;
    rowsJson: string;
    importStatus: LogisticsInboundExportStatus;
    importDetail: string | null;
    createdAt: string;
    importedAt: string | null;
    logisticsRefreshedAt: string | null;
  }>(
    `
      SELECT export_id AS "exportId", run_id AS "runId", file_name AS "fileName",
        file_path AS "filePath", file_content AS "fileContent",
        row_count AS "rowCount", rows_json AS "rowsJson",
        import_status AS "importStatus", import_detail AS "importDetail",
        created_at AS "createdAt", imported_at AS "importedAt",
        logistics_refreshed_at AS "logisticsRefreshedAt"
      FROM logistics_inbound_exports WHERE export_id = $1 AND deleted_at IS NULL
    `,
    [exportId],
  );
  if (!row) return undefined;
  return {
    exportId: row.exportId,
    runId: row.runId,
    fileName: row.fileName,
    filePath: row.filePath,
    fileContent: row.fileContent ? Buffer.from(row.fileContent) : null,
    rowCount: row.rowCount,
    rows: parseExportRows(row.rowsJson),
    importStatus: row.importStatus,
    importDetail: row.importDetail,
    createdAt: row.createdAt,
    importedAt: row.importedAt,
    logisticsRefreshedAt: row.logisticsRefreshedAt,
  };
}

export async function getInboundExportByRun(
  database: SchemaQueryable,
  runId: string,
): Promise<LogisticsInboundExport | undefined> {
  const row = await database.queryOne<{
    exportId: string;
    runId: string;
    fileName: string;
    rowCount: number;
    rowsJson: string;
    importStatus: LogisticsInboundExportStatus;
    importDetail: string | null;
    createdAt: string;
    importedAt: string | null;
    logisticsRefreshedAt: string | null;
  }>(
    `
      SELECT export_id AS "exportId", run_id AS "runId", file_name AS "fileName",
        row_count AS "rowCount", rows_json AS "rowsJson",
        import_status AS "importStatus", import_detail AS "importDetail",
        created_at AS "createdAt", imported_at AS "importedAt",
        logistics_refreshed_at AS "logisticsRefreshedAt"
      FROM logistics_inbound_exports WHERE run_id = $1 AND deleted_at IS NULL
    `,
    [runId],
  );
  if (!row) return undefined;
  return {
    exportId: row.exportId,
    runId: row.runId,
    fileName: row.fileName,
    rowCount: row.rowCount,
    rows: parseExportRows(row.rowsJson),
    importStatus: row.importStatus,
    importDetail: row.importDetail,
    createdAt: row.createdAt,
    importedAt: row.importedAt,
    logisticsRefreshedAt: row.logisticsRefreshedAt,
  };
}

export async function listInboundExports(
  database: SchemaDatabase,
  limit = 20,
  search = "",
): Promise<LogisticsInboundExport[]> {
  const term = search.trim().toLowerCase();
  const searchClause = !term
    ? ""
    : `AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(rows_json::jsonb) AS entry(item)
    WHERE strpos(lower(item->>'orderNo'), $1) > 0
      OR strpos(lower(item->>'purchaseOrderNo'), $1) > 0
      OR strpos(lower(item->>'tracking'), $1) > 0
  )`;
  const rows = await database.query<{
    exportId: string;
    runId: string;
    fileName: string;
    rowCount: number;
    rowsJson: string;
    importStatus: LogisticsInboundExportStatus;
    importDetail: string | null;
    createdAt: string;
    importedAt: string | null;
    logisticsRefreshedAt: string | null;
  }>(
    `
      SELECT export_id AS "exportId", run_id AS "runId", file_name AS "fileName",
        row_count AS "rowCount", rows_json AS "rowsJson",
        import_status AS "importStatus", import_detail AS "importDetail",
        created_at AS "createdAt", imported_at AS "importedAt",
        logistics_refreshed_at AS "logisticsRefreshedAt"
      FROM logistics_inbound_exports WHERE deleted_at IS NULL ${searchClause}
      ORDER BY created_at DESC, export_id DESC ${term ? "" : "LIMIT $1"}
    `,
    [term || limit],
  );
  return rows.map((row) => ({
    exportId: row.exportId,
    runId: row.runId,
    fileName: row.fileName,
    rowCount: row.rowCount,
    rows: parseExportRows(row.rowsJson),
    importStatus: row.importStatus,
    importDetail: row.importDetail,
    createdAt: row.createdAt,
    importedAt: row.importedAt,
    logisticsRefreshedAt: row.logisticsRefreshedAt,
  }));
}

export async function listAllInboundExportsWithPath(
  database: SchemaQueryable,
): Promise<Array<LogisticsInboundExport & { filePath: string }>> {
  const rows = await database.query<{
    exportId: string;
    runId: string;
    fileName: string;
    filePath: string;
    rowCount: number;
    rowsJson: string;
    importStatus: LogisticsInboundExportStatus;
    importDetail: string | null;
    createdAt: string;
    importedAt: string | null;
    logisticsRefreshedAt: string | null;
  }>(
    `
      SELECT export_id AS "exportId", run_id AS "runId", file_name AS "fileName",
        file_path AS "filePath", row_count AS "rowCount", rows_json AS "rowsJson",
        import_status AS "importStatus", import_detail AS "importDetail",
        created_at AS "createdAt", imported_at AS "importedAt",
        logistics_refreshed_at AS "logisticsRefreshedAt"
      FROM logistics_inbound_exports WHERE deleted_at IS NULL ORDER BY created_at DESC
    `,
  );
  return rows.map((row) => ({
    exportId: row.exportId,
    runId: row.runId,
    fileName: row.fileName,
    filePath: row.filePath,
    rowCount: row.rowCount,
    rows: parseExportRows(row.rowsJson),
    importStatus: row.importStatus,
    importDetail: row.importDetail,
    createdAt: row.createdAt,
    importedAt: row.importedAt,
    logisticsRefreshedAt: row.logisticsRefreshedAt,
  }));
}

export async function updateInboundExportRows(
  database: SchemaQueryable,
  exportId: string,
  rows: LogisticsInboundExportRow[],
  refreshedAt: Date,
  now: Date,
): Promise<void> {
  const fileContent = Buffer.from(buildInboundWorkbookBytes(rows));
  await database.execute(
    `
      UPDATE logistics_inbound_exports
      SET rows_json = $1,
        row_count = $2,
        file_content = $3,
        logistics_refreshed_at = $4,
        updated_at = $5
      WHERE export_id = $6 AND deleted_at IS NULL
    `,
    [
      JSON.stringify(rows),
      rows.length,
      fileContent,
      refreshedAt.toISOString(),
      now.toISOString(),
      exportId,
    ],
  );
}

export async function listExportOrderPurchaseNos(
  database: SchemaQueryable,
  orderNos: string[],
): Promise<Map<string, string>> {
  const unique = [...new Set(orderNos.map((value) => value.trim()).filter(Boolean))];
  const map = new Map<string, string>();
  const chunkSize = 200;
  for (let offset = 0; offset < unique.length; offset += chunkSize) {
    const chunk = unique.slice(offset, offset + chunkSize);
    const placeholders = chunk.map((_, index) => `$${index + 1}`).join(", ");
    const exportRows = await database.query<{ orderNo: string; purchaseOrderNo: string | null }>(
      `
        SELECT order_no AS "orderNo", purchase_order_no AS "purchaseOrderNo"
        FROM logistics_inbound_export_orders
        WHERE order_no IN (${placeholders}) AND purchase_order_no IS NOT NULL AND purchase_order_no <> ''
      `,
      chunk,
    );
    for (const row of exportRows) {
      if (row.purchaseOrderNo) map.set(row.orderNo, row.purchaseOrderNo);
    }
    const missing = chunk.filter((orderNo) => !map.has(orderNo));
    if (missing.length > 0) {
      const missingPlaceholders = missing.map((_, index) => `$${index + 1}`).join(", ");
      const itemRows = await database.query<{ orderNo: string; purchaseOrderNo: string }>(
        `
          SELECT order_no AS "orderNo", purchase_order_no AS "purchaseOrderNo"
          FROM logistics_sync_items
          WHERE order_no IN (${missingPlaceholders}) AND purchase_order_no <> ''
        `,
        missing,
      );
      for (const row of itemRows) {
        if (!map.has(row.orderNo) && row.purchaseOrderNo) {
          map.set(row.orderNo, row.purchaseOrderNo);
        }
      }
    }
  }
  return map;
}

export async function listOrderLinks(
  database: SchemaQueryable,
  orderNos: string[],
): Promise<Map<string, { orderNo: string; purchaseOrderNo: string; planNo: string }>> {
  const unique = [...new Set(orderNos.map((value) => value.trim()).filter(Boolean))];
  const map = new Map<string, { orderNo: string; purchaseOrderNo: string; planNo: string }>();
  const chunkSize = 200;
  for (let offset = 0; offset < unique.length; offset += chunkSize) {
    const chunk = unique.slice(offset, offset + chunkSize);
    const placeholders = chunk.map((_, index) => `$${index + 1}`).join(", ");
    const rows = await database.query<{ orderNo: string; purchaseOrderNo: string; planNo: string }>(
      `
        SELECT order_no AS "orderNo", purchase_order_no AS "purchaseOrderNo", shopmell_plan_no AS "planNo"
        FROM logistics_order_links
        WHERE order_no IN (${placeholders})
      `,
      chunk,
    );
    for (const row of rows) {
      map.set(row.orderNo, row);
    }
  }
  return map;
}

export async function deleteInboundExport(
  database: SchemaDatabase,
  exportId: string,
  now: Date,
): Promise<"deleted" | "busy" | "not_found"> {
  return database.transaction(async (tx) => {
    await tx.query(
      `
        SELECT run_id FROM logistics_sync_runs
        WHERE run_id = (SELECT run_id FROM logistics_inbound_exports WHERE export_id = $1)
        FOR UPDATE
      `,
      [exportId],
    );
    const result = await tx.execute(
      `
        UPDATE logistics_inbound_exports AS inbound
        SET deleted_at = $2
        WHERE export_id = $1 AND deleted_at IS NULL AND import_status <> 'importing'
          AND NOT EXISTS (
            SELECT 1 FROM logistics_sync_runs
            WHERE run_id = inbound.run_id AND status IN ('queued', 'running')
          )
          AND NOT EXISTS (SELECT 1 FROM logistics_refresh_runs WHERE status IN ('queued', 'running'))
          AND NOT EXISTS (
            SELECT 1 FROM logistics_bind_runs
            WHERE status IN ('queued', 'running') AND (export_id IS NULL OR export_id = inbound.export_id)
          )
      `,
      [exportId, now.toISOString()],
    );
    if (result.rowCount) return "deleted";
    return (await getInboundExport(tx, exportId)) ? "busy" : "not_found";
  });
}

export async function updateInboundExportContent(
  database: SchemaQueryable,
  exportId: string,
  rows: LogisticsInboundExportRow[],
  now: Date,
): Promise<void> {
  const timestamp = now.toISOString();
  const fileContent = Buffer.from(buildInboundWorkbookBytes(rows));
  await database.execute(
    `
      UPDATE logistics_inbound_exports
      SET rows_json = $1,
        row_count = $2,
        file_content = $3,
        updated_at = $4
      WHERE export_id = $5 AND deleted_at IS NULL
    `,
    [JSON.stringify(rows), rows.length, fileContent, timestamp, exportId],
  );
  for (const row of rows) {
    const purchaseNo =
      row.purchaseOrderNo?.trim()
      || (row.carrier === "xxx" && /^\d{12,}$/.test(row.tracking.trim()) ? row.tracking.trim() : null);
    if (!purchaseNo) continue;
    await database.execute(
      `UPDATE logistics_inbound_export_orders SET purchase_order_no = $1 WHERE order_no = $2`,
      [purchaseNo, row.orderNo],
    );
  }
}

export async function createRefreshRun(
  database: SchemaDatabase,
  trigger: RefreshTrigger,
  now: Date,
): Promise<{ refreshId: string; reused: boolean }> {
  return database.transaction(async (tx) => {
    const active = await tx.queryOne<{ refreshId: string }>(`
      SELECT refresh_id AS "refreshId"
      FROM logistics_refresh_runs
      WHERE status IN ('queued', 'running')
      ORDER BY created_at LIMIT 1
    `);
    if (active) return { refreshId: active.refreshId, reused: true };
    const refreshId = randomUUID();
    const timestamp = now.toISOString();
    await tx.execute(
      `
        INSERT INTO logistics_refresh_runs (
          refresh_id, trigger_kind, status, created_at, updated_at
        ) VALUES ($1, $2, 'queued', $3, $4)
      `,
      [refreshId, trigger, timestamp, timestamp],
    );
    return { refreshId, reused: false };
  });
}

export async function startRefreshRun(
  database: SchemaQueryable,
  refreshId: string,
  now: Date,
): Promise<boolean> {
  const timestamp = now.toISOString();
  const result = await database.execute(
    `
      UPDATE logistics_refresh_runs
      SET status = 'running', started_at = $1, updated_at = $2
      WHERE refresh_id = $3 AND status = 'queued'
    `,
    [timestamp, timestamp, refreshId],
  );
  return result.rowCount === 1;
}

export async function finishRefreshRun(
  database: SchemaQueryable,
  refreshId: string,
  status: Exclude<LogisticsRefreshRunStatus, "queued" | "running">,
  counts: {
    checkedExportCount: number;
    checkedOrderCount: number;
    updatedOrderCount: number;
    shopmellUpdatedCount: number;
    errorCount: number;
  },
  now: Date,
  errorDetail?: string,
): Promise<void> {
  const timestamp = now.toISOString();
  await database.execute(
    `
      UPDATE logistics_refresh_runs SET
        status = $1,
        checked_export_count = $2,
        checked_order_count = $3,
        updated_order_count = $4,
        shopmell_updated_count = $5,
        error_count = $6,
        error_detail = $7,
        completed_at = $8,
        updated_at = $9
      WHERE refresh_id = $10
    `,
    [
      status,
      counts.checkedExportCount,
      counts.checkedOrderCount,
      counts.updatedOrderCount,
      counts.shopmellUpdatedCount,
      counts.errorCount,
      errorDetail ?? null,
      timestamp,
      timestamp,
      refreshId,
    ],
  );
}

export async function getRefreshRun(
  database: SchemaQueryable,
  refreshId: string,
): Promise<LogisticsRefreshRun | undefined> {
  return (
    (await database.queryOne<LogisticsRefreshRun>(
      `
        SELECT refresh_id AS "refreshId", trigger_kind AS "trigger", status,
          checked_export_count AS "checkedExportCount",
          checked_order_count AS "checkedOrderCount",
          updated_order_count AS "updatedOrderCount",
          shopmell_updated_count AS "shopmellUpdatedCount",
          error_count AS "errorCount", error_detail AS "errorDetail",
          created_at AS "createdAt", started_at AS "startedAt",
          completed_at AS "completedAt", updated_at AS "updatedAt"
        FROM logistics_refresh_runs WHERE refresh_id = $1
      `,
      [refreshId],
    )) ?? undefined
  );
}

export async function listRefreshRuns(
  database: SchemaQueryable,
  limit = 20,
): Promise<LogisticsRefreshRun[]> {
  return database.query<LogisticsRefreshRun>(
    `
      SELECT refresh_id AS "refreshId", trigger_kind AS "trigger", status,
        checked_export_count AS "checkedExportCount",
        checked_order_count AS "checkedOrderCount",
        updated_order_count AS "updatedOrderCount",
        shopmell_updated_count AS "shopmellUpdatedCount",
        error_count AS "errorCount", error_detail AS "errorDetail",
        created_at AS "createdAt", started_at AS "startedAt",
        completed_at AS "completedAt", updated_at AS "updatedAt"
      FROM logistics_refresh_runs ORDER BY created_at DESC LIMIT $1
    `,
    [limit],
  );
}

export async function getLatestRefreshActivityTime(
  database: SchemaQueryable,
): Promise<string | undefined> {
  const row = await database.queryOne<{ lastAt: string | null }>(`
    SELECT MAX(COALESCE(completed_at, started_at, created_at)) AS "lastAt"
    FROM logistics_refresh_runs
  `);
  return row?.lastAt ?? undefined;
}

export async function markInboundExportStatus(
  database: SchemaQueryable,
  exportId: string,
  status: LogisticsInboundExportStatus,
  detail: string | null,
  now: Date,
): Promise<boolean> {
  const timestamp = now.toISOString();
  const result = await database.execute(
    `
      UPDATE logistics_inbound_exports
      SET import_status = $1,
        import_detail = $2,
        imported_at = CASE WHEN $3 = 'imported' THEN $4 ELSE imported_at END,
        updated_at = $5
      WHERE export_id = $6 AND deleted_at IS NULL AND import_status <> 'imported'
        AND ($7 <> 'importing' OR import_status IN ('generated', 'import_failed'))
    `,
    [status, detail, status, timestamp, timestamp, exportId, status],
  );
  return result.rowCount === 1;
}

function parseExportRows(value: string): LogisticsInboundExportRow[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? (parsed as LogisticsInboundExportRow[]) : [];
  } catch {
    return [];
  }
}

export async function getSyncRun(database: SchemaQueryable, runId: string) {
  const run = await database.queryOne<{
    runId: string;
    trigger: SyncTrigger;
    status: SyncRunStatus;
    sourceCount: number;
    linkedCount: number;
    updatedCount: number;
    unchangedCount: number;
    pendingCount: number;
    errorCount: number;
    errorDetail: string | null;
    createdAt: string;
    startedAt: string | null;
    completedAt: string | null;
    updatedAt: string;
  }>(
    `
      SELECT run_id AS "runId", trigger_kind AS "trigger", status,
        source_count AS "sourceCount", linked_count AS "linkedCount",
        updated_count AS "updatedCount", unchanged_count AS "unchangedCount",
        pending_count AS "pendingCount", error_count AS "errorCount",
        error_detail AS "errorDetail", created_at AS "createdAt",
        started_at AS "startedAt", completed_at AS "completedAt", updated_at AS "updatedAt"
      FROM logistics_sync_runs WHERE run_id = $1
    `,
    [runId],
  );
  if (!run) return undefined;
  const [items, rawNodes, inboundExport] = await Promise.all([
    database.query(
      `
        SELECT order_no AS "orderNo", purchase_order_no AS "purchaseOrderNo",
          carrier, tracking, quantity, shopmell_plan_no AS "planNo", status, detail
        FROM logistics_sync_items WHERE run_id = $1 ORDER BY order_no
      `,
      [runId],
    ),
    database.query<{
      nodeKey: LogisticsNodeKey;
      nodeOrder: number;
      title: string;
      status: LogisticsNodeStatus;
      processedCount: number;
      totalCount: number;
      summary: string | null;
      dataJson: string | null;
      errorDetail: string | null;
      startedAt: string | null;
      completedAt: string | null;
      updatedAt: string;
    }>(
      `
        SELECT node_key AS "nodeKey", node_order AS "nodeOrder", title, status,
          processed_count AS "processedCount", total_count AS "totalCount",
          summary, data_json AS "dataJson", error_detail AS "errorDetail",
          started_at AS "startedAt", completed_at AS "completedAt", updated_at AS "updatedAt"
        FROM logistics_sync_nodes WHERE run_id = $1 ORDER BY node_order
      `,
      [runId],
    ),
    getInboundExportByRun(database, runId),
  ]);
  const nodes = rawNodes.map(({ dataJson, ...node }) => ({
    ...node,
    data: parseNodeData(dataJson),
  }));
  return { ...run, items, nodes, inboundExport: inboundExport ?? null };
}

function parseNodeData(value: string | null): Record<string, unknown> | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function listPendingInboundExportOrderNos(
  database: SchemaQueryable,
): Promise<string[]> {
  const rows = await database.query<{ rowsJson: string }>(`
    SELECT rows_json AS "rowsJson"
    FROM logistics_inbound_exports
    WHERE import_status != 'imported' AND deleted_at IS NULL
    ORDER BY created_at DESC
  `);
  const orderNos = new Set<string>();
  for (const row of rows) {
    for (const item of parseExportRows(row.rowsJson)) {
      const clean = item.orderNo.trim();
      if (clean) orderNos.add(clean);
    }
  }
  return [...orderNos];
}

export async function listSyncRuns(database: SchemaQueryable, limit = 20) {
  const ids = await database.query<{ runId: string }>(
    `SELECT run_id AS "runId" FROM logistics_sync_runs ORDER BY created_at DESC LIMIT $1`,
    [limit],
  );
  return Promise.all(ids.map(({ runId }) => getSyncRun(database, runId)));
}

export async function createBindRun(
  database: SchemaDatabase,
  trigger: BindTrigger,
  now: Date,
  exportId?: string,
): Promise<{ bindId: string; reused: boolean }> {
  return database.transaction(async (tx) => {
    const active = await tx.queryOne<{ bindId: string }>(`
      SELECT bind_id AS "bindId"
      FROM logistics_bind_runs
      WHERE status IN ('queued', 'running')
      ORDER BY created_at LIMIT 1
    `);
    if (active) return { bindId: active.bindId, reused: true };
    const bindId = randomUUID();
    const timestamp = now.toISOString();
    await tx.execute(
      `
        INSERT INTO logistics_bind_runs (
          bind_id, trigger_kind, export_id, status, created_at, updated_at
        ) VALUES ($1, $2, $3, 'queued', $4, $5)
      `,
      [bindId, trigger, exportId ?? null, timestamp, timestamp],
    );
    return { bindId, reused: false };
  });
}

export async function recordBindResults(
  database: SchemaQueryable,
  bindId: string,
  items: ShopmellBindItemResult[],
  now: Date,
): Promise<{
  totalItemCount: number;
  boundCount: number;
  alreadyBoundCount: number;
  failedCount: number;
  skippedCount: number;
}> {
  const timestamp = now.toISOString();
  const orderNotFoundDetail = "在 ShopMell 订单列表中未找到该订单或其商品卡片。";
  const hasNotFoundFailure = items.some(
    (item) => item.status === "failed" && item.detail === orderNotFoundDetail,
  );
  const priorBoundByOrder = new Map<
    string,
    {
      orderSku: string;
      spu: string | null;
      matchedSku0: string | null;
      matchedSpsku: string | null;
    }
  >();
  if (hasNotFoundFailure) {
    const bindRun = await database.queryOne<{ exportId: string | null }>(
      `SELECT export_id AS "exportId" FROM logistics_bind_runs WHERE bind_id = $1 LIMIT 1`,
      [bindId],
    );
    if (bindRun?.exportId) {
      const priorRows = await database.query<{
        orderNo: string;
        orderSku: string;
        spu: string | null;
        matchedSku0: string | null;
        matchedSpsku: string | null;
      }>(
        `
          SELECT bi.order_no AS "orderNo",
            bi.order_sku AS "orderSku",
            bi.spu AS "spu",
            bi.matched_sku0 AS "matchedSku0",
            bi.matched_spsku AS "matchedSpsku"
          FROM logistics_bind_items bi
          INNER JOIN logistics_bind_runs br ON br.bind_id = bi.bind_id
          WHERE br.export_id = $1
            AND bi.bind_id <> $2
            AND bi.status IN ('bound', 'already_bound')
          ORDER BY bi.updated_at DESC
        `,
        [bindRun.exportId, bindId],
      );
      for (const row of priorRows) {
        if (!row.orderNo || priorBoundByOrder.has(row.orderNo)) continue;
        priorBoundByOrder.set(row.orderNo, {
          orderSku: row.orderSku,
          spu: row.spu,
          matchedSku0: row.matchedSku0,
          matchedSpsku: row.matchedSpsku,
        });
      }
    }
  }

  let boundCount = 0;
  let alreadyBoundCount = 0;
  let failedCount = 0;
  let skippedCount = 0;

  for (let index = 0; index < items.length; index += 1) {
    const rawItem = items[index]!;
    const prior =
      rawItem.status === "failed" && rawItem.detail === orderNotFoundDetail
        ? priorBoundByOrder.get(rawItem.orderNo)
        : undefined;
    const item = prior
      ? {
          orderNo: rawItem.orderNo,
          orderSku: prior.orderSku || rawItem.orderSku,
          ...(prior.spu ? { spu: prior.spu } : rawItem.spu ? { spu: rawItem.spu } : {}),
          ...(prior.matchedSku0 ? { matchedSku0: prior.matchedSku0 } : {}),
          ...(prior.matchedSpsku ? { matchedSpsku: prior.matchedSpsku } : {}),
          status: "already_bound" as const,
          detail: prior.matchedSku0
            ? `已绑定 ${prior.matchedSku0}（此前已绑定，订单可能已线上履行）`
            : "此前已绑定（订单可能已线上履行）。",
        }
      : rawItem;
    if (item.status === "bound") boundCount += 1;
    else if (item.status === "already_bound") alreadyBoundCount += 1;
    else if (item.status === "skipped") skippedCount += 1;
    else failedCount += 1;

    const itemKey = `${index + 1}:${item.orderNo || "unknown"}:${item.orderSku || "empty"}`;
    await database.execute(
      `
        INSERT INTO logistics_bind_items (
          bind_id, item_key, order_no, order_sku, spu, matched_sku0, matched_spsku,
          status, detail, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        ON CONFLICT (bind_id, item_key) DO UPDATE SET
          status = excluded.status,
          matched_sku0 = excluded.matched_sku0,
          matched_spsku = excluded.matched_spsku,
          detail = excluded.detail,
          updated_at = excluded.updated_at
      `,
      [
        bindId,
        itemKey,
        item.orderNo,
        item.orderSku,
        item.spu ?? null,
        item.matchedSku0 ?? null,
        item.matchedSpsku ?? null,
        item.status,
        item.detail,
        timestamp,
      ],
    );
  }

  return {
    totalItemCount: items.length,
    boundCount,
    alreadyBoundCount,
    failedCount,
    skippedCount,
  };
}

export async function startBindRun(
  database: SchemaQueryable,
  bindId: string,
  now: Date,
): Promise<boolean> {
  const timestamp = now.toISOString();
  const result = await database.execute(
    `
      UPDATE logistics_bind_runs
      SET status = 'running', started_at = $1, updated_at = $2
      WHERE bind_id = $3 AND status = 'queued'
    `,
    [timestamp, timestamp, bindId],
  );
  return result.rowCount === 1;
}

export async function createRunningExportBindRun(
  database: SchemaQueryable,
  exportId: string,
  now: Date,
): Promise<string> {
  const bindId = randomUUID();
  const timestamp = now.toISOString();
  await database.execute(
    `
      INSERT INTO logistics_bind_runs (
        bind_id, trigger_kind, export_id, status, created_at, started_at, updated_at
      ) VALUES ($1, 'export', $2, 'running', $3, $4, $5)
    `,
    [bindId, exportId, timestamp, timestamp, timestamp],
  );
  return bindId;
}

export async function finishBindRun(
  database: SchemaQueryable,
  bindId: string,
  status: Exclude<ShopmellBindRunStatus, "queued" | "running">,
  counts: {
    totalItemCount: number;
    boundCount: number;
    alreadyBoundCount: number;
    failedCount: number;
    skippedCount: number;
  },
  now: Date,
  errorDetail?: string,
  fulfillSummary?: string,
): Promise<void> {
  const timestamp = now.toISOString();
  await database.execute(
    `
      UPDATE logistics_bind_runs SET
        status = $1,
        total_item_count = $2,
        bound_count = $3,
        already_bound_count = $4,
        failed_count = $5,
        skipped_count = $6,
        error_detail = $7,
        fulfill_summary = $8,
        completed_at = $9,
        updated_at = $10
      WHERE bind_id = $11
    `,
    [
      status,
      counts.totalItemCount,
      counts.boundCount,
      counts.alreadyBoundCount,
      counts.failedCount,
      counts.skippedCount,
      errorDetail ?? null,
      fulfillSummary ?? null,
      timestamp,
      timestamp,
      bindId,
    ],
  );
}

export async function listHistoricalBindColorPairs(
  database: SchemaQueryable,
): Promise<Array<{ orderSku: string; matchedSku0: string }>> {
  return await database.query<{ orderSku: string; matchedSku0: string }>(
    `
      SELECT DISTINCT order_sku AS "orderSku", matched_sku0 AS "matchedSku0"
      FROM logistics_bind_items
      WHERE status IN ('bound', 'already_bound')
        AND matched_sku0 IS NOT NULL
        AND matched_sku0 <> ''
    `,
  );
}

export async function getBindRun(
  database: SchemaQueryable,
  bindId: string,
): Promise<ShopmellBindRun | undefined> {
  const run = await database.queryOne<ShopmellBindRun>(
    `
      SELECT bind_id AS "bindId", trigger_kind AS "trigger", export_id AS "exportId",
        status, total_item_count AS "totalItemCount", bound_count AS "boundCount",
        already_bound_count AS "alreadyBoundCount", failed_count AS "failedCount",
        skipped_count AS "skippedCount", error_detail AS "errorDetail",
        fulfill_summary AS "fulfillSummary",
        created_at AS "createdAt", started_at AS "startedAt",
        completed_at AS "completedAt", updated_at AS "updatedAt"
      FROM logistics_bind_runs WHERE bind_id = $1
    `,
    [bindId],
  );
  if (!run) return undefined;
  const items = await database.query<ShopmellBindRunItem>(
    `
      SELECT bind_id AS "bindId", item_key AS "itemKey", order_no AS "orderNo",
        order_sku AS "orderSku", spu, matched_sku0 AS "matchedSku0",
        matched_spsku AS "matchedSpsku", status, detail, updated_at AS "updatedAt"
      FROM logistics_bind_items WHERE bind_id = $1 ORDER BY item_key
    `,
    [bindId],
  );
  return { ...run, items };
}

export async function listBindRuns(
  database: SchemaQueryable,
  limit = 20,
): Promise<ShopmellBindRun[]> {
  const ids = await database.query<{ bindId: string }>(
    `SELECT bind_id AS "bindId" FROM logistics_bind_runs ORDER BY created_at DESC LIMIT $1`,
    [limit],
  );
  const runs = await Promise.all(ids.map(({ bindId }) => getBindRun(database, bindId)));
  return runs.filter((run): run is ShopmellBindRun => run !== undefined);
}

const SHOPMELL_HEADLESS_SETTING_KEY = "shopmell_headless";

export async function getLogisticsSettings(
  database: SchemaQueryable,
  defaultHeadless = true,
): Promise<{ shopmellHeadless: boolean }> {
  const row = await database.queryOne<{ settingValue: string }>(
    `SELECT setting_value AS "settingValue" FROM logistics_settings WHERE setting_key = $1`,
    [SHOPMELL_HEADLESS_SETTING_KEY],
  );
  if (!row) {
    return { shopmellHeadless: defaultHeadless };
  }
  return { shopmellHeadless: row.settingValue !== "false" };
}

export async function setShopmellHeadless(
  database: SchemaQueryable,
  shopmellHeadless: boolean,
  now: Date,
): Promise<{ shopmellHeadless: boolean }> {
  const timestamp = now.toISOString();
  await database.execute(
    `
      INSERT INTO logistics_settings (setting_key, setting_value, updated_at)
      VALUES ($1, $2, $3)
      ON CONFLICT (setting_key) DO UPDATE SET
        setting_value = excluded.setting_value,
        updated_at = excluded.updated_at
    `,
    [SHOPMELL_HEADLESS_SETTING_KEY, shopmellHeadless ? "true" : "false", timestamp],
  );
  return { shopmellHeadless };
}
