import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export function migrateOperationLog(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS collection_operations (
      operation_id TEXT PRIMARY KEY,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      details_json TEXT NOT NULL,
      occurred_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS collection_operations_time_idx
      ON collection_operations(occurred_at DESC);
  `);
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
        operation_id, action, target_type, target_id, details_json, occurred_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `)
    .run(
      randomUUID(),
      action,
      targetType,
      targetId,
      JSON.stringify(details),
      occurredAt.toISOString(),
    );
}

export function listCollectionOperations(database: DatabaseSync, limit = 100) {
  return (database
    .prepare(`
      SELECT operation_id AS operationId, action, target_type AS targetType,
        target_id AS targetId, details_json AS detailsJson,
        occurred_at AS occurredAt
      FROM collection_operations ORDER BY occurred_at DESC, rowid DESC LIMIT ?
    `)
    .all(limit) as Array<{
    operationId: string;
    action: string;
    targetType: string;
    targetId: string;
    detailsJson: string;
    occurredAt: string;
  }>).map(({ detailsJson, ...row }) => ({
    ...row,
    details: JSON.parse(detailsJson),
  }));
}
