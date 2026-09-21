import { createLocalService, type LocalService, type LocalServiceOptions } from "@commerce/service-runtime";
import {
  createSelectionPricingClient,
  type SelectionPricingConnection,
  type SelectionPricingSource,
} from "./selection-pricing.js";
import { settlementServiceDefinition } from "./definition.js";
import { createSettlementServiceExtension } from "./settlement-routes.js";

export interface SettlementServiceOptions extends LocalServiceOptions {
  selectionService: SelectionPricingConnection | SelectionPricingSource;
  now?: () => Date;
}

export function createSettlementService(options: SettlementServiceOptions): LocalService {
  const selectionPricing = "listSelectionPricing" in options.selectionService
    ? options.selectionService
    : createSelectionPricingClient(options.selectionService);
  return createLocalService(settlementServiceDefinition, options, createSettlementServiceExtension({
    selectionPricing,
    now: options.now ?? (() => new Date()),
  }));
}
