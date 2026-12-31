import type { JobHandlerDefinition } from "./types.js";
import {
  createCollectionHandlers,
  type CollectionCapabilityHooks,
} from "./capabilities/collection.js";
import {
  createLogisticsHandlers,
  type LogisticsCapabilityHooks,
} from "./capabilities/logistics.js";
import { createMarketingHandlers } from "./capabilities/marketing.js";
import {
  createPublishingHandlers,
  type PublishingStepExecutor,
} from "./capabilities/publishing.js";
import { createRadarHandlers, type RadarCommandExecutor } from "./capabilities/radar.js";
import { createStoreHandlers } from "./capabilities/store-ziniao.js";

export const ALL_SUPPORTED_JOB_TYPES = [
  "collection.connect",
  "collection.batch.run",
  "collection.discovery.shein_search",
  "collection.discovery.1688_image_search",
  "collection.discovery.1688_enrich_details",
  "store.connect",
  "store.connection.recovery",
  "store.open_publishing_page",
  "store.confirm_authorization",
  "store.market_analysis",
  "store.product_analytics",
  "marketing.shein.inspect",
  "marketing.shein.execute_discount",
  "publishing.batch.publish",
  "logistics.connect_system",
  "logistics.sync_run",
  "logistics.import_inbound",
  "logistics.bind_run",
  "logistics.refresh_run",
  "selection.radar.command",
] as const;

export type SupportedJobType = (typeof ALL_SUPPORTED_JOB_TYPES)[number];

export interface DefaultRegistryOptions {
  collectionHooks?: CollectionCapabilityHooks;
  logisticsHooks?: LogisticsCapabilityHooks;
  publishingExecutor?: PublishingStepExecutor;
  radarExecutor?: RadarCommandExecutor;
  extraHandlers?: readonly JobHandlerDefinition[];
}

export class JobHandlerRegistry {
  private readonly handlers = new Map<string, JobHandlerDefinition>();

  constructor(initialHandlers: readonly JobHandlerDefinition[] = []) {
    for (const handler of initialHandlers) {
      this.register(handler);
    }
  }

  register(handler: JobHandlerDefinition): void {
    this.handlers.set(handler.type, handler);
  }

  get(jobType: string): JobHandlerDefinition | undefined {
    return this.handlers.get(jobType);
  }

  listTypes(): string[] {
    return Array.from(this.handlers.keys());
  }
}

export function createDefaultJobRegistry(
  options: DefaultRegistryOptions = {},
): JobHandlerRegistry {
  const registry = new JobHandlerRegistry([
    ...createCollectionHandlers(options.collectionHooks),
    ...createStoreHandlers(),
    ...createPublishingHandlers(options.publishingExecutor),
    ...createLogisticsHandlers(options.logisticsHooks),
    ...createMarketingHandlers(),
    ...createRadarHandlers(options.radarExecutor),
  ]);

  if (options.extraHandlers) {
    for (const handler of options.extraHandlers) {
      registry.register(handler);
    }
  }

  return registry;
}
