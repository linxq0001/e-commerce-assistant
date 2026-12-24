import {
  createAsyncLocalWorker,
  openAsyncServiceDatabase,
  type AsyncServiceDatabase,
  type LocalWorker,
  type LocalWorkerOptions,
} from "@commerce/service-runtime";
import {
  createCloakBrowserSessionBoundary,
  SourceLoginRequiredError,
  type BrowserSessionBoundary,
  type CollectionSourceAdapter,
  type SourcePlatform,
} from "./browser-session.js";
import {
  migrateCollectionConnections,
  recoverCollectionConnection,
  withCollectionProfile,
} from "./collection-connections.js";
import {
  insertCollectionItem,
  migrateCollectionStore,
} from "./collection-store.js";
import { normalizeSourceUrl } from "./collection-url.js";
import {
  CollectionValidationError,
  persistCollectedProduct,
} from "./collected-product-store.js";
import { processCloudCollectionJobs } from "./cloud-job-consumer.js";
import { collectionServiceDefinition } from "./definition.js";
import { createSourceAdapters } from "./source-adapters.js";

export interface CollectionWorkerOptions extends LocalWorkerOptions {
  browserSessions?: BrowserSessionBoundary;
  adapters?: Record<SourcePlatform, CollectionSourceAdapter>;
  now?: () => Date;
  pollIntervalMs?: number;
}

export interface CollectionWorker extends LocalWorker {
  runOnce: () => Promise<boolean>;
  runUntilIdle: () => Promise<void>;
}

export async function createCollectionWorker(
  options: CollectionWorkerOptions,
): Promise<CollectionWorker> {
  const heartbeat = await createAsyncLocalWorker(collectionServiceDefinition, options);
  const database = await openAsyncServiceDatabase(
    collectionServiceDefinition,
    options,
    async (openedDatabase) => {
      await migrateCollectionConnections(openedDatabase);
      await migrateCollectionStore(openedDatabase);
    },
  );
  const browserSessions =
    options.browserSessions ?? createCloakBrowserSessionBoundary();
  const adapters = options.adapters ?? createSourceAdapters();
  const now = options.now ?? (() => new Date());
  let closed = false;
  let running = false;
  const attemptedBlockedLoginRecovery = new Set<SourcePlatform>();

  const runOnce = async () => {
    if (closed || running) return false;
    running = true;
    try {
      if (await processCloudCollectionJobs(database, {
        now: now(),
        dataDir: options.dataDir,
        browserSessions,
        adapters,
      })) {
        return true;
      }
      if (await recoverPersistedLoginBlockedWork(
        database,
        browserSessions,
        adapters,
        now,
        options.dataDir,
        attemptedBlockedLoginRecovery,
      )) {
        return true;
      }
      if (await processListDiscovery(database, browserSessions, adapters, now, options.dataDir)) {
        return true;
      }
      return await processQueuedItems(
        database,
        browserSessions,
        adapters,
        now,
        options.dataDir,
      );
    } finally {
      running = false;
    }
  };

  const polling = options.pollIntervalMs
    ? setInterval(() => void runOnce().catch(() => undefined), options.pollIntervalMs)
    : undefined;
  polling?.unref?.();

  return {
    runOnce,
    runUntilIdle: async () => {
      while (await runOnce()) {
        // Each cycle claims bounded work and persists its result before continuing.
      }
    },
    close: async () => {
      if (closed) return;
      closed = true;
      if (polling) clearInterval(polling);
      await heartbeat.close();
      await database.close();
    },
  };
}

