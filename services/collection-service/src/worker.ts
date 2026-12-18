import { resolve } from "node:path";
import { runWorkerProcess } from "@commerce/service-runtime";
import { collectionServiceDefinition } from "./definition.js";
import { createCollectionWorker } from "./worker-runtime.js";

const worker = await createCollectionWorker({
  dataDir: resolve(
    process.env.COLLECTION_DATA_DIR ?? "../../data/collection-service",
  ),
  pollIntervalMs: 500,
});

await runWorkerProcess(collectionServiceDefinition.serviceName, worker);
