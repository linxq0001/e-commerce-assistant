import { resolve } from "node:path";
import {
  parseServicePort,
  runHttpServiceProcess,
} from "@commerce/service-runtime";
import { collectionServiceDefinition } from "./definition.js";
import { createCollectionService } from "./service.js";

const token = process.env.COLLECTION_SERVICE_TOKEN;
if (!token) {
  throw new Error("COLLECTION_SERVICE_TOKEN is required.");
}

const service = await createCollectionService({
  dataDir: resolve(
    process.env.COLLECTION_DATA_DIR ?? "../../data/collection-service",
  ),
  token,
});

await runHttpServiceProcess(collectionServiceDefinition.serviceName, service, {
  host: "127.0.0.1",
  port: parseServicePort(process.env.COLLECTION_SERVICE_PORT, 4_101),
});
