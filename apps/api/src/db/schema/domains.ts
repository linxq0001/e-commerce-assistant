import { pgSchema } from "drizzle-orm/pg-core";

export const DOMAIN_SCHEMAS = [
  "collection",
  "selection",
  "publishing",
  "store",
  "settlement",
  "maintenance",
  "logistics",
  "marketing",
] as const;

export type DomainSchemaName = (typeof DOMAIN_SCHEMAS)[number];

export const collectionSchema = pgSchema("collection");
export const selectionSchema = pgSchema("selection");
export const publishingSchema = pgSchema("publishing");
export const storeSchema = pgSchema("store");
export const settlementSchema = pgSchema("settlement");
export const maintenanceSchema = pgSchema("maintenance");
export const logisticsSchema = pgSchema("logistics");
export const marketingSchema = pgSchema("marketing");
