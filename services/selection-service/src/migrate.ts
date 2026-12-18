import { resolve } from "node:path";
import { migrateAsyncLocalService } from "@commerce/service-runtime";
import { selectionServiceDefinition } from "./definition.js";
import { migrateProductSelections } from "./product-selection.js";

const dataDir = resolve(process.env.SELECTION_DATA_DIR ?? "../../data/selection-service");
await migrateAsyncLocalService(selectionServiceDefinition, { dataDir }, migrateProductSelections);
console.info(JSON.stringify({ event: "migration_complete", service: selectionServiceDefinition.serviceName }));
