import { randomUUID } from "node:crypto";
import {
  addColumnIfMissing,
  type SchemaDatabase,
  type SchemaQueryable,
} from "../../db/schema-db.js";
import { StoreRequestError } from "./errors.js";
import type { BrowserProvider, StoreBrowserBinding, StorePlatform } from "./types.js";

export async function migrateStores(database: SchemaDatabase): Promise<void> {
  await database.exec(`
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
    );
    CREATE TABLE IF NOT EXISTS store_idempotency (
      idempotency_key TEXT PRIMARY KEY,
      request_hash TEXT NOT NULL,
      store_id TEXT NOT NULL REFERENCES stores(store_id)
    );
    CREATE TABLE IF NOT EXISTS browser_settings (
      singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
      active_provider TEXT NOT NULL CHECK (active_provider IN ('cloak', 'ziniao')),
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS store_browser_bindings (
      store_id TEXT NOT NULL REFERENCES stores(store_id) ON DELETE CASCADE,
      provider TEXT NOT NULL CHECK (provider IN ('ziniao')),
      external_store_id TEXT NOT NULL,
      external_store_name TEXT NOT NULL,
      verified_at TEXT NOT NULL,
      PRIMARY KEY (store_id, provider),
      UNIQUE (provider, external_store_id)
    );
    CREATE TABLE IF NOT EXISTS store_openapi_credentials (
      store_id TEXT PRIMARY KEY REFERENCES stores(store_id) ON DELETE CASCADE,
      provider TEXT NOT NULL CHECK (provider IN ('shein-openapi')),
      open_key_id TEXT NOT NULL,
      secret_key TEXT NOT NULL,
      environment TEXT NOT NULL CHECK (environment IN ('prod', 'test')),
      authorized_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ziniao_store_cache (
      external_store_id TEXT PRIMARY KEY,
      external_store_name TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO browser_settings (singleton_id, active_provider, updated_at)
    VALUES (1, 'cloak', '1970-01-01T00:00:00.000Z') ON CONFLICT DO NOTHING;
  `);
  await addColumnIfMissing(database, "stores", "lease_owner", "TEXT");
  await addColumnIfMissing(database, "stores", "lease_expires_at", "TEXT");
  await addColumnIfMissing(database, "stores", "proxy_url", "TEXT");
  await addColumnIfMissing(database, "browser_settings", "headless", "BOOLEAN NOT NULL DEFAULT TRUE");
  await database.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS stores_proxy_url_unique
    ON stores(proxy_url) WHERE proxy_url IS NOT NULL
  `);
}

export function normalizeStoreProxyUrl(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new StoreRequestError("invalid_store_proxy", "The store proxy must be a URL string.", 400);
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new StoreRequestError(
      "invalid_store_proxy",
      "The store proxy must be a URL such as http://127.0.0.1:7903.",
      400,
    );
  }
  if (!["http:", "https:", "socks5:", "socks5h:"].includes(parsed.protocol) || !parsed.hostname) {
    throw new StoreRequestError(
      "invalid_store_proxy",
      "The store proxy must use http, https, socks5 or socks5h.",
      400,
    );
  }
  return trimmed;
}

export async function createStore(
  database: SchemaDatabase,
  body: unknown,
  idempotencyKey: string,
  now: Date,
) {
  const input = body as {
    storeId?: unknown;
    name?: unknown;
    platform?: unknown;
    platformStoreId?: unknown;
    proxyUrl?: unknown;
  };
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
  const proxyUrl = normalizeStoreProxyUrl(input.proxyUrl);
  const requestHash = JSON.stringify({
    name: input.name.trim(),
    platform: input.platform,
    platformStoreId,
    ...(proxyUrl ? { proxyUrl } : {}),
  });
  const existing = await database.queryOne<{ requestHash: string; storeId: string }>(
    `SELECT request_hash AS "requestHash", store_id AS "storeId" FROM store_idempotency WHERE idempotency_key = $1`,
    [idempotencyKey],
  );
  if (existing) {
    if (existing.requestHash !== requestHash) {
      throw new StoreRequestError("idempotency_key_reused", "The idempotency key was reused.", 409);
    }
    return { storeId: existing.storeId, idempotent: true };
  }
  const storeId = typeof input.storeId === "string" && input.storeId.trim() ? input.storeId.trim() : randomUUID();
  const name = input.name.trim();
  const platform = input.platform;
  await database.transaction(async (tx) => {
    if (await tx.queryOne(
      "SELECT 1 FROM stores WHERE store_id = $1 OR (platform = $2 AND platform_store_id = $3)",
      [storeId, platform, platformStoreId],
    )) {
      throw new StoreRequestError("platform_store_id_exists", "This platform store ID has already been added.", 409);
    }
    await ensureStoreProxyAvailable(tx, proxyUrl);
    await tx.execute(
      `
        INSERT INTO stores (store_id, name, platform, platform_store_id, proxy_url, created_at)
        VALUES ($1, $2, $3, $4, $5, $6)
      `,
      [storeId, name, platform, platformStoreId, proxyUrl, now.toISOString()],
    );
    await tx.execute(
      `INSERT INTO store_idempotency (idempotency_key, request_hash, store_id) VALUES ($1, $2, $3)`,
      [idempotencyKey, requestHash, storeId],
    );
  });
  return { storeId, idempotent: false };
}

export interface StoreListItem {
  storeId: string;
  name: string;
  platform: StorePlatform;
  platformStoreId: string;
  connectionStatus: string;
  proxyUrl: string | null;
  createdAt: string;
  browserBindings: Record<string, Omit<StoreBrowserBinding, "provider">>;
  openApi: StoreOpenApiSummary | null;
}

export async function listStores(database: SchemaDatabase): Promise<StoreListItem[]> {
  const stores = await database.query<{
    storeId: string;
    name: string;
    platform: StorePlatform;
    platformStoreId: string;
    connectionStatus: string;
    proxyUrl: string | null;
    createdAt: string;
  }>(`
    SELECT store_id AS "storeId", name, platform, platform_store_id AS "platformStoreId",
      connection_status AS "connectionStatus", proxy_url AS "proxyUrl", created_at AS "createdAt"
    FROM stores ORDER BY created_at DESC, store_id DESC
  `);
  const bindings = await database.query<StoreBrowserBinding & Record<string, unknown> & { storeId: string }>(`
    SELECT store_id AS "storeId", provider, external_store_id AS "externalStoreId",
      external_store_name AS "externalStoreName", verified_at AS "verifiedAt"
    FROM store_browser_bindings
  `);
  const openApiRows = await database.query<{
    storeId: string;
    openKeyId: string;
    environment: "prod" | "test";
    authorizedAt: string;
    updatedAt: string;
  }>(`
    SELECT store_id AS "storeId", open_key_id AS "openKeyId", environment,
      authorized_at AS "authorizedAt", updated_at AS "updatedAt"
    FROM store_openapi_credentials
  `);
  const byStore = new Map<string, Record<string, Omit<StoreBrowserBinding, "provider">>>();
  for (const { storeId, provider, ...binding } of bindings) {
    const entry = byStore.get(storeId) ?? {};
    entry[provider] = binding;
    byStore.set(storeId, entry);
  }
  const openApiByStore = new Map<string, StoreOpenApiSummary>();
  for (const row of openApiRows) {
    openApiByStore.set(row.storeId, {
      authorized: true,
      openKeyId: row.openKeyId,
      environment: row.environment,
      authorizedAt: row.authorizedAt,
      updatedAt: row.updatedAt,
    });
  }
  return stores.map((store) => ({
    ...store,
    browserBindings: byStore.get(store.storeId) ?? {},
    openApi: openApiByStore.get(store.storeId) ?? null,
  }));
}

export async function getBrowserSettings(
  database: SchemaDatabase,
  availableProviders: BrowserProvider[],
) {
  const row = (await database.queryOne<{
    activeProvider: BrowserProvider;
    headless: boolean | null;
    updatedAt: string;
  }>(`
    SELECT active_provider AS "activeProvider", headless, updated_at AS "updatedAt"
    FROM browser_settings WHERE singleton_id = 1
  `))!;
  return {
    ...row,
    headless: row.headless !== false,
    availableProviders,
  };
}

export async function getBrowserHeadless(database: SchemaDatabase): Promise<boolean> {
  const row = await database.queryOne<{ headless: boolean | null }>(`
    SELECT headless FROM browser_settings WHERE singleton_id = 1
  `);
  return row?.headless !== false;
}

export async function setBrowserHeadless(
  database: SchemaDatabase,
  headless: unknown,
  now: Date,
): Promise<boolean> {
  if (typeof headless !== "boolean") {
    throw new StoreRequestError("invalid_browser_headless", "Headless must be a boolean.", 400);
  }
  await database.execute(
    `UPDATE browser_settings SET headless = $1, updated_at = $2 WHERE singleton_id = 1`,
    [headless, now.toISOString()],
  );
  return headless;
}

export async function setActiveBrowserProvider(
  database: SchemaDatabase,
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
    const missing = (await database.queryOne<{ count: number | string }>(`
      SELECT COUNT(*) AS count FROM stores store
      WHERE NOT EXISTS (
        SELECT 1 FROM store_browser_bindings binding
        WHERE binding.store_id = store.store_id AND binding.provider = 'ziniao'
      )
    `))!;
    if (Number(missing.count) > 0) {
      throw new StoreRequestError(
        "browser_binding_required",
        "Bind every managed SHEIN store to a Ziniao store before switching.",
        409,
      );
    }
  }
  await database.execute(
    `UPDATE browser_settings SET active_provider = $1, updated_at = $2 WHERE singleton_id = 1`,
    [provider, now.toISOString()],
  );
  return await getBrowserSettings(database, availableProviders);
}

export async function getActiveBrowserProvider(database: SchemaDatabase): Promise<BrowserProvider> {
  const row = (await database.queryOne<{ activeProvider: BrowserProvider }>(`
    SELECT active_provider AS "activeProvider" FROM browser_settings WHERE singleton_id = 1
  `))!;
  return row.activeProvider;
}

export async function getStoreBrowserBinding(
  database: SchemaDatabase,
  storeId: string,
  provider: BrowserProvider,
): Promise<StoreBrowserBinding | undefined> {
  return await database.queryOne<StoreBrowserBinding & Record<string, unknown>>(
    `
      SELECT provider, external_store_id AS "externalStoreId",
        external_store_name AS "externalStoreName", verified_at AS "verifiedAt"
      FROM store_browser_bindings WHERE store_id = $1 AND provider = $2
    `,
    [storeId, provider],
  );
}

export async function setStoreBrowserBinding(
  database: SchemaDatabase,
  storeId: string,
  provider: "ziniao",
  externalStoreId: string,
  externalStoreName: string,
  now: Date,
) {
  await getStore(database, storeId);
  const conflict = await database.queryOne<{ storeId: string }>(
    `
      SELECT store_id AS "storeId" FROM store_browser_bindings
      WHERE provider = $1 AND external_store_id = $2 AND store_id <> $3
    `,
    [provider, externalStoreId, storeId],
  );
  if (conflict) {
    throw new StoreRequestError(
      "browser_store_already_bound",
      "This Ziniao store is already bound to another target store.",
      409,
    );
  }
  await database.execute(
    `
      INSERT INTO store_browser_bindings (
        store_id, provider, external_store_id, external_store_name, verified_at
      ) VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT(store_id, provider) DO UPDATE SET
        external_store_id = excluded.external_store_id,
        external_store_name = excluded.external_store_name,
        verified_at = excluded.verified_at
    `,
    [storeId, provider, externalStoreId, externalStoreName, now.toISOString()],
  );
  return (await getStoreBrowserBinding(database, storeId, provider))!;
}

export async function getStore(database: SchemaDatabase, storeId: string) {
  const store = await database.queryOne<{
    storeId: string;
    name: string;
    platform: StorePlatform;
    platformStoreId: string;
    connectionStatus: string;
    proxyUrl: string | null;
    createdAt: string;
  }>(
    `
      SELECT store_id AS "storeId", name, platform, platform_store_id AS "platformStoreId",
        connection_status AS "connectionStatus", proxy_url AS "proxyUrl", created_at AS "createdAt"
      FROM stores WHERE store_id = $1
    `,
    [storeId],
  );
  if (!store) throw new StoreRequestError("not_found", "The store does not exist.", 404);
  return store;
}

export async function setStoreProxyUrl(database: SchemaDatabase, storeId: string, body: unknown) {
  await getStore(database, storeId);
  const proxyUrl = normalizeStoreProxyUrl((body as { proxyUrl?: unknown } | null)?.proxyUrl);
  await ensureStoreProxyAvailable(database, proxyUrl, storeId);
  await database.execute("UPDATE stores SET proxy_url = $1 WHERE store_id = $2", [proxyUrl, storeId]);
  return { storeId, proxyUrl };
}

async function ensureStoreProxyAvailable(
  database: SchemaQueryable,
  proxyUrl: string | null,
  storeId?: string,
): Promise<void> {
  if (!proxyUrl) return;
  const assigned = await database.queryOne<{ storeId: string }>(
    storeId === undefined
      ? `SELECT store_id AS "storeId" FROM stores WHERE proxy_url = $1`
      : `SELECT store_id AS "storeId" FROM stores WHERE proxy_url = $1 AND store_id <> $2`,
    storeId === undefined ? [proxyUrl] : [proxyUrl, storeId],
  );
  if (assigned) {
    throw new StoreRequestError(
      "store_proxy_already_bound",
      "This proxy is already assigned to another store.",
      409,
    );
  }
}

export async function setStoreConnectionStatus(
  database: SchemaDatabase,
  storeId: string,
  status: string,
) {
  const result = await database.execute(
    "UPDATE stores SET connection_status = $1 WHERE store_id = $2",
    [status, storeId],
  );
  if (result.rowCount !== 1) throw new StoreRequestError("not_found", "The store does not exist.", 404);
  return { storeId, status };
}

export async function invalidateConnectedStores(database: SchemaDatabase): Promise<void> {
  await database.execute(
    "UPDATE stores SET connection_status = 'needs_login' WHERE connection_status = 'connected'",
  );
}

export interface StoreOpenApiCredentials {
  storeId: string;
  provider: "shein-openapi";
  openKeyId: string;
  secretKey: string;
  environment: "prod" | "test";
  authorizedAt: string;
  updatedAt: string;
}

export interface StoreOpenApiSummary {
  authorized: true;
  openKeyId: string;
  environment: "prod" | "test";
  authorizedAt: string;
  updatedAt: string;
}

export async function getStoreOpenApiCredentials(
  database: SchemaDatabase,
  storeId: string,
): Promise<StoreOpenApiCredentials | undefined> {
  return await database.queryOne<StoreOpenApiCredentials & Record<string, unknown>>(
    `
      SELECT store_id AS "storeId", provider, open_key_id AS "openKeyId",
        secret_key AS "secretKey", environment, authorized_at AS "authorizedAt",
        updated_at AS "updatedAt"
      FROM store_openapi_credentials WHERE store_id = $1
    `,
    [storeId],
  );
}

export async function saveStoreOpenApiCredentials(
  database: SchemaDatabase,
  storeId: string,
  input: { openKeyId: string; secretKey: string; environment: "prod" | "test" },
  now: Date,
): Promise<StoreOpenApiSummary & { storeId: string }> {
  await getStore(database, storeId);
  const openKeyId = input.openKeyId.trim();
  const secretKey = input.secretKey.trim();
  if (!openKeyId || !secretKey) {
    throw new StoreRequestError("invalid_request", "openKeyId and secretKey are required.", 400);
  }
  const timestamp = now.toISOString();
  await database.execute(
    `
      INSERT INTO store_openapi_credentials (
        store_id, provider, open_key_id, secret_key, environment, authorized_at, updated_at
      ) VALUES ($1, 'shein-openapi', $2, $3, $4, $5, $6)
      ON CONFLICT(store_id) DO UPDATE SET
        open_key_id = excluded.open_key_id,
        secret_key = excluded.secret_key,
        environment = excluded.environment,
        updated_at = excluded.updated_at
    `,
    [storeId, openKeyId, secretKey, input.environment, timestamp, timestamp],
  );
  const saved = (await getStoreOpenApiCredentials(database, storeId))!;
  return {
    storeId: saved.storeId,
    authorized: true,
    openKeyId: saved.openKeyId,
    environment: saved.environment,
    authorizedAt: saved.authorizedAt,
    updatedAt: saved.updatedAt,
  };
}

export async function deleteStoreOpenApiCredentials(
  database: SchemaDatabase,
  storeId: string,
): Promise<{ storeId: string; deleted: boolean }> {
  await getStore(database, storeId);
  const result = await database.execute(
    "DELETE FROM store_openapi_credentials WHERE store_id = $1",
    [storeId],
  );
  return { storeId, deleted: result.rowCount > 0 };
}

export async function deleteStore(
  database: SchemaDatabase,
  storeId: string,
): Promise<void> {
  await getStore(database, storeId);
  await database.transaction(async (tx) => {
    await tx.execute("DELETE FROM store_idempotency WHERE store_id = $1", [storeId]);
    await tx.execute("DELETE FROM store_browser_bindings WHERE store_id = $1", [storeId]);
    await tx.execute("DELETE FROM store_openapi_credentials WHERE store_id = $1", [storeId]);
    await tx.execute("DELETE FROM stores WHERE store_id = $1", [storeId]);
  });
}

export interface CachedZiniaoStore {
  externalStoreId: string;
  name: string;
  updatedAt: string;
}

export async function syncZiniaoStoreCache(
  database: SchemaDatabase,
  items: ReadonlyArray<{ externalStoreId: string; name: string }>,
  now: Date,
): Promise<void> {
  const timestamp = now.toISOString();
  await database.transaction(async (tx) => {
    await tx.execute("DELETE FROM ziniao_store_cache");
    for (const item of items) {
      await tx.execute(
        `
          INSERT INTO ziniao_store_cache (external_store_id, external_store_name, updated_at)
          VALUES ($1, $2, $3)
          ON CONFLICT (external_store_id) DO UPDATE SET
            external_store_name = excluded.external_store_name,
            updated_at = excluded.updated_at
        `,
        [item.externalStoreId, item.name, timestamp],
      );
    }
  });
}

export async function listCachedZiniaoStores(
  database: SchemaQueryable,
): Promise<CachedZiniaoStore[]> {
  return await database.query<CachedZiniaoStore & Record<string, unknown>>(
    `
      SELECT
        external_store_id AS "externalStoreId",
        external_store_name AS name,
        updated_at AS "updatedAt"
      FROM ziniao_store_cache
      ORDER BY external_store_name ASC
    `,
  );
}

export async function findCachedZiniaoStore(
  database: SchemaQueryable,
  externalStoreId: string,
): Promise<CachedZiniaoStore | undefined> {
  return await database.queryOne<CachedZiniaoStore & Record<string, unknown>>(
    `
      SELECT
        external_store_id AS "externalStoreId",
        external_store_name AS name,
        updated_at AS "updatedAt"
      FROM ziniao_store_cache
      WHERE external_store_id = $1
    `,
    [externalStoreId],
  );
}