async function recoverPersistedLoginBlockedWork(
  database: AsyncServiceDatabase,
  browserSessions: BrowserSessionBoundary,
  adapters: Record<SourcePlatform, CollectionSourceAdapter>,
  now: () => Date,
  dataDir: string,
  attemptedPlatforms: Set<SourcePlatform>,
): Promise<boolean> {
  const platforms = await database.query<{ platform: SourcePlatform }>(`
    SELECT DISTINCT platform FROM (
      SELECT platform FROM collection_items WHERE status = 'needs_login'
      UNION
      SELECT platform FROM collection_batches
      WHERE status = 'needs_login' AND platform IS NOT NULL
    ) AS blocked ORDER BY platform
  `);
  const platform = platforms.find(({ platform: candidate }) => !attemptedPlatforms.has(candidate))?.platform;
  if (!platform) return false;
  const blocked = await database.queryOne<{ recoveryUrl: string }>(
    `
      SELECT recovery_url AS "recoveryUrl" FROM (
        SELECT submitted_url AS recovery_url, created_at
        FROM collection_items WHERE platform = $1 AND status = 'needs_login'
        UNION ALL
        SELECT COALESCE(discovery_cursor, list_url) AS recovery_url, created_at
        FROM collection_batches
        WHERE platform = $2 AND status = 'needs_login' AND list_url IS NOT NULL
      ) AS candidates ORDER BY created_at LIMIT 1
    `,
    [platform, platform],
  );

  const recovery = await recoverCollectionConnection(
    database,
    platform,
    { dataDir, browserSessions, adapters, now },
    blocked?.recoveryUrl,
  );
  if (recovery === "profile_in_use") return false;
  attemptedPlatforms.add(platform);
  return recovery === "connected";
}

async function processListDiscovery(
  database: AsyncServiceDatabase,
  browserSessions: BrowserSessionBoundary,
  adapters: Record<SourcePlatform, CollectionSourceAdapter>,
  now: () => Date,
  dataDir: string,
): Promise<boolean> {
  const batch = await database.queryOne<{
    batchId: string;
    platform: SourcePlatform;
    listUrl: string;
    discoveryCursor: string | null;
    discoveredCount: number;
  }>(`
    SELECT batch_id AS "batchId", platform, list_url AS "listUrl",
      discovery_cursor AS "discoveryCursor", discovered_count AS "discoveredCount"
    FROM collection_batches
    WHERE kind = 'list' AND discovery_status = 'queued'
    ORDER BY created_at LIMIT 1
  `);
  if (!batch) return false;
  const timestamp = now().toISOString();
  const claimed = await database.execute(
    `
      UPDATE collection_batches
      SET discovery_status = 'discovering', updated_at = $1,
        discovery_error_code = NULL, discovery_error_detail = NULL
      WHERE batch_id = $2 AND discovery_status = 'queued'
    `,
    [timestamp, batch.batchId],
  );
  if (claimed.rowCount !== 1) return false;
  if (!(await connectionReady(database, batch.platform))) {
    const recovery = await recoverCollectionConnection(
      database,
      batch.platform,
      { dataDir, browserSessions, adapters, now },
      batch.discoveryCursor ?? batch.listUrl,
    );
    if (recovery === "connected") {
      await database.execute(
        `
          UPDATE collection_batches
          SET discovery_status = 'queued', status = 'queued', updated_at = $1,
            discovery_error_code = NULL, discovery_error_detail = NULL
          WHERE batch_id = $2
        `,
        [timestamp, batch.batchId],
      );
      return true;
    }
    await database.execute(
      `
        UPDATE collection_batches
        SET discovery_status = 'queued', status = 'needs_login', updated_at = $1,
          discovery_error_code = 'collection_connection_needs_login',
          discovery_error_detail = 'Reconnect this source before retrying.'
        WHERE batch_id = $2
      `,
      [timestamp, batch.batchId],
    );
    return false;
  }
  try {
    const profile = await withCollectionProfile(
      database,
      batch.platform,
      { dataDir, browserSessions, now },
      false,
      async (context) => {
        const discovered = await adapters[batch.platform].discoverProducts(
          context,
          batch.listUrl,
          batch.discoveryCursor ?? undefined,
        );
        await database.transaction(async (tx) => {
          const remaining = Math.max(0, 100 - batch.discoveredCount);
          const accepted = discovered.productUrls.slice(0, remaining);
          let inserted = 0;
          for (const submittedUrl of accepted) {
            const normalized = normalizeSourceUrl(submittedUrl, "detail");
            if (
              normalized?.platform === batch.platform &&
              (await insertCollectionItem(
                tx,
                batch.batchId,
                submittedUrl,
                normalized,
                timestamp,
              ))
            ) {
              inserted += 1;
            }
          }
          const count = batch.discoveredCount + inserted;
          const capped =
            count >= 100 &&
            (discovered.productUrls.length > remaining ||
              Boolean(discovered.nextCursor));
          const done = capped || !discovered.nextCursor;
          await tx.execute(
            `
              UPDATE collection_batches
              SET discovery_status = $1, discovery_cursor = $2, discovered_count = $3,
                capped = $4, status = 'queued', updated_at = $5 WHERE batch_id = $6
            `,
            [
              done ? "completed" : "queued",
              done ? null : (discovered.nextCursor ?? null),
              count,
              capped ? 1 : 0,
              timestamp,
              batch.batchId,
            ],
          );
        });
      },
    );
    if (!profile.acquired) {
      await database.execute(
        "UPDATE collection_batches SET discovery_status = 'queued' WHERE batch_id = $1",
        [batch.batchId],
      );
      return false;
    }
  } catch (error) {
    if (error instanceof SourceLoginRequiredError) {
      const recovery = await recoverCollectionConnection(
        database,
        batch.platform,
        { dataDir, browserSessions, adapters, now },
        error.recoveryUrl ?? batch.discoveryCursor ?? batch.listUrl,
      );
      if (recovery === "connected") {
        await database.execute(
          `
            UPDATE collection_batches
            SET discovery_status = 'queued', status = 'queued', updated_at = $1,
              discovery_error_code = NULL, discovery_error_detail = NULL
            WHERE batch_id = $2
          `,
          [now().toISOString(), batch.batchId],
        );
        return true;
      }
      await database.execute(
        "UPDATE collection_connections SET status = 'needs_login' WHERE platform = $1",
        [batch.platform],
      );
      await database.execute(
        `
          UPDATE collection_batches
          SET discovery_status = 'queued', status = 'needs_login', updated_at = $1,
            discovery_error_code = 'collection_connection_needs_login',
            discovery_error_detail = 'Reconnect this source before retrying.'
          WHERE batch_id = $2
        `,
        [timestamp, batch.batchId],
      );
    } else {
      await database.execute(
        `
          UPDATE collection_batches
          SET discovery_status = 'failed', status = 'failed', updated_at = $1,
            discovery_error_code = 'list_discovery_failed',
            discovery_error_detail = 'The authorized list could not be discovered.'
          WHERE batch_id = $2
        `,
        [timestamp, batch.batchId],
      );
    }
  }
  return true;
}

