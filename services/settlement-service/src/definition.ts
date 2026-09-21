import type { LocalServiceDefinition } from "@commerce/service-runtime";

export const settlementServiceDefinition = {
  serviceName: "settlement-service",
  apiTitle: "Order Settlement Service API",
} as const satisfies LocalServiceDefinition;
