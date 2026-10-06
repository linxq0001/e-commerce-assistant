import { resolve } from "node:path";
import { migrateLocalService } from "@commerce/service-runtime";
import { maintenanceServiceDefinition } from "./definition.js";
import { migrateMaintenance } from "./maintenance-store.js";

migrateLocalService(
  maintenanceServiceDefinition,
  { dataDir: resolve(process.env.MAINTENANCE_DATA_DIR ?? "../../data/maintenance-service") },
  { migrateDatabase: migrateMaintenance },
);
