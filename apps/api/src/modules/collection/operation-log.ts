import { randomUUID } from "node:crypto";
import {
  addColumnIfMissing,
  type SchemaDatabase,
  type SchemaQueryable,
} from "../../db/schema-db.js";
import { redactSensitiveFields } from "./media-helpers.js";

export async function migrateOperationLog(database: SchemaDatabase): Promise<void> {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS collection_operations (
      operation_id TEXT PRIMARY KEY,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      service TEXT NOT NULL DEFAULT 'collection',
      result TEXT NOT NULL DEFAULT 'succeeded',
      details_json TEXT NOT NULL,
      occurred_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS collection_operations_time_idx
      ON collection_operations(occurred_at DESC);
  `);
  await addColumnIfMissing(
    database,
    "collection_operations",
    "service",
    "TEXT NOT NULL DEFAULT 'collection'",
  );
  await addColumnIfMissing(
    database,
    "collection_operations",
    "result",
    "TEXT NOT NULL DEFAULT 'succeeded'",
  );
}

export async function recordCollectionOperation(
  database: SchemaQueryable,
  action: string,
  targetType: string,
  targetId: string,
  details: Record<string, string | number | boolean | null>,
  occurredAt = new Date(),
): Promise<void> {
  await database.execute(
    `
      INSERT INTO collection_operations (
        operation_id, action, target_type, target_id, service, result, details_json, occurred_at
      ) VALUES ($1, $2, $3, $4, 'collection', $5, $6, $7)
    `,
    [
      randomUUID(),
      action,
      targetType,
      targetId,
      action.includes("failed") ? "failed" : "succeeded",
      JSON.stringify(redactSensitiveFields(details)),
      occurredAt.toISOString(),
    ],
  );
}

export async function listCollectionOperations(
  database: SchemaDatabase,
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
        target_type AS "targetType", target_id AS "targetId", details_json AS "detailsJson",
        occurred_at AS "occurredAt"
      FROM collection_operations ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
      ORDER BY occurred_at DESC, ctid DESC LIMIT $${limitParam}
    `,
    values,
  );
  return rows.map(({ detailsJson, ...row }) => ({
    ...row,
    details: JSON.parse(detailsJson) as Record<string, unknown>,
  }));
}
