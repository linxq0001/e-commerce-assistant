import { resolve } from "node:path";
import { migrateAsyncLocalService } from "@commerce/service-runtime";
import { settlementServiceDefinition } from "./definition.js";
import { migrateSettlement } from "./settlement-store.js";

const dataDir = resolve(process.env.SETTLEMENT_DATA_DIR ?? "../../data/settlement-service");
await migrateAsyncLocalService(settlementServiceDefinition, { dataDir }, migrateSettlement);
console.info(JSON.stringify({ event: "migration_complete", service: settlementServiceDefinition.serviceName }));
