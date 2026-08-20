import {
  createLocalWorker,
  type LocalWorker,
  type LocalWorkerOptions,
} from "@commerce/service-runtime";
import { collectionServiceDefinition } from "./definition.js";

export function createCollectionWorker(
  options: LocalWorkerOptions,
): LocalWorker {
  return createLocalWorker(collectionServiceDefinition, options);
}
