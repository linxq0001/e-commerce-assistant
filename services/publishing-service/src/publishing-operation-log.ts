import { randomUUID } from "node:crypto";
import {
  addAsyncColumnIfMissing,
  redactSensitiveFields,
  type AsyncDatabaseQueryable,
  type AsyncServiceDatabase,
} from "@commerce/service-runtime";

export async function migratePublishingOperationLog(database: AsyncServiceDatabase): Promise<void> {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS publishing_operations (
      operation_id TEXT PRIMARY KEY,
      seq BIGSERIAL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      service TEXT NOT NULL DEFAULT 'publishing',
      result TEXT NOT NULL DEFAULT 'succeeded',
      details_json TEXT NOT NULL,
      occurred_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS publishing_operations_time_idx
      ON publishing_operations(occurred_at DESC);
  `);
  await addAsyncColumnIfMissing(database, "publishing_operations", "seq", "BIGSERIAL");
  await addAsyncColumnIfMissing(database, "publishing_operations", "service", "TEXT NOT NULL DEFAULT 'publishing'");
  await addAsyncColumnIfMissing(database, "publishing_operations", "result", "TEXT NOT NULL DEFAULT 'succeeded'");
}

export async function recordPublishingOperation(
  database: AsyncDatabaseQueryable,
  action: string,
  targetType: string,
  targetId: string,
  details: Record<string, unknown>,
  occurredAt = new Date(),
  result: "succeeded" | "failed" | "pending" = action.includes("failed") ? "failed" : "succeeded",
): Promise<void> {
  await database.execute(
    `
      INSERT INTO publishing_operations (
        operation_id, action, target_type, target_id, service, result, details_json, occurred_at
      ) VALUES ($1, $2, $3, $4, 'publishing', $5, $6, $7)
    `,
    [
      randomUUID(),
      action,
      targetType,
      targetId,
      result,
      JSON.stringify(redactSensitiveFields(details)),
      occurredAt.toISOString(),
    ],
  );
}

export async function listPublishingOperations(
  database: AsyncServiceDatabase,
  filters: {
    limit?: number;
    service?: string | null;
    action?: string | null;
    from?: string | null;
    to?: string | null;
    result?: string | null;
  } = {},
) {
  const clauses: string[] = [];
  const values: Array<string | number> = [];
  for (const [column, value] of [
    ["service", filters.service],
    ["action", filters.action],
    ["result", filters.result],
  ] as const) {
    if (value) {
      values.push(value);
      clauses.push(`${column} = $${values.length}`);
    }
  }
  if (filters.from) {
    values.push(filters.from);
    clauses.push(`occurred_at >= $${values.length}`);
  }
  if (filters.to) {
    values.push(filters.to);
    clauses.push(`occurred_at <= $${values.length}`);
  }
  const limit = filters.limit ?? 100;
  values.push(Number.isFinite(limit) ? Math.min(500, Math.max(1, limit)) : 100);
  const limitParam = values.length;
  const rowOrder = "seq";
  const rows = await database.query<{
    operationId: string;
    service: string;
    action: string;
    result: string;
    targetType: string;
    targetId: string;
    detailsJson: string;
    occurredAt: string;
  }>(
    `
      SELECT operation_id AS "operationId", service, action, result,
        target_type AS "targetType", target_id AS "targetId",
        details_json AS "detailsJson", occurred_at AS "occurredAt"
      FROM publishing_operations ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
      ORDER BY occurred_at DESC, ${rowOrder} DESC LIMIT $${limitParam}
    `,
    values,
  );
  return rows.map(({ detailsJson, ...row }) => ({ ...row, details: JSON.parse(detailsJson) }));
}
