import type { LocalServiceDefinition } from "@commerce/service-runtime";

export const storeServiceDefinition = {
  serviceName: "store-service",
  apiTitle: "Store Service API",
} as const satisfies LocalServiceDefinition;
