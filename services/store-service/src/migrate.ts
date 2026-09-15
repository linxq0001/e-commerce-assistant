import { resolve } from "node:path";
import { migrateLocalService } from "@commerce/service-runtime";
import { storeServiceDefinition } from "./definition.js";
import { migrateStores } from "./stores.js";

const dataDir = resolve(process.env.STORE_DATA_DIR ?? "../../data/store-service");
migrateLocalService(storeServiceDefinition, { dataDir }, { migrateDatabase: migrateStores });
