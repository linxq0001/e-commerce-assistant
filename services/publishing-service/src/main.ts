import { resolve } from "node:path";
import {
  parseServicePort,
  runHttpServiceProcess,
} from "@commerce/service-runtime";
import { publishingServiceDefinition } from "./definition.js";
import { createPublishingService } from "./service.js";

const token = process.env.PUBLISHING_SERVICE_TOKEN;
if (!token) {
  throw new Error("PUBLISHING_SERVICE_TOKEN is required.");
}

const service = createPublishingService({
  dataDir: resolve(
    process.env.PUBLISHING_DATA_DIR ?? "../../data/publishing-service",
  ),
  token,
});

await runHttpServiceProcess(publishingServiceDefinition.serviceName, service, {
  host: "127.0.0.1",
  port: parseServicePort(process.env.PUBLISHING_SERVICE_PORT, 4_102),
});
