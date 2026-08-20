import type { LocalServiceDefinition } from "@commerce/service-runtime";

export const publishingServiceDefinition = {
  serviceName: "publishing-service",
  apiTitle: "Publishing Service API",
} as const satisfies LocalServiceDefinition;
