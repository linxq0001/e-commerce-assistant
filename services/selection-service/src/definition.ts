import type { LocalServiceDefinition } from "@commerce/service-runtime";

export const selectionServiceDefinition = {
  serviceName: "selection-service",
  apiTitle: "Product Selection Service API",
} as const satisfies LocalServiceDefinition;
