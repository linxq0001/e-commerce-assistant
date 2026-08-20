import {
  createLocalService,
  type LocalService,
  type LocalServiceOptions,
} from "@commerce/service-runtime";
import {
  createCloakBrowserSessionBoundary,
  type BrowserSessionBoundary,
  type CollectionSourceAdapter,
  type SourcePlatform,
} from "./browser-session.js";
import { createCollectionServiceExtension } from "./collection-routes.js";
import { collectionServiceDefinition } from "./definition.js";
import { createSourceAdapters } from "./source-adapters.js";

export interface CollectionServiceOptions extends LocalServiceOptions {
  browserSessions?: BrowserSessionBoundary;
  adapters?: Record<SourcePlatform, CollectionSourceAdapter>;
  now?: () => Date;
}

export function createCollectionService(
  options: CollectionServiceOptions,
): LocalService {
  const browserSessions =
    options.browserSessions ?? createCloakBrowserSessionBoundary();
  const adapters = options.adapters ?? createSourceAdapters();
  return createLocalService(
    collectionServiceDefinition,
    options,
    createCollectionServiceExtension({
      dataDir: options.dataDir,
      browserSessions,
      adapters,
      now: options.now ?? (() => new Date()),
    }),
  );
}
