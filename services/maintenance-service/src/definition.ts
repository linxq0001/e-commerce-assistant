import type { LocalServiceDefinition } from "@commerce/service-runtime";

export const maintenanceServiceDefinition = {
  serviceName: "maintenance-service",
  apiTitle: "Platform Product Maintenance Service API",
} as const satisfies LocalServiceDefinition;
