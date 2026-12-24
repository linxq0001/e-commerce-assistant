import type { SchemaDatabase } from "../../db/schema-db.js";
import { migrateStoreImageCache } from "./image-cache.js";
import { migrateStorePublishQuotas } from "./publish-quotas.js";
import { migrateStoreRecoveries } from "./recovery.js";
import { migrateStores } from "./stores.js";

export async function migrateStore(database: SchemaDatabase): Promise<void> {
  await migrateStores(database);
  await migrateStoreRecoveries(database);
  await migrateStorePublishQuotas(database);
  await migrateStoreImageCache(database);
}
