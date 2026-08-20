import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { sendJson, sendProblem } from "@commerce/service-runtime";
import {
  collectionProfileDirectory,
  sourcePlatforms,
  type BrowserSessionBoundary,
  type CollectionSourceAdapter,
  type SourcePlatform,
} from "./browser-session.js";
import { recordCollectionOperation } from "./operation-log.js";

export const profileLeaseMilliseconds = 15 * 60 * 1_000;
const profileLeaseRenewalMilliseconds = 60 * 1_000;

export interface CollectionConnectionDependencies {
  dataDir: string;
  browserSessions: BrowserSessionBoundary;
  adapters: Record<SourcePlatform, CollectionSourceAdapter>;
  now: () => Date;
}

export function migrateCollectionConnections(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS collection_connections (
      platform TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      last_verified_at TEXT,
      lease_owner TEXT,
      lease_expires_at TEXT
    ) STRICT;
  `);
  const insert = database.prepare(`
    INSERT OR IGNORE INTO collection_connections (platform, status)
    VALUES (?, 'not_connected')
  `);
  for (const platform of sourcePlatforms) {
    insert.run(platform);
  }
}

export function listCollectionConnections(database: DatabaseSync) {
  return database
    .prepare(`
      SELECT platform, status, last_verified_at AS lastVerifiedAt
      FROM collection_connections
      ORDER BY CASE platform WHEN '1688' THEN 1 WHEN 'shein' THEN 2 ELSE 3 END
    `)
    .all();
}

export async function connectCollectionSource(
  database: DatabaseSync,
  response: ServerResponse,
  platform: SourcePlatform,
  dependencies: CollectionConnectionDependencies,
): Promise<void> {
  const leaseOwner = acquireCollectionProfileLease(
    database,
    platform,
    dependencies.now(),
  );

  if (!leaseOwner) {
    sendProblem(response, {
      type: "urn:commerce-assistant:problem:profile-in-use",
      title: "Collection profile in use",
      status: 409,
      code: "profile_in_use",
      detail: `The ${platform} collection profile is already in use.`,
      retryable: true,
    });
    return;
  }

  let context;
  const stopLeaseHeartbeat = startCollectionProfileLeaseHeartbeat(
    database,
    platform,
    leaseOwner,
    dependencies.now,
  );
  try {
    context = await dependencies.browserSessions.openPersistentContext({
      platform,
      profileDirectory: collectionProfileDirectory(dependencies.dataDir, platform),
      visible: true,
    });
    const status = await dependencies.adapters[platform].connect(context);
    if (status === "needs_login") {
      database
        .prepare(`
          UPDATE collection_connections
          SET status = 'needs_login', lease_owner = NULL, lease_expires_at = NULL
          WHERE platform = ? AND lease_owner = ?
        `)
        .run(platform, leaseOwner);
      sendProblem(response, {
        type: "urn:commerce-assistant:problem:collection-connection-needs-login",
        title: "Collection connection needs login",
        status: 409,
        code: "collection_connection_needs_login",
        detail: `Complete login for the ${platform} collection connection.`,
        retryable: true,
      });
      return;
    }

    const verifiedAt = dependencies.now().toISOString();
    const verified = database
      .prepare(`
        UPDATE collection_connections
        SET status = 'connected', last_verified_at = ?,
          lease_owner = NULL, lease_expires_at = NULL
        WHERE platform = ? AND lease_owner = ?
      `)
      .run(verifiedAt, platform, leaseOwner);
    if (verified.changes !== 1) {
      sendProblem(response, {
        type: "urn:commerce-assistant:problem:profile-lease-lost",
        title: "Collection profile lease lost",
        status: 409,
        code: "profile_lease_lost",
        detail: `The ${platform} collection profile lease expired during verification.`,
        retryable: true,
      });
      return;
    }
    recordCollectionOperation(
      database,
      "collection_connection_verified",
      "collection_connection",
      platform,
      { status: "connected" },
      dependencies.now(),
    );
    sendJson(response, 200, {
      platform,
      status: "connected",
      lastVerifiedAt: verifiedAt,
    });
  } finally {
    stopLeaseHeartbeat();
    await context?.close();
    releaseCollectionProfileLease(database, platform, leaseOwner);
  }
}

export function acquireCollectionProfileLease(
  database: DatabaseSync,
  platform: SourcePlatform,
  now: Date,
): string | undefined {
  const owner = randomUUID();
  const expiresAt = new Date(now.getTime() + profileLeaseMilliseconds).toISOString();
  const result = database
    .prepare(`
      UPDATE collection_connections SET lease_owner = ?, lease_expires_at = ?
      WHERE platform = ? AND (lease_owner IS NULL OR lease_expires_at <= ?)
    `)
    .run(owner, expiresAt, platform, now.toISOString());
  return result.changes === 1 ? owner : undefined;
}

export function renewCollectionProfileLease(
  database: DatabaseSync,
  platform: SourcePlatform,
  owner: string,
  now: Date,
): boolean {
  const expiresAt = new Date(now.getTime() + profileLeaseMilliseconds).toISOString();
  return database
    .prepare(`
      UPDATE collection_connections SET lease_expires_at = ?
      WHERE platform = ? AND lease_owner = ?
    `)
    .run(expiresAt, platform, owner).changes === 1;
}

export function releaseCollectionProfileLease(
  database: DatabaseSync,
  platform: SourcePlatform,
  owner: string,
): void {
  database
    .prepare(`
      UPDATE collection_connections SET lease_owner = NULL, lease_expires_at = NULL
      WHERE platform = ? AND lease_owner = ?
    `)
    .run(platform, owner);
}

export function startCollectionProfileLeaseHeartbeat(
  database: DatabaseSync,
  platform: SourcePlatform,
  owner: string,
  now: () => Date,
): () => void {
  const timer = setInterval(() => {
    renewCollectionProfileLease(database, platform, owner, now());
  }, profileLeaseRenewalMilliseconds);
  timer.unref();
  return () => clearInterval(timer);
}
