import { existsSync, mkdirSync, renameSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openServiceDatabase } from "@commerce/service-runtime";
import { storeServiceDefinition } from "./definition.js";
import { migrateStores, storeProfileDirectory } from "./stores.js";

if (process.env.STORE_PROFILE_MIGRATION_CONFIRMED !== "1") {
  throw new Error("Set STORE_PROFILE_MIGRATION_CONFIRMED=1 to move legacy store profiles.");
}

const legacyDataDir = resolve(process.env.PUBLISHING_DATA_DIR ?? "data/publishing-service");
const storeDataDir = resolve(process.env.STORE_DATA_DIR ?? "data/store-service");
const legacyDatabasePath = resolve(legacyDataDir, "publishing-service.sqlite");
if (!existsSync(legacyDatabasePath)) throw new Error(`Publishing database not found: ${legacyDatabasePath}`);

const legacy = new DatabaseSync(legacyDatabasePath, { readOnly: true });
const destination = openServiceDatabase(
  storeServiceDefinition,
  { dataDir: storeDataDir },
  migrateStores,
);

const stores = legacy.prepare(`
  SELECT store_id AS storeId, name, platform, platform_store_id AS platformStoreId,
    connection_status AS connectionStatus, created_at AS createdAt
  FROM target_stores WHERE platform = 'shein-us-marketplace'
`).all() as Array<{
  storeId: string; name: string; platform: "shein-us-marketplace"; platformStoreId: string;
  connectionStatus: string; createdAt: string;
}>;

if (destination.prepare("SELECT 1 FROM stores LIMIT 1").get()) {
  throw new Error("Store service database is not empty; refusing to merge profiles.");
}

const moves = stores.map((store) => ({
  store,
  source: resolve(legacyDataDir, "profiles", `shein-${store.platformStoreId}`),
  destination: storeProfileDirectory(storeDataDir, store.platform, store.platformStoreId),
}));
for (const move of moves) {
  if (!existsSync(move.source)) throw new Error(`Legacy profile not found: ${move.source}`);
  if (existsSync(move.destination)) throw new Error(`Store profile destination already exists: ${move.destination}`);
}

const moved: Array<{ source: string; destination: string }> = [];
try {
  for (const move of moves) {
    mkdirSync(resolve(move.destination, ".."), { recursive: true });
    renameSync(move.source, move.destination);
    moved.push(move);
  }
  destination.exec("BEGIN;");
  try {
    for (const { store } of moves) {
      destination.prepare(`
        INSERT INTO stores (store_id, name, platform, platform_store_id, connection_status, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(store.storeId, store.name, store.platform, store.platformStoreId, store.connectionStatus, store.createdAt);
    }
    destination.exec("COMMIT;");
  } catch (error) {
    destination.exec("ROLLBACK;");
    throw error;
  }
} catch (error) {
  for (const move of moved.reverse()) {
    if (existsSync(move.destination) && !existsSync(move.source)) renameSync(move.destination, move.source);
  }
  throw error;
} finally {
  legacy.close();
  destination.close();
}

console.info(JSON.stringify({ event: "store_profiles_migrated", stores: stores.map(({ storeId, platformStoreId }) => ({ storeId, platformStoreId })) }));
