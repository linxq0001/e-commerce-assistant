import { resolve } from "node:path";
import { migrateAsyncLocalService } from "@commerce/service-runtime";
import { maintenanceServiceDefinition } from "./definition.js";
import { migrateMaintenance } from "./maintenance-store.js";

await migrateAsyncLocalService(
  maintenanceServiceDefinition,
  { dataDir: resolve(process.env.MAINTENANCE_DATA_DIR ?? "../../data/maintenance-service") },
  migrateMaintenance,
);
