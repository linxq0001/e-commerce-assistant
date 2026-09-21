import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { BrowserContext } from "playwright-core";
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

export interface CollectionProfileDependencies {
  dataDir: string;
  browserSessions: BrowserSessionBoundary;
  now: () => Date;
}

export interface CollectionConnectionDependencies extends CollectionProfileDependencies {
  adapters: Record<SourcePlatform, CollectionSourceAdapter>;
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
  const backgroundCheck = await withCollectionProfile(
    database,
    platform,
    dependencies,
    false,
    async (context, leaseOwner) => {
      const status = await dependencies.adapters[platform].connect(context);
      if (status === "connected") {
        sendVerifiedConnection(database, response, platform, leaseOwner, dependencies);
      }
      return status;
    },
  );

  if (!backgroundCheck.acquired) {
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

  if (backgroundCheck.value === "connected") return;

  let status = backgroundCheck.value;
  if (status === "needs_login") {
    const visibleLogin = await withCollectionProfile(
      database,
      platform,
      dependencies,
      true,
      async (context, leaseOwner) => {
        const result = await dependencies.adapters[platform].connect(context, { waitForLogin: true });
        if (result === "connected") {
          sendVerifiedConnection(database, response, platform, leaseOwner, dependencies);
        }
        return result;
      },
    );
    if (!visibleLogin.acquired) {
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
    if (visibleLogin.value === "connected") return;
    status = visibleLogin.value;
  }
  if (status !== "needs_login") {
    throw new Error(`The ${platform} connection verification returned no status.`);
  }
  database
    .prepare("UPDATE collection_connections SET status = 'needs_login' WHERE platform = ?")
    .run(platform);
  sendProblem(response, {
    type: "urn:commerce-assistant:problem:collection-connection-needs-login",
    title: "Collection connection needs login",
    status: 409,
    code: "collection_connection_needs_login",
    detail: `Complete login for the ${platform} collection connection.`,
    retryable: true,
  });
}

export async function recoverCollectionConnection(
  database: DatabaseSync,
  platform: SourcePlatform,
  dependencies: CollectionConnectionDependencies,
  recoveryUrl?: string,
): Promise<"connected" | "needs_login" | "profile_in_use"> {
  const visibleLogin = await withCollectionProfile(
    database,
    platform,
    dependencies,
    true,
    async (context, leaseOwner) => {
      const status = await dependencies.adapters[platform].connect(context, {
        waitForLogin: true,
        ...(recoveryUrl ? { recoveryUrl } : {}),
      });
      if (status === "connected") {
        markVerifiedConnection(database, platform, leaseOwner, dependencies);
      }
      return status;
    },
  );
  if (!visibleLogin.acquired) return "profile_in_use";
  if (visibleLogin.value === "connected") return "connected";
  database
    .prepare("UPDATE collection_connections SET status = 'needs_login' WHERE platform = ?")
    .run(platform);
  return "needs_login";
}

function sendVerifiedConnection(
  database: DatabaseSync,
  response: ServerResponse,
  platform: SourcePlatform,
  leaseOwner: string,
  dependencies: CollectionConnectionDependencies,
): void {
  const verifiedAt = markVerifiedConnection(
    database,
    platform,
    leaseOwner,
    dependencies,
  );
  if (!verifiedAt) {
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
  sendJson(response, 200, { platform, status: "connected", lastVerifiedAt: verifiedAt });
}

function markVerifiedConnection(
  database: DatabaseSync,
  platform: SourcePlatform,
  leaseOwner: string,
  dependencies: CollectionConnectionDependencies,
): string | undefined {
  const verifiedAt = dependencies.now().toISOString();
  const verified = database
    .prepare(
      "UPDATE collection_connections SET status = 'connected', last_verified_at = ? WHERE platform = ? AND lease_owner = ?",
    )
    .run(verifiedAt, platform, leaseOwner);
  if (verified.changes !== 1) {
    return undefined;
  }
  resumeLoginBlockedCollection(database, platform, dependencies.now());
  recordCollectionOperation(
    database,
    "collection_connection_verified",
    "collection_connection",
    platform,
    { status: "connected" },
    dependencies.now(),
  );
  return verifiedAt;
}

function resumeLoginBlockedCollection(
  database: DatabaseSync,
  platform: SourcePlatform,
  now: Date,
): void {
  const timestamp = now.toISOString();
  database.prepare(`
    UPDATE collection_items
    SET status = 'queued', error_code = NULL, error_detail = NULL, updated_at = ?
    WHERE platform = ? AND status = 'needs_login'
  `).run(timestamp, platform);
  database.prepare(`
    UPDATE collection_batches
    SET status = 'queued', discovery_status = 'queued',
      discovery_error_code = NULL, discovery_error_detail = NULL, updated_at = ?
    WHERE platform = ? AND status = 'needs_login'
  `).run(timestamp, platform);
  database.prepare(`
    UPDATE collection_batches
    SET status = 'queued', updated_at = ?
    WHERE status = 'needs_login' AND batch_id IN (
      SELECT DISTINCT batch_id FROM collection_items
      WHERE platform = ? AND status = 'queued'
    )
  `).run(timestamp, platform);
}

export async function withCollectionProfile<T>(
  database: DatabaseSync,
  platform: SourcePlatform,
  dependencies: CollectionProfileDependencies,
  visible: boolean,
  work: (context: BrowserContext, leaseOwner: string) => Promise<T>,
  prepare?: () => boolean,
): Promise<{ acquired: boolean; opened: boolean; value?: T }> {
  const leaseOwner = acquireCollectionProfileLease(
    database,
    platform,
    dependencies.now(),
  );
  if (!leaseOwner) return { acquired: false, opened: false };

  let context: BrowserContext | undefined;
  let leaseLost = false;
  const stopLeaseHeartbeat = startCollectionProfileLeaseHeartbeat(
    database,
    platform,
    leaseOwner,
    dependencies.now,
    () => {
      leaseLost = true;
      if (context) void Promise.resolve(context.close()).catch(() => undefined);
    },
  );
  try {
    if (prepare && !prepare()) return { acquired: true, opened: false };
    context = await dependencies.browserSessions.openPersistentContext({
      platform,
      profileDirectory: collectionProfileDirectory(
        dependencies.dataDir,
        platform,
      ),
      visible,
    });
    if (leaseLost) throw new Error(`The ${platform} profile lease was lost.`);
    const value = await work(context, leaseOwner);
    if (leaseLost) throw new Error(`The ${platform} profile lease was lost.`);
    return {
      acquired: true,
      opened: true,
      value,
    };
  } finally {
    try {
      await context?.close();
    } finally {
      stopLeaseHeartbeat();
      releaseCollectionProfileLease(database, platform, leaseOwner);
    }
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
  onLeaseLost?: () => void,
): () => void {
  let leaseLost = false;
  const timer = setInterval(() => {
    if (leaseLost) return;
    try {
      if (renewCollectionProfileLease(database, platform, owner, now())) return;
    } catch {
      // Treat database renewal failures as a lost lease.
    }
    leaseLost = true;
    onLeaseLost?.();
  }, profileLeaseRenewalMilliseconds);
  timer.unref();
  return () => clearInterval(timer);
}
