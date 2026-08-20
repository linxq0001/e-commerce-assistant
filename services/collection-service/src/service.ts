import {
  createLocalService,
  type LocalService,
  type LocalServiceOptions,
} from "@commerce/service-runtime";
import { collectionServiceDefinition } from "./definition.js";

export function createCollectionService(
  options: LocalServiceOptions,
): LocalService {
  return createLocalService(collectionServiceDefinition, options);
}
