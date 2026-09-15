import { createHash, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { addSqliteColumnIfMissing } from "@commerce/service-runtime";
import type { BrowserProvider, StoreBrowserBinding } from "./store-browser.js";

export type StorePlatform = "shein-us-marketplace";

export class StoreRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 400 | 404 | 409 | 422,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export function migrateStores(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS stores (
      store_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      platform TEXT NOT NULL CHECK (platform IN ('shein-us-marketplace')),
      platform_store_id TEXT NOT NULL,
      connection_status TEXT NOT NULL DEFAULT 'not_connected',
      lease_owner TEXT,
      lease_expires_at TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(platform, platform_store_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS store_idempotency (
      idempotency_key TEXT PRIMARY KEY,
      request_hash TEXT NOT NULL,
      store_id TEXT NOT NULL REFERENCES stores(store_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS browser_settings (
      singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
      active_provider TEXT NOT NULL CHECK (active_provider IN ('cloak', 'ziniao')),
      updated_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS store_browser_bindings (
      store_id TEXT NOT NULL REFERENCES stores(store_id) ON DELETE CASCADE,
      provider TEXT NOT NULL CHECK (provider IN ('ziniao')),
      external_store_id TEXT NOT NULL,
      external_store_name TEXT NOT NULL,
      verified_at TEXT NOT NULL,
      PRIMARY KEY (store_id, provider),
      UNIQUE (provider, external_store_id)
    ) STRICT;
    INSERT INTO browser_settings (singleton_id, active_provider, updated_at)
    VALUES (1, 'cloak', '1970-01-01T00:00:00.000Z') ON CONFLICT DO NOTHING;
  `);
  addSqliteColumnIfMissing(database, "stores", "lease_owner", "TEXT");
  addSqliteColumnIfMissing(database, "stores", "lease_expires_at", "TEXT");
}

export function createStore(database: DatabaseSync, body: unknown, idempotencyKey: string, now: Date) {
  const input = body as { storeId?: unknown; name?: unknown; platform?: unknown; platformStoreId?: unknown };
  if (typeof input?.name !== "string" || !input.name.trim()) {
    throw new StoreRequestError("invalid_request", "Store name is required.", 400);
  }
  if (input.platform !== "shein-us-marketplace") {
    throw new StoreRequestError("invalid_store_platform", "Choose a supported store platform.", 422);
  }
  if (typeof input.platformStoreId !== "string" || !input.platformStoreId.trim()) {
    throw new StoreRequestError("platform_store_id_required", "SHEIN store ID is required.", 400);
  }
  const platformStoreId = input.platformStoreId.trim();
  const requestHash = JSON.stringify({ name: input.name.trim(), platform: input.platform, platformStoreId });
  const existing = database.prepare(`
    SELECT request_hash AS requestHash, store_id AS storeId FROM store_idempotency WHERE idempotency_key = ?
  `).get(idempotencyKey) as { requestHash: string; storeId: string } | undefined;
  if (existing) {
    if (existing.requestHash !== requestHash) {
      throw new StoreRequestError("idempotency_key_reused", "The idempotency key was reused.", 409);
    }
    return { storeId: existing.storeId, idempotent: true };
  }
  const storeId = typeof input.storeId === "string" && input.storeId.trim() ? input.storeId.trim() : randomUUID();
  database.exec("BEGIN;");
  try {
    if (database.prepare("SELECT 1 FROM stores WHERE store_id = ? OR (platform = ? AND platform_store_id = ?)").get(storeId, input.platform, platformStoreId)) {
      throw new StoreRequestError("platform_store_id_exists", "This platform store ID has already been added.", 409);
    }
    database.prepare(`
      INSERT INTO stores (store_id, name, platform, platform_store_id, created_at) VALUES (?, ?, ?, ?, ?)
    `).run(storeId, input.name.trim(), input.platform, platformStoreId, now.toISOString());
    database.prepare(`
      INSERT INTO store_idempotency (idempotency_key, request_hash, store_id) VALUES (?, ?, ?)
    `).run(idempotencyKey, requestHash, storeId);
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
  return { storeId, idempotent: false };
}

export function listStores(database: DatabaseSync) {
  const stores = database.prepare(`
    SELECT store_id AS storeId, name, platform, platform_store_id AS platformStoreId,
      connection_status AS connectionStatus, created_at AS createdAt
    FROM stores ORDER BY created_at DESC, store_id DESC
  `).all() as Array<Record<string, unknown> & { storeId: string }>;
  const bindingQuery = database.prepare(`
    SELECT provider, external_store_id AS externalStoreId,
      external_store_name AS externalStoreName, verified_at AS verifiedAt
    FROM store_browser_bindings WHERE store_id = ?
  `);
  return stores.map((store) => ({
    ...store,
    browserBindings: Object.fromEntries(
      (bindingQuery.all(store.storeId) as unknown as StoreBrowserBinding[])
        .map(({ provider, ...binding }) => [provider, binding]),
    ),
  }));
}

export function getBrowserSettings(
  database: DatabaseSync,
  availableProviders: BrowserProvider[],
) {
  const row = database.prepare(`
    SELECT active_provider AS activeProvider, updated_at AS updatedAt
    FROM browser_settings WHERE singleton_id = 1
  `).get() as { activeProvider: BrowserProvider; updatedAt: string };
  return { ...row, availableProviders };
}

export function setActiveBrowserProvider(
  database: DatabaseSync,
  provider: unknown,
  availableProviders: BrowserProvider[],
  now: Date,
) {
  if (provider !== "cloak" && provider !== "ziniao") {
    throw new StoreRequestError("invalid_browser_provider", "Choose CloakBrowser or Ziniao.", 400);
  }
  if (!availableProviders.includes(provider)) {
    throw new StoreRequestError("browser_provider_unavailable", "The selected browser provider is unavailable.", 409);
  }
  if (provider === "ziniao") {
    const missing = database.prepare(`
      SELECT COUNT(*) AS count FROM stores store
      WHERE NOT EXISTS (
        SELECT 1 FROM store_browser_bindings binding
        WHERE binding.store_id = store.store_id AND binding.provider = 'ziniao'
      )
    `).get() as { count: number };
    if (Number(missing.count) > 0) {
      throw new StoreRequestError(
        "browser_binding_required",
        "Bind every managed SHEIN store to a Ziniao store before switching.",
        409,
      );
    }
  }
  database.prepare(`
    UPDATE browser_settings SET active_provider = ?, updated_at = ? WHERE singleton_id = 1
  `).run(provider, now.toISOString());
  return getBrowserSettings(database, availableProviders);
}

export function getActiveBrowserProvider(database: DatabaseSync): BrowserProvider {
  return (database.prepare(`
    SELECT active_provider AS activeProvider FROM browser_settings WHERE singleton_id = 1
  `).get() as { activeProvider: BrowserProvider }).activeProvider;
}

export function getStoreBrowserBinding(
  database: DatabaseSync,
  storeId: string,
  provider: BrowserProvider,
): StoreBrowserBinding | undefined {
  return database.prepare(`
    SELECT provider, external_store_id AS externalStoreId,
      external_store_name AS externalStoreName, verified_at AS verifiedAt
    FROM store_browser_bindings WHERE store_id = ? AND provider = ?
  `).get(storeId, provider) as StoreBrowserBinding | undefined;
}

export function setStoreBrowserBinding(
  database: DatabaseSync,
  storeId: string,
  provider: "ziniao",
  externalStoreId: string,
  externalStoreName: string,
  now: Date,
) {
  getStore(database, storeId);
  const conflict = database.prepare(`
    SELECT store_id AS storeId FROM store_browser_bindings
    WHERE provider = ? AND external_store_id = ? AND store_id <> ?
  `).get(provider, externalStoreId, storeId) as { storeId: string } | undefined;
  if (conflict) {
    throw new StoreRequestError(
      "browser_store_already_bound",
      "This Ziniao store is already bound to another target store.",
      409,
    );
  }
  database.prepare(`
    INSERT INTO store_browser_bindings (
      store_id, provider, external_store_id, external_store_name, verified_at
    ) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(store_id, provider) DO UPDATE SET
      external_store_id = excluded.external_store_id,
      external_store_name = excluded.external_store_name,
      verified_at = excluded.verified_at
  `).run(storeId, provider, externalStoreId, externalStoreName, now.toISOString());
  return getStoreBrowserBinding(database, storeId, provider)!;
}

export function getStore(database: DatabaseSync, storeId: string) {
  const store = database.prepare(`
    SELECT store_id AS storeId, name, platform, platform_store_id AS platformStoreId,
      connection_status AS connectionStatus, created_at AS createdAt
    FROM stores WHERE store_id = ?
  `).get(storeId) as {
    storeId: string; name: string; platform: StorePlatform; platformStoreId: string;
    connectionStatus: string; createdAt: string;
  } | undefined;
  if (!store) throw new StoreRequestError("not_found", "The store does not exist.", 404);
  return store;
}

export function setStoreConnectionStatus(database: DatabaseSync, storeId: string, status: string) {
  const result = database.prepare("UPDATE stores SET connection_status = ? WHERE store_id = ?").run(status, storeId);
  if (result.changes !== 1) throw new StoreRequestError("not_found", "The store does not exist.", 404);
  return { storeId, status };
}

export function deleteStore(database: DatabaseSync, dataDir: string, storeId: string): void {
  const store = getStore(database, storeId);
  database.exec("BEGIN;");
  try {
    database.prepare("DELETE FROM store_idempotency WHERE store_id = ?").run(storeId);
    database.prepare("DELETE FROM store_browser_bindings WHERE store_id = ?").run(storeId);
    database.prepare("DELETE FROM stores WHERE store_id = ?").run(storeId);
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
  rmSync(storeProfileDirectory(dataDir, store.platform, store.platformStoreId), { recursive: true, force: true });
}

export function storeProfileDirectory(dataDir: string, platform: StorePlatform, platformStoreId: string): string {
  const safeId = /^[A-Za-z0-9_-]+$/.test(platformStoreId)
    ? platformStoreId
    : createHash("sha256").update(platformStoreId).digest("hex").slice(0, 16);
  return join(dataDir, "profiles", `${platform}-${safeId}`);
}

export function fingerprintSeed(platformStoreId: string): number {
  const digest = createHash("sha256").update(`shein:${platformStoreId}`).digest();
  return 100_000 + (digest.readUInt32BE(0) % 900_000);
}
