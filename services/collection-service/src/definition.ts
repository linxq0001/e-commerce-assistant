import type { LocalServiceDefinition } from "@commerce/service-runtime";

export const collectionServiceDefinition = {
  serviceName: "collection-service",
  apiTitle: "Collection Service API",
} as const satisfies LocalServiceDefinition;
