import type { SchemaDatabase } from "../../db/schema-db.js";
import { recordCollectionOperation } from "./operation-log.js";
import { sourcePlatforms, type SourcePlatform } from "./types.js";

export async function migrateCollectionConnections(database: SchemaDatabase): Promise<void> {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS collection_connections (
      platform TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      last_verified_at TEXT,
      lease_owner TEXT,
      lease_expires_at TEXT
    );
  `);
  const insertSql = `
    INSERT INTO collection_connections (platform, status)
    VALUES ($1, 'not_connected')
    ON CONFLICT(platform) DO NOTHING
  `;
  for (const platform of sourcePlatforms) {
    await database.execute(insertSql, [platform]);
  }
}

export async function listCollectionConnections(database: SchemaDatabase) {
  return await database.query(`
    SELECT platform, status, last_verified_at AS "lastVerifiedAt"
    FROM collection_connections
    ORDER BY CASE platform WHEN '1688' THEN 1 WHEN 'shein' THEN 2 ELSE 3 END
  `);
}

export async function markCollectionConnectionVerified(
  database: SchemaDatabase,
  platform: SourcePlatform,
  now: Date,
): Promise<string> {
  const verifiedAt = now.toISOString();
  await database.transaction(async (tx) => {
    await tx.execute(
      `UPDATE collection_connections SET status = 'connected', last_verified_at = $1 WHERE platform = $2`,
      [verifiedAt, platform],
    );
    await tx.execute(
      `
        UPDATE collection_items
        SET status = 'queued', error_code = NULL, error_detail = NULL, updated_at = $1
        WHERE platform = $2 AND status = 'needs_login'
      `,
      [verifiedAt, platform],
    );
    await tx.execute(
      `
        UPDATE collection_batches
        SET status = 'queued', discovery_status = 'queued',
          discovery_error_code = NULL, discovery_error_detail = NULL, updated_at = $1
        WHERE platform = $2 AND status = 'needs_login'
      `,
      [verifiedAt, platform],
    );
    await tx.execute(
      `
        UPDATE collection_batches
        SET status = 'queued', updated_at = $1
        WHERE status = 'needs_login' AND batch_id IN (
          SELECT DISTINCT batch_id FROM collection_items
          WHERE platform = $2 AND status = 'queued'
        )
      `,
      [verifiedAt, platform],
    );
  });
  await recordCollectionOperation(
    database,
    "collection_connection_verified",
    "collection_connection",
    platform,
    { status: "connected" },
    now,
  );
  return verifiedAt;
}

export async function markCollectionConnectionNeedsLogin(
  database: SchemaDatabase,
  platform: SourcePlatform,
): Promise<void> {
  await database.execute(
    `UPDATE collection_connections SET status = 'needs_login' WHERE platform = $1`,
    [platform],
  );
}
