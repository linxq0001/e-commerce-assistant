import { resolve } from "node:path";
import { migrateAsyncLocalService } from "@commerce/service-runtime";
import { logisticsServiceDefinition } from "./definition.js";
import { migrateLogistics } from "./logistics-store.js";

await migrateAsyncLocalService(
  logisticsServiceDefinition,
  { dataDir: resolve(process.env.LOGISTICS_DATA_DIR ?? "../../data/logistics-service") },
  migrateLogistics,
);
