import { createLocalService, type LocalService, type LocalServiceOptions } from "@commerce/service-runtime";
import { storeServiceDefinition } from "./definition.js";
import { createStoreServiceExtension } from "./store-routes.js";
import type { BrowserProvider, StoreAdapters } from "./store-browser.js";

export interface StoreServiceOptions extends LocalServiceOptions {
  adapters: StoreAdapters;
  providerAdapters?: Partial<Record<BrowserProvider, StoreAdapters>>;
  now?: () => Date;
}

export function createStoreService(options: StoreServiceOptions): LocalService {
  return createLocalService(storeServiceDefinition, options, createStoreServiceExtension({
    dataDir: options.dataDir,
    adapters: options.adapters,
    providerAdapters: { cloak: options.adapters, ...options.providerAdapters },
    now: options.now ?? (() => new Date()),
  }));
}
