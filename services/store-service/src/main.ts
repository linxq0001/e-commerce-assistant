import { resolve } from "node:path";
import { parseServicePort, runHttpServiceProcess } from "@commerce/service-runtime";
import { createStoreService } from "./service.js";
import { storeServiceDefinition } from "./definition.js";
import { parseStoreServiceMode } from "./store-routes.js";
import { createSheinOpenApiClient, createSheinOpenApiConfigFromEnv } from "./shein-openapi.js";

const token = process.env.STORE_SERVICE_TOKEN;
if (!token) throw new Error("STORE_SERVICE_TOKEN is required.");

const mode = parseStoreServiceMode(process.env.STORE_SERVICE_MODE);
const internalApiToken = process.env.INTERNAL_API_TOKEN?.trim() || undefined;
const cloudStoreServiceUrl = process.env.CLOUD_STORE_SERVICE_URL?.trim()
  || process.env.SHEIN_OPENAPI_SERVICE_URL?.trim()
  || undefined;

const sheinOpenApiConfig = mode !== "local" ? createSheinOpenApiConfigFromEnv() : undefined;
const sheinOpenApi = sheinOpenApiConfig ? createSheinOpenApiClient(sheinOpenApiConfig) : undefined;

let adapters: Record<string, unknown> = {};
let providerAdapters: Record<string, Record<string, unknown>> | undefined;

if (mode !== "cloud") {
  const [{ createCloakStoreBrowserSessions, createSheinStoreAdapter }, { createZiniaoStoreAdapter }, { createUploadCoordinator }] = await Promise.all([
    import("./store-browser.js"),
    import("./ziniao-browser.js"),
    import("./upload-coordinator.js"),
  ]);
  adapters = { "shein-us-marketplace": createSheinStoreAdapter(createCloakStoreBrowserSessions()) };
  providerAdapters = {
    // 上传互斥锁按进程共享，覆盖该进程服务的所有店铺。
    ziniao: {
      "shein-us-marketplace": createZiniaoStoreAdapter(undefined, {
        uploads: createUploadCoordinator(),
      }),
    },
  };
}

console.info(JSON.stringify({
  event: "store_service_mode",
  mode,
  openApiEnabled: Boolean(sheinOpenApi),
  browserAdaptersEnabled: mode !== "cloud",
  cloudForwardConfigured: mode === "local" && Boolean(cloudStoreServiceUrl),
  internalTokenRequired: Boolean(internalApiToken),
}));

const service = await createStoreService({
  mode,
  dataDir: resolve(process.env.STORE_DATA_DIR ?? "../../data/store-service"),
  token,
  adapters: adapters as NonNullable<Parameters<typeof createStoreService>[0]["adapters"]>,
  ...(providerAdapters ? { providerAdapters: providerAdapters as NonNullable<Parameters<typeof createStoreService>[0]["providerAdapters"]> } : {}),
  ...(sheinOpenApi ? { sheinOpenApi } : {}),
  ...(internalApiToken ? { internalApiToken } : {}),
  ...(cloudStoreServiceUrl ? { cloudStoreServiceUrl } : {}),
});

await runHttpServiceProcess(storeServiceDefinition.serviceName, service, {
  host: "127.0.0.1",
  port: parseServicePort(process.env.STORE_SERVICE_PORT, 4_104),
});
