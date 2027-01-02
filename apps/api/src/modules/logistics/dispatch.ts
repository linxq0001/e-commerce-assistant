import { drizzle } from "drizzle-orm/node-postgres";
import { schema, type AppDatabase } from "../../db/pool.js";
import type { SchemaDatabase } from "../../db/schema-db.js";
import { LogisticsRequestError } from "./errors.js";

export interface LogisticsDispatch {
  database: SchemaDatabase;
  appDb: AppDatabase;
}

// Keep the business record and the platform job on one connection until both are committed.
export function withLogisticsDispatch<T>(database: SchemaDatabase, work: (dispatch: LogisticsDispatch) => Promise<T>) {
  return database.transaction(async (tx, client) => {
    await tx.execute("SELECT pg_advisory_xact_lock(hashtext('logistics.dispatch'))");
    return work({
      database: { ...database, ...tx, transaction: (fn) => fn(tx, client) },
      appDb: drizzle(client, { schema }),
    });
  });
}

export async function checkLogisticsDispatch(database: SchemaDatabase, action: "sync" | "refresh" | "bind" | "import" | "connect" | "edit") {
  if (action !== "edit" && !await database.queryOne(`
    SELECT 1 FROM platform.workers WHERE 'shopmell' = ANY(capabilities)
      AND status IN ('idle', 'busy') AND last_heartbeat_at > now() - interval '60 seconds'
  `)) {
    throw new LogisticsRequestError("logistics_agent_offline", "本地物流 Agent 离线，未提交任务。请在 Agent 恢复在线后重试。", 503, true);
  }
  if (action === "connect") return;
  const busy = await database.queryOne(`
    SELECT 1 WHERE
      ($1 <> 'sync' AND EXISTS (SELECT 1 FROM logistics_sync_runs WHERE status IN ('queued','running')))
      OR ($1 <> 'refresh' AND EXISTS (SELECT 1 FROM logistics_refresh_runs WHERE status IN ('queued','running')))
      OR EXISTS (SELECT 1 FROM logistics_bind_runs WHERE status IN ('queued','running'))
      OR EXISTS (SELECT 1 FROM logistics_inbound_exports WHERE deleted_at IS NULL AND import_status = 'importing')
  `, [action]);
  if (busy) throw new LogisticsRequestError("logistics_busy", "已有物流任务进行中，请先完成当前任务或恢复暂停的任务。", 409, true);
}
