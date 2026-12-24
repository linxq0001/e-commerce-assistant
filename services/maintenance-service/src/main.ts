import { resolve } from "node:path";
import { parseServicePort, runHttpServiceProcess } from "@commerce/service-runtime";
import { maintenanceServiceDefinition } from "./definition.js";
import { createMaintenanceService } from "./service.js";

const token = process.env.MAINTENANCE_SERVICE_TOKEN;
const storeToken = process.env.STORE_SERVICE_TOKEN;
if (!token) throw new Error("MAINTENANCE_SERVICE_TOKEN is required.");
if (!storeToken) throw new Error("STORE_SERVICE_TOKEN is required.");

const service = await createMaintenanceService({
  dataDir: resolve(process.env.MAINTENANCE_DATA_DIR ?? "../../data/maintenance-service"),
  token,
  storeGateway: {
    baseUrl: process.env.STORE_SERVICE_URL ?? "http://127.0.0.1:4104",
    token: storeToken,
    ...(process.env.SHEIN_OPENAPI_SERVICE_URL?.trim()
      ? { openApiBaseUrl: process.env.SHEIN_OPENAPI_SERVICE_URL.trim() }
      : {}),
    ...(process.env.INTERNAL_API_TOKEN?.trim()
      ? { internalToken: process.env.INTERNAL_API_TOKEN.trim() }
      : {}),
  },
});

await runHttpServiceProcess(maintenanceServiceDefinition.serviceName, service, {
  host: "127.0.0.1",
  port: parseServicePort(process.env.MAINTENANCE_SERVICE_PORT, 4_106),
});
