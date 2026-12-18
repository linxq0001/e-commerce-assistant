import type { LocalServiceDefinition } from "@commerce/service-runtime";

export const logisticsServiceDefinition = {
  serviceName: "logistics-service",
  apiTitle: "Procurement Logistics Service API",
} as const satisfies LocalServiceDefinition;
