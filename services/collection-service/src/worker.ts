import { resolve } from "node:path";
import { runWorkerProcess } from "@commerce/service-runtime";
import { createCollectionWorker } from "./worker-runtime.js";

const worker = createCollectionWorker({
  dataDir: resolve(
    process.env.COLLECTION_DATA_DIR ?? "../../data/collection-service",
  ),
});

await runWorkerProcess("collection-service", worker);
