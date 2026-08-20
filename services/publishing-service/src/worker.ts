import { resolve } from "node:path";
import { runWorkerProcess } from "@commerce/service-runtime";
import { publishingServiceDefinition } from "./definition.js";
import { createPublishingWorker } from "./worker-runtime.js";

const worker = createPublishingWorker({
  dataDir: resolve(
    process.env.PUBLISHING_DATA_DIR ?? "../../data/publishing-service",
  ),
});

await runWorkerProcess(publishingServiceDefinition.serviceName, worker);
