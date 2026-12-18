import { resolve } from "node:path";
import { parseServicePort, runHttpServiceProcess } from "@commerce/service-runtime";
import { logisticsServiceDefinition } from "./definition.js";
import { createLogisticsService } from "./service.js";

const token = process.env.LOGISTICS_SERVICE_TOKEN;
if (!token) throw new Error("LOGISTICS_SERVICE_TOKEN is required.");

const service = await createLogisticsService({
  dataDir: resolve(process.env.LOGISTICS_DATA_DIR ?? "../../data/logistics-service"),
  token,
});

await runHttpServiceProcess(logisticsServiceDefinition.serviceName, service, {
  host: "127.0.0.1",
  port: parseServicePort(process.env.LOGISTICS_SERVICE_PORT, 4_107),
});
