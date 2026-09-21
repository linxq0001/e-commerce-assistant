import { resolve } from "node:path";
import { migrateLocalService } from "@commerce/service-runtime";
import { settlementServiceDefinition } from "./definition.js";
import { createSettlementServiceExtension } from "./settlement-routes.js";

const dataDir = resolve(process.env.SETTLEMENT_DATA_DIR ?? "../../data/settlement-service");
migrateLocalService(settlementServiceDefinition, { dataDir }, createSettlementServiceExtension({
  now: () => new Date(),
  selectionPricing: { listSelectionPricing: async () => [] },
}));
console.info(JSON.stringify({ event: "migration_complete", service: settlementServiceDefinition.serviceName }));
