import {
  createLocalWorker,
  type LocalWorker,
  type LocalWorkerOptions,
} from "@commerce/service-runtime";
import { publishingServiceDefinition } from "./definition.js";

export function createPublishingWorker(
  options: LocalWorkerOptions,
): LocalWorker {
  return createLocalWorker(publishingServiceDefinition, options);
}
