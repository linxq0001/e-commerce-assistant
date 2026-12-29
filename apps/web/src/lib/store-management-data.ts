import "server-only";
import { loadPublishingStoreState } from "@/lib/publishing-service-client";
import {
  loadBrowserSettings,
  loadManagedStores,
  loadZiniaoStores,
  type BrowserSettings,
  type ManagedStore,
  type ZiniaoStoreOption,
} from "@/lib/store-service-client";

export interface StoreManagementSnapshot {
  available: boolean;
  publishingAvailable: boolean;
  stores: ManagedStore[];
  browserSettings?: BrowserSettings;
  ziniao: { available: boolean; stores: ZiniaoStoreOption[]; diagnostic?: string };
}

export async function loadStoreManagementData(): Promise<Omit<StoreManagementSnapshot, "ziniao">> {
  const [data, browserSettings, publishingState] = await Promise.all([
    loadManagedStores(),
    loadBrowserSettings(),
    loadPublishingStoreState(),
  ]);
  const publishingByStore = new Map(publishingState.stores.map((store) => [store.storeId, store]));
  const stores = data.stores.map((store) => {
    const pub = publishingByStore.get(store.storeId);
    return {
      ...store,
      ...(pub?.submissionMode ? { submissionMode: pub.submissionMode } : {}),
      ...(pub?.firstListingEnabled ? { firstListingEnabled: true } : {}),
      ...(pub?.firstListingImmediate !== undefined ? { firstListingImmediate: pub.firstListingImmediate } : {}),
      ...(pub?.defaults ? { defaults: pub.defaults } : {}),
    };
  });
  return {
    available: data.available,
    publishingAvailable: publishingState.available,
    stores,
    ...(browserSettings ? { browserSettings } : {}),
  };
}

export async function loadStoreManagementSnapshot(): Promise<StoreManagementSnapshot> {
  const [data, ziniao] = await Promise.all([loadStoreManagementData(), loadZiniaoStores()]);
  return { ...data, ziniao };
}
