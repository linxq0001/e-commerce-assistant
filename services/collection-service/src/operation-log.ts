import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  addSqliteColumnIfMissing,
  redactSensitiveFields,
} from "@commerce/service-runtime";

export function migrateOperationLog(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS collection_operations (
      operation_id TEXT PRIMARY KEY,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      service TEXT NOT NULL DEFAULT 'collection',
      result TEXT NOT NULL DEFAULT 'succeeded',
      details_json TEXT NOT NULL,
      occurred_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS collection_operations_time_idx
      ON collection_operations(occurred_at DESC);
  `);
  addSqliteColumnIfMissing(
    database, "collection_operations", "service", "TEXT NOT NULL DEFAULT 'collection'",
  );
  addSqliteColumnIfMissing(
    database, "collection_operations", "result", "TEXT NOT NULL DEFAULT 'succeeded'",
  );
}

export function recordCollectionOperation(
  database: DatabaseSync,
  action: string,
  targetType: string,
  targetId: string,
  details: Record<string, string | number | boolean | null>,
  occurredAt = new Date(),
): void {
  database
    .prepare(`
      INSERT INTO collection_operations (
        operation_id, action, target_type, target_id, service, result, details_json, occurred_at
      ) VALUES (?, ?, ?, ?, 'collection', ?, ?, ?)
    `)
    .run(
      randomUUID(),
      action,
      targetType,
      targetId,
      action.includes("failed") ? "failed" : "succeeded",
      JSON.stringify(redactSensitiveFields(details)),
      occurredAt.toISOString(),
    );
}

export function listCollectionOperations(
  database: DatabaseSync,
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
    ["service", filters.service], ["action", filters.action], ["result", filters.result],
  ] as const) {
    if (value) { clauses.push(`${column} = ?`); values.push(value); }
  }
  if (filters.from) { clauses.push("occurred_at >= ?"); values.push(filters.from); }
  if (filters.to) { clauses.push("occurred_at <= ?"); values.push(filters.to); }
  const limit = filters.limit ?? 100;
  values.push(Number.isFinite(limit) ? Math.min(500, Math.max(1, limit)) : 100);
  return (database
    .prepare(`
      SELECT operation_id AS operationId, service, action, result,
        target_type AS targetType, target_id AS targetId, details_json AS detailsJson,
        occurred_at AS occurredAt
      FROM collection_operations ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
      ORDER BY occurred_at DESC, rowid DESC LIMIT ?
    `)
    .all(...values) as Array<{
    operationId: string;
    service: string;
    action: string;
    result: string;
    targetType: string;
    targetId: string;
    detailsJson: string;
    occurredAt: string;
  }>).map(({ detailsJson, ...row }) => ({
    ...row,
    details: JSON.parse(detailsJson),
  }));
}
