import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { BrowserContext } from "playwright-core";
import {
  isCloakSessionLimitError,
  sendJson,
  sendProblem,
  type AsyncServiceDatabase,
} from "@commerce/service-runtime";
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
  sessionLimitRetryDelaysMs?: number[];
}

const DEFAULT_POST_HANDSHAKE_SESSION_LIMIT_RETRY_DELAYS_MS = [3_000, 5_000, 8_000, 10_000];

function resolvePostHandshakeRetryDelays(override?: number[]): number[] {
  if (override) return override;
  const raw = process.env.CLOAK_POST_HANDSHAKE_RETRY_DELAYS_MS?.trim();
  if (!raw) return DEFAULT_POST_HANDSHAKE_SESSION_LIMIT_RETRY_DELAYS_MS;
  const parsed = raw
    .split(",")
    .map((item) => Number(item.trim()))
    .filter((value) => Number.isFinite(value) && value >= 0);
  return parsed.length > 0 ? parsed : DEFAULT_POST_HANDSHAKE_SESSION_LIMIT_RETRY_DELAYS_MS;
}

export interface CollectionConnectionDependencies extends CollectionProfileDependencies {
  adapters: Record<SourcePlatform, CollectionSourceAdapter>;
}

export async function migrateCollectionConnections(database: AsyncServiceDatabase): Promise<void> {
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

export async function listCollectionConnections(database: AsyncServiceDatabase) {
  return await database.query(`
    SELECT platform, status, last_verified_at AS "lastVerifiedAt"
    FROM collection_connections
    ORDER BY CASE platform WHEN '1688' THEN 1 WHEN 'shein' THEN 2 ELSE 3 END
  `);
}

export interface ConnectCollectionSourceOptions {
  forceVisible?: boolean;
  recoveryUrl?: string;
}

export async function connectCollectionSource(
  database: AsyncServiceDatabase,
  response: ServerResponse,
  platform: SourcePlatform,
  dependencies: CollectionConnectionDependencies,
  options: ConnectCollectionSourceOptions = {},
): Promise<void> {
  const forceVisible = options.forceVisible === true || Boolean(options.recoveryUrl);
  let status: "connected" | "needs_login" | undefined;
  if (!forceVisible) {
    const backgroundCheck = await withCollectionProfile(
      database,
      platform,
      dependencies,
      false,
      async (context, leaseOwner) => {
        const result = await dependencies.adapters[platform].connect(context);
        if (result === "connected") {
          await sendVerifiedConnection(database, response, platform, leaseOwner, dependencies);
        }
        return result;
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
    status = backgroundCheck.value;
  }

  if (forceVisible || status === "needs_login") {
    const visibleLogin = await withCollectionProfile(
      database,
      platform,
      dependencies,
      true,
      async (context, leaseOwner) => {
        const result = await dependencies.adapters[platform].connect(context, {
          waitForLogin: true,
          ...(options.recoveryUrl ? { recoveryUrl: options.recoveryUrl } : {}),
        });
        if (result === "connected") {
          await sendVerifiedConnection(database, response, platform, leaseOwner, dependencies);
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
  await database.execute(
    "UPDATE collection_connections SET status = 'needs_login' WHERE platform = $1",
    [platform],
  );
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
  database: AsyncServiceDatabase,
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
        await markVerifiedConnection(database, platform, leaseOwner, dependencies);
      }
      return status;
    },
  );
  if (!visibleLogin.acquired) return "profile_in_use";
  if (visibleLogin.value === "connected") return "connected";
  await database.execute(
    "UPDATE collection_connections SET status = 'needs_login' WHERE platform = $1",
    [platform],
  );
  return "needs_login";
}

async function sendVerifiedConnection(
  database: AsyncServiceDatabase,
  response: ServerResponse,
  platform: SourcePlatform,
  leaseOwner: string,
  dependencies: CollectionConnectionDependencies,
): Promise<void> {
  const verifiedAt = await markVerifiedConnection(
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

async function markVerifiedConnection(
  database: AsyncServiceDatabase,
  platform: SourcePlatform,
  leaseOwner: string,
  dependencies: CollectionConnectionDependencies,
): Promise<string | undefined> {
  const verifiedAt = dependencies.now().toISOString();
  const verified = await database.execute(
    "UPDATE collection_connections SET status = 'connected', last_verified_at = $1 WHERE platform = $2 AND lease_owner = $3",
    [verifiedAt, platform, leaseOwner],
  );
  if (verified.rowCount !== 1) {
    return undefined;
  }
  await resumeLoginBlockedCollection(database, platform, dependencies.now());
  await recordCollectionOperation(
    database,
    "collection_connection_verified",
    "collection_connection",
    platform,
    { status: "connected" },
    dependencies.now(),
  );
  return verifiedAt;
}

async function resumeLoginBlockedCollection(
  database: AsyncServiceDatabase,
  platform: SourcePlatform,
  now: Date,
): Promise<void> {
  const timestamp = now.toISOString();
  await database.execute(
    `
      UPDATE collection_items
      SET status = 'queued', error_code = NULL, error_detail = NULL, updated_at = $1
      WHERE platform = $2 AND status = 'needs_login'
    `,
    [timestamp, platform],
  );
  await database.execute(
    `
      UPDATE collection_batches
      SET status = 'queued', discovery_status = 'queued',
        discovery_error_code = NULL, discovery_error_detail = NULL, updated_at = $1
      WHERE platform = $2 AND status = 'needs_login'
    `,
    [timestamp, platform],
  );
  await database.execute(
    `
      UPDATE collection_batches
      SET status = 'queued', updated_at = $1
      WHERE status = 'needs_login' AND batch_id IN (
        SELECT DISTINCT batch_id FROM collection_items
        WHERE platform = $2 AND status = 'queued'
      )
    `,
    [timestamp, platform],
  );
}

export async function withCollectionProfile<T>(
  database: AsyncServiceDatabase,
  platform: SourcePlatform,
  dependencies: CollectionProfileDependencies,
  visible: boolean,
  work: (context: BrowserContext, leaseOwner: string) => Promise<T>,
  prepare?: () => boolean | Promise<boolean>,
): Promise<{ acquired: boolean; opened: boolean; value?: T }> {
  const leaseOwner = await acquireCollectionProfileLease(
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
  const retryDelaysMs = resolvePostHandshakeRetryDelays(dependencies.sessionLimitRetryDelaysMs);
  try {
    if (prepare && !(await prepare())) return { acquired: true, opened: false };
    for (let attempt = 0; ; attempt += 1) {
      try {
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
      } catch (error) {
        await context?.close().catch(() => undefined);
        context = undefined;
        if (leaseLost || !isCloakSessionLimitError(error) || attempt >= retryDelaysMs.length) {
          throw error;
        }
        const delayMs = retryDelaysMs[attempt]!;
        console.warn(
          JSON.stringify({
            event: "collection_cloak_session_limit_retry",
            platform,
            attempt: attempt + 1,
            delayMs,
            message: error instanceof Error ? error.message : String(error),
          }),
        );
        if (delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
        if (leaseLost) throw new Error(`The ${platform} profile lease was lost.`);
      }
    }
  } finally {
    try {
      await context?.close();
    } finally {
      stopLeaseHeartbeat();
      await releaseCollectionProfileLease(database, platform, leaseOwner);
    }
  }
}

export async function acquireCollectionProfileLease(
  database: AsyncServiceDatabase,
  platform: SourcePlatform,
  now: Date,
): Promise<string | undefined> {
  await reclaimDeadProcessLeaseIfNeeded(database, platform);
  const owner = `pid:${process.pid}:${randomUUID()}`;
  const expiresAt = new Date(now.getTime() + profileLeaseMilliseconds).toISOString();
  const result = await database.execute(
    `
      UPDATE collection_connections SET lease_owner = $1, lease_expires_at = $2
      WHERE platform = $3 AND (lease_owner IS NULL OR lease_expires_at <= $4)
    `,
    [owner, expiresAt, platform, now.toISOString()],
  );
  return result.rowCount === 1 ? owner : undefined;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function reclaimDeadProcessLeaseIfNeeded(
  database: AsyncServiceDatabase,
  platform: SourcePlatform,
): Promise<void> {
  const rows = await database.query<{ leaseOwner: string | null }>(
    `SELECT lease_owner AS "leaseOwner" FROM collection_connections WHERE platform = $1`,
    [platform],
  );
  const currentOwner = rows[0]?.leaseOwner;
  if (!currentOwner) return;
  const match = /^pid:(\d+):/.exec(currentOwner);
  if (!match?.[1]) return;
  if (isProcessAlive(Number(match[1]))) return;
  await database.execute(
    `
      UPDATE collection_connections SET lease_owner = NULL, lease_expires_at = NULL
      WHERE platform = $1 AND lease_owner = $2
    `,
    [platform, currentOwner],
  );
}

export async function renewCollectionProfileLease(
  database: AsyncServiceDatabase,
  platform: SourcePlatform,
  owner: string,
  now: Date,
): Promise<boolean> {
  const expiresAt = new Date(now.getTime() + profileLeaseMilliseconds).toISOString();
  const result = await database.execute(
    `
      UPDATE collection_connections SET lease_expires_at = $1
      WHERE platform = $2 AND lease_owner = $3
    `,
    [expiresAt, platform, owner],
  );
  return result.rowCount === 1;
}

export async function releaseCollectionProfileLease(
  database: AsyncServiceDatabase,
  platform: SourcePlatform,
  owner: string,
): Promise<void> {
  await database.execute(
    `
      UPDATE collection_connections SET lease_owner = NULL, lease_expires_at = NULL
      WHERE platform = $1 AND lease_owner = $2
    `,
    [platform, owner],
  );
}

export function startCollectionProfileLeaseHeartbeat(
  database: AsyncServiceDatabase,
  platform: SourcePlatform,
  owner: string,
  now: () => Date,
  onLeaseLost?: () => void,
): () => void {
  let leaseLost = false;
  const timer = setInterval(() => {
    void (async () => {
      if (leaseLost) return;
      try {
        if (await renewCollectionProfileLease(database, platform, owner, now())) return;
      } catch {
        // Treat database renewal failures as a lost lease.
      }
      leaseLost = true;
      onLeaseLost?.();
    })();
  }, profileLeaseRenewalMilliseconds);
  timer.unref();
  return () => clearInterval(timer);
}
