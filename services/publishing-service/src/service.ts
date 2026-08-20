import {
  createLocalService,
  type LocalService,
  type LocalServiceOptions,
} from "@commerce/service-runtime";
import { publishingServiceDefinition } from "./definition.js";
import { createPublishingServiceExtension } from "./publishing-routes.js";

export function createPublishingService(
  options: LocalServiceOptions,
): LocalService {
  return createLocalService(
    publishingServiceDefinition,
    options,
    createPublishingServiceExtension(options.dataDir),
  );
}
