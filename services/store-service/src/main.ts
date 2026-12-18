import { resolve } from "node:path";
import { parseServicePort, runHttpServiceProcess } from "@commerce/service-runtime";
import { createStoreService } from "./service.js";
import { createCloakStoreBrowserSessions, createSheinStoreAdapter } from "./store-browser.js";
import { storeServiceDefinition } from "./definition.js";
import { createZiniaoStoreAdapter } from "./ziniao-browser.js";
import { createUploadCoordinator } from "./upload-coordinator.js";
import { createSheinOpenApiClient, createSheinOpenApiConfigFromEnv } from "./shein-openapi.js";

const token = process.env.STORE_SERVICE_TOKEN;
if (!token) throw new Error("STORE_SERVICE_TOKEN is required.");

const sheinOpenApiConfig = createSheinOpenApiConfigFromEnv();
const sheinOpenApi = sheinOpenApiConfig ? createSheinOpenApiClient(sheinOpenApiConfig) : undefined;

const service = await createStoreService({
  dataDir: resolve(process.env.STORE_DATA_DIR ?? "../../data/store-service"),
  token,
  adapters: { "shein-us-marketplace": createSheinStoreAdapter(createCloakStoreBrowserSessions()) },
  providerAdapters: {
    // 上传互斥锁按进程共享，覆盖该进程服务的所有店铺。
    ziniao: { "shein-us-marketplace": createZiniaoStoreAdapter(undefined, {
      uploads: createUploadCoordinator(),
    }) },
  },
  ...(sheinOpenApi ? { sheinOpenApi } : {}),
});

await runHttpServiceProcess(storeServiceDefinition.serviceName, service, {
  host: "127.0.0.1",
  port: parseServicePort(process.env.STORE_SERVICE_PORT, 4_104),
});
