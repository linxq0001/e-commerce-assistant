import { resolve } from "node:path";
import { migrateAsyncLocalService } from "@commerce/service-runtime";
import { storeServiceDefinition } from "./definition.js";
import { migrateStoreImageCache } from "./store-image-cache.js";
import { migrateStorePublishQuotas } from "./store-publish-quotas.js";
import { migrateStoreRecoveries } from "./store-recovery.js";
import { migrateStores } from "./stores.js";

const dataDir = resolve(process.env.STORE_DATA_DIR ?? "../../data/store-service");
await migrateAsyncLocalService(storeServiceDefinition, { dataDir }, async (database) => {
  await migrateStores(database);
  await migrateStoreRecoveries(database);
  await migrateStorePublishQuotas(database);
  await migrateStoreImageCache(database);
});
