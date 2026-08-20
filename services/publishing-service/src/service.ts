import {
  createLocalService,
  type LocalService,
  type LocalServiceOptions,
} from "@commerce/service-runtime";
import { publishingServiceDefinition } from "./definition.js";

export function createPublishingService(
  options: LocalServiceOptions,
): LocalService {
  return createLocalService(publishingServiceDefinition, options);
}
