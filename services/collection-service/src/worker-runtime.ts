import {
  createLocalWorker,
  openServiceDatabase,
  type LocalWorker,
  type LocalWorkerOptions,
} from "@commerce/service-runtime";
import type { DatabaseSync } from "node:sqlite";
import {
  createCloakBrowserSessionBoundary,
  SourceLoginRequiredError,
  type BrowserSessionBoundary,
  type CapturedProduct,
  type CollectionSourceAdapter,
  type SourcePlatform,
} from "./browser-session.js";
import {
  migrateCollectionConnections,
  withCollectionProfile,
} from "./collection-connections.js";
import {
  insertCollectionItem,
  migrateCollectionStore,
} from "./collection-store.js";
import { normalizeSourceUrl } from "./collection-url.js";
import {
  CaptureValidationError,
  persistCapturedSnapshot,
} from "./snapshot-builder.js";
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

export function createCollectionWorker(
  options: CollectionWorkerOptions,
): CollectionWorker {
  const heartbeat = createLocalWorker(collectionServiceDefinition, options);
  const database = openServiceDatabase(collectionServiceDefinition, options);
  migrateCollectionConnections(database);
  migrateCollectionStore(database);
  const browserSessions =
    options.browserSessions ?? createCloakBrowserSessionBoundary();
  const adapters = options.adapters ?? createSourceAdapters();
  const now = options.now ?? (() => new Date());
  let closed = false;
  let running = false;

  const runOnce = async () => {
    if (closed || running) return false;
    running = true;
    try {
      if (await processListDiscovery(database, browserSessions, adapters, now, options.dataDir)) {
        return true;
      }
      return processQueuedItems(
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

  return {
    runOnce,
    runUntilIdle: async () => {
      while (await runOnce()) {
        // Each cycle claims bounded work and persists its result before continuing.
      }
    },
    close: () => {
      if (closed) return;
      closed = true;
      if (polling) clearInterval(polling);
      heartbeat.close();
      database.close();
    },
  };
}

async function processListDiscovery(
  database: DatabaseSync,
  browserSessions: BrowserSessionBoundary,
  adapters: Record<SourcePlatform, CollectionSourceAdapter>,
  now: () => Date,
  dataDir: string,
): Promise<boolean> {
  const batch = database
    .prepare(`
      SELECT batch_id AS batchId, platform, list_url AS listUrl,
        discovery_cursor AS discoveryCursor, discovered_count AS discoveredCount
      FROM collection_batches
      WHERE kind = 'list' AND discovery_status = 'queued'
      ORDER BY created_at LIMIT 1
    `)
    .get() as
    | {
        batchId: string;
        platform: SourcePlatform;
        listUrl: string;
        discoveryCursor: string | null;
        discoveredCount: number;
      }
    | undefined;
  if (!batch) return false;
  const timestamp = now().toISOString();
  const claimed = database
    .prepare(`
      UPDATE collection_batches
      SET discovery_status = 'discovering', updated_at = ?,
        discovery_error_code = NULL, discovery_error_detail = NULL
      WHERE batch_id = ? AND discovery_status = 'queued'
    `)
    .run(timestamp, batch.batchId);
  if (claimed.changes !== 1) return false;
  if (!connectionReady(database, batch.platform)) {
    database
      .prepare(`
        UPDATE collection_batches
        SET discovery_status = 'queued', status = 'needs_login', updated_at = ?,
          discovery_error_code = 'collection_connection_needs_login',
          discovery_error_detail = 'Reconnect this source before retrying.'
        WHERE batch_id = ?
      `)
      .run(timestamp, batch.batchId);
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
        database.exec("BEGIN IMMEDIATE;");
        try {
          const remaining = Math.max(0, 100 - batch.discoveredCount);
          const accepted = discovered.productUrls.slice(0, remaining);
          let inserted = 0;
          for (const submittedUrl of accepted) {
            const normalized = normalizeSourceUrl(submittedUrl, "detail");
            if (
              normalized?.platform === batch.platform &&
              insertCollectionItem(
                database,
                batch.batchId,
                submittedUrl,
                normalized,
                timestamp,
              )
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
          database
            .prepare(
              `
              UPDATE collection_batches
              SET discovery_status = ?, discovery_cursor = ?, discovered_count = ?,
                capped = ?, status = 'queued', updated_at = ? WHERE batch_id = ?
            `,
            )
            .run(
              done ? "completed" : "queued",
              done ? null : (discovered.nextCursor ?? null),
              count,
              capped ? 1 : 0,
              timestamp,
              batch.batchId,
            );
          database.exec("COMMIT;");
        } catch (error) {
          try {
            database.exec("ROLLBACK;");
          } catch {
            // Preserve the discovery error when SQLite already rolled back.
          }
          throw error;
        }
      },
    );
    if (!profile.acquired) {
      database
        .prepare(
          "UPDATE collection_batches SET discovery_status = 'queued' WHERE batch_id = ?",
        )
        .run(batch.batchId);
      return false;
    }
  } catch (error) {
    if (error instanceof SourceLoginRequiredError) {
      database
        .prepare("UPDATE collection_connections SET status = 'needs_login' WHERE platform = ?")
        .run(batch.platform);
      database
        .prepare(`
          UPDATE collection_batches
          SET discovery_status = 'queued', status = 'needs_login', updated_at = ?,
            discovery_error_code = 'collection_connection_needs_login',
            discovery_error_detail = 'Reconnect this source before retrying.'
          WHERE batch_id = ?
        `)
        .run(timestamp, batch.batchId);
    } else {
      database
        .prepare(`
          UPDATE collection_batches
          SET discovery_status = 'failed', status = 'failed', updated_at = ?,
            discovery_error_code = 'list_discovery_failed',
            discovery_error_detail = 'The authorized list could not be discovered.'
          WHERE batch_id = ?
        `)
        .run(timestamp, batch.batchId);
    }
  }
  return true;
}

async function processQueuedItems(
  database: DatabaseSync,
  browserSessions: BrowserSessionBoundary,
  adapters: Record<SourcePlatform, CollectionSourceAdapter>,
  now: () => Date,
  dataDir: string,
): Promise<boolean> {
  const platforms = database
    .prepare(`
      SELECT DISTINCT platform FROM collection_items
      WHERE status = 'queued' ORDER BY platform
    `)
    .all() as Array<{ platform: SourcePlatform }>;
  if (!platforms.length) return false;
  let didWork = false;
  await Promise.all(
    platforms.map(async ({ platform }) => {
      const items = database
        .prepare(`
          SELECT item_id AS itemId, submitted_url AS submittedUrl,
            correction_source_product_id AS correctionSourceProductId,
            correction_reason AS correctionReason,
            supersedes_snapshot_id AS supersedesSnapshotId,
            standard_category_id AS standardCategoryId
          FROM collection_items
          WHERE platform = ? AND status = 'queued'
          ORDER BY created_at, rowid LIMIT 3
        `)
        .all(platform) as Array<{
        itemId: string;
        submittedUrl: string;
        correctionSourceProductId: string | null;
        correctionReason: string | null;
        supersedesSnapshotId: string | null;
        standardCategoryId: CapturedProduct["standardCategoryId"] | null;
      }>;
      if (!items.length) return;
      const timestamp = now().toISOString();
      if (!connectionReady(database, platform)) {
        const markNeedsLogin = database.prepare(`
          UPDATE collection_items
          SET status = 'needs_login', error_code = 'collection_connection_needs_login',
            error_detail = 'Reconnect this source before retrying.', updated_at = ?
          WHERE item_id = ? AND status = 'queued'
        `);
        for (const item of items) markNeedsLogin.run(timestamp, item.itemId);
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
                  const adapterCapture = await adapters[
                    platform
                  ].captureProduct(context!, item.submittedUrl);
                  const captured =
                    item.standardCategoryId &&
                    !adapterCapture.standardCategoryId
                      ? {
                          ...adapterCapture,
                          standardCategoryId: item.standardCategoryId,
                        }
                      : adapterCapture;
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
              database
                .prepare(
                  "UPDATE collection_connections SET status = 'needs_login' WHERE platform = ?",
                )
                .run(platform);
              const markNeedsLogin = database.prepare(`
            UPDATE collection_items
            SET status = 'needs_login', error_code = 'collection_connection_needs_login',
              error_detail = ?, updated_at = ? WHERE item_id = ?
          `);
              for (const { item } of captures) {
                markNeedsLogin.run(
                  loginError.message,
                  now().toISOString(),
                  item.itemId,
                );
              }
              return;
            }
            for (const capture of captures) {
              const { item } = capture;
              try {
                if ("error" in capture) throw capture.error;
                const { captured } = capture;
                const result = persistCapturedSnapshot(database, dataDir, {
                  itemId: item.itemId,
                  platform,
                  submittedUrl: item.submittedUrl,
                  parserVersion:
                    adapters[platform].parserVersion ?? `${platform}-1.0.0`,
                  captured,
                  now: now(),
                  ...(item.correctionSourceProductId
                    ? { sourceProductId: item.correctionSourceProductId }
                    : {}),
                  ...(item.supersedesSnapshotId
                    ? { supersedesSnapshotId: item.supersedesSnapshotId }
                    : {}),
                  ...(item.correctionReason
                    ? { correctionReason: item.correctionReason }
                    : {}),
                });
                if (result.duplicate) {
                  database
                    .prepare(
                      `
                  UPDATE collection_items
                  SET status = 'duplicate', source_product_id = ?,
                    platform_product_id = ?, canonical_url = ?, updated_at = ?
                  WHERE item_id = ?
                `,
                    )
                    .run(
                      result.sourceProductId,
                      captured.productId,
                      captured.canonicalUrl,
                      now().toISOString(),
                      item.itemId,
                    );
                }
              } catch (error) {
                const code =
                  error instanceof CaptureValidationError
                    ? error.code
                    : "source_capture_failed";
                const detail =
                  error instanceof Error
                    ? error.message
                    : "The source capture failed.";
                const status =
                  code === "standard_category_required"
                    ? "needs_category"
                    : "failed";
                database
                  .prepare(
                    `
                UPDATE collection_items
                SET status = ?, error_code = ?, error_detail = ?, updated_at = ?
                WHERE item_id = ?
              `,
                  )
                  .run(status, code, detail, now().toISOString(), item.itemId);
              }
            }
          },
          () => {
            const claim = database.prepare(`
              UPDATE collection_items SET status = 'collecting', updated_at = ?
              WHERE item_id = ? AND status = 'queued'
            `);
            claimed = items.filter(
              (item) => claim.run(timestamp, item.itemId).changes === 1,
            );
            if (claimed.length) didWork = true;
            return claimed.length > 0;
          },
        );
        if (!profile.acquired || !profile.opened) return;
      } catch {
        const interrupt = database.prepare(`
          UPDATE collection_items
          SET status = 'interrupted', error_code = 'browser_context_start_failed',
            error_detail = 'The browser session could not start; retry this item.',
            updated_at = ? WHERE item_id = ? AND status = 'collecting'
        `);
        for (const item of claimed)
          interrupt.run(now().toISOString(), item.itemId);
      }
    }),
  );
  return didWork;
}

function connectionReady(database: DatabaseSync, platform: SourcePlatform): boolean {
  return Boolean(
    database
      .prepare("SELECT 1 FROM collection_connections WHERE platform = ? AND status = 'connected'")
      .get(platform),
  );
}