async function processQueuedItems(
  database: AsyncServiceDatabase,
  browserSessions: BrowserSessionBoundary,
  adapters: Record<SourcePlatform, CollectionSourceAdapter>,
  now: () => Date,
  dataDir: string,
): Promise<boolean> {
  const platforms = await database.query<{ platform: SourcePlatform }>(`
    SELECT DISTINCT platform FROM collection_items
    WHERE status = 'queued' ORDER BY platform
  `);
  if (!platforms.length) return false;
  let didWork = false;
  const rowOrder = "ctid";
  await Promise.all(
    platforms.map(async ({ platform }) => {
      const items = await database.query<{
        itemId: string;
        submittedUrl: string;
        sourceProductId: string | null;
      }>(
        `
          SELECT item_id AS "itemId", submitted_url AS "submittedUrl",
            source_product_id AS "sourceProductId"
          FROM collection_items
          WHERE platform = $1 AND status = 'queued'
          ORDER BY created_at, ${rowOrder} LIMIT 3
        `,
        [platform],
      );
      if (!items.length) return;
      const timestamp = now().toISOString();
      if (!(await connectionReady(database, platform))) {
        const recovery = await recoverCollectionConnection(
          database,
          platform,
          { dataDir, browserSessions, adapters, now },
          items[0]?.submittedUrl,
        );
        if (recovery === "connected") {
          didWork = true;
          return;
        }
        const markNeedsLoginSql = `
          UPDATE collection_items
          SET status = 'needs_login', error_code = 'collection_connection_needs_login',
            error_detail = 'Reconnect this source before retrying.', updated_at = $1
          WHERE item_id = $2 AND status = 'queued'
        `;
        for (const item of items) {
          await database.execute(markNeedsLoginSql, [timestamp, item.itemId]);
        }
        return;
      }
      let claimed: typeof items = [];
      try {
        const profile = await withCollectionProfile(
          database,
          platform,
          { dataDir, browserSessions, now },
          false,
          async (context) => {
            const captures = await Promise.all(
              claimed.map(async (item) => {
                try {
                  const captured = await adapters[
                    platform
                  ].captureProduct(context!, item.submittedUrl);
                  return { item, captured } as const;
                } catch (error) {
                  if (error instanceof SourceLoginRequiredError) {
                    await context?.close().catch(() => undefined);
                  }
                  return { item, error } as const;
                }
              }),
            );
            const loginCapture = captures.find(
              (capture) =>
                "error" in capture &&
                capture.error instanceof SourceLoginRequiredError,
            );
            const loginError =
              loginCapture &&
              "error" in loginCapture &&
              loginCapture.error instanceof SourceLoginRequiredError
                ? loginCapture.error
                : undefined;
            if (loginError) {
              throw loginError;
            }
            for (const capture of captures) {
              const { item } = capture;
              try {
                if ("error" in capture) throw capture.error;
                const { captured } = capture;
                const result = await persistCollectedProduct(database, dataDir, {
                  itemId: item.itemId,
                  platform,
                  submittedUrl: item.submittedUrl,
                  parserVersion:
                    adapters[platform].parserVersion ?? `${platform}-1.0.0`,
                  captured,
                  now: now(),
                  ...(item.sourceProductId
                    ? { replaceSourceProductId: item.sourceProductId }
                    : {}),
                });
                if (result.duplicate) {
                  await database.execute(
                    `
                      UPDATE collection_items
                      SET status = 'duplicate', source_product_id = $1,
                        platform_product_id = $2, canonical_url = $3, updated_at = $4
                      WHERE item_id = $5
                    `,
                    [
                      result.sourceProductId,
                      captured.productId,
                      captured.canonicalUrl,
                      now().toISOString(),
                      item.itemId,
                    ],
                  );
                }
              } catch (error) {
                const code =
                  error instanceof CollectionValidationError
                    ? error.code
                    : "source_capture_failed";
                const detail =
                  error instanceof Error
                    ? error.message
                    : "The source capture failed.";
                await database.execute(
                  `
                    UPDATE collection_items
                    SET status = $1, error_code = $2, error_detail = $3, updated_at = $4
                    WHERE item_id = $5
                  `,
                  ["failed", code, detail, now().toISOString(), item.itemId],
                );
              }
            }
          },
          async () => {
            const claimSql = `
              UPDATE collection_items SET status = 'collecting', updated_at = $1
              WHERE item_id = $2 AND status = 'queued'
            `;
            const results = await Promise.all(
              items.map(async (item) => {
                const res = await database.execute(claimSql, [timestamp, item.itemId]);
                return res.rowCount === 1 ? item : null;
              }),
            );
            claimed = results.filter((item): item is (typeof items)[number] => item !== null);
            if (claimed.length) didWork = true;
            return claimed.length > 0;
          },
        );
        if (!profile.acquired || !profile.opened) return;
      } catch (error) {
        if (error instanceof SourceLoginRequiredError) {
          const recovery = await recoverCollectionConnection(
            database,
            platform,
            { dataDir, browserSessions, adapters, now },
            error.recoveryUrl,
          );
          if (recovery === "connected") {
            const requeueSql = `
              UPDATE collection_items
              SET status = 'queued', error_code = NULL, error_detail = NULL, updated_at = $1
              WHERE item_id = $2 AND status = 'collecting'
            `;
            for (const item of claimed) {
              await database.execute(requeueSql, [now().toISOString(), item.itemId]);
            }
            return;
          }
          const markNeedsLoginSql = `
            UPDATE collection_items
            SET status = 'needs_login', error_code = 'collection_connection_needs_login',
              error_detail = $1, updated_at = $2 WHERE item_id = $3 AND status = 'collecting'
          `;
          for (const item of claimed) {
            await database.execute(markNeedsLoginSql, [error.message, now().toISOString(), item.itemId]);
          }
          return;
        }
        const interruptSql = `
          UPDATE collection_items
          SET status = 'interrupted', error_code = 'browser_context_start_failed',
            error_detail = 'The browser session could not start; retry this item.',
            updated_at = $1 WHERE item_id = $2 AND status = 'collecting'
        `;
        for (const item of claimed) {
          await database.execute(interruptSql, [now().toISOString(), item.itemId]);
        }
      }
    }),
  );
  return didWork;
}

async function connectionReady(database: AsyncServiceDatabase, platform: SourcePlatform): Promise<boolean> {
  return Boolean(
    await database.queryOne(
      "SELECT 1 FROM collection_connections WHERE platform = $1 AND status = 'connected'",
      [platform],
    ),
  );
}
