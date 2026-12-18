import { createAsyncLocalService, type LocalService, type LocalServiceOptions } from "@commerce/service-runtime";
import {
  createSelectionPricingClient,
  type SelectionPricingConnection,
  type SelectionPricingSource,
} from "./selection-pricing.js";
import { settlementServiceDefinition } from "./definition.js";
import { createSettlementServiceExtension } from "./settlement-routes.js";
import { createStoreCommerceClient, type StoreCommerceConnection, type StoreCommerceSource } from "./store-commerce-client.js";

export interface SettlementServiceOptions extends LocalServiceOptions {
  selectionService: SelectionPricingConnection | SelectionPricingSource;
  now?: () => Date;
  storeService?: StoreCommerceConnection | StoreCommerceSource;
  schedulerPollIntervalMs?: number;
}

export interface SettlementService extends LocalService {
  tickOrderSync(): Promise<boolean>;
}

export async function createSettlementService(options: SettlementServiceOptions): Promise<SettlementService> {
  const selectionPricing = "listSelectionPricing" in options.selectionService
    ? options.selectionService
    : createSelectionPricingClient(options.selectionService);
  const storeCommerce = options.storeService
    ? ("listStores" in options.storeService ? options.storeService : createStoreCommerceClient(options.storeService))
    : undefined;
  const extension = createSettlementServiceExtension({
    selectionPricing,
    now: options.now ?? (() => new Date()),
    ...(storeCommerce ? { storeCommerce } : {}),
  });
  const service = await createAsyncLocalService(settlementServiceDefinition, options, extension);
  const intervalMs = options.schedulerPollIntervalMs
    ?? Number(process.env.SETTLEMENT_SYNC_POLL_INTERVAL_MS ?? 30_000);
  const poller = storeCommerce && intervalMs > 0
    ? setInterval(() => void extension.tickOrderSync().catch(() => undefined), Math.min(intervalMs, 30_000))
    : undefined;
  poller?.unref?.();
  if (storeCommerce) queueMicrotask(() => void extension.tickOrderSync().catch(() => undefined));
  return {
    server: service.server,
    tickOrderSync: extension.tickOrderSync,
    close: async () => {
      if (poller) clearInterval(poller);
      await service.close();
    },
  };
}
