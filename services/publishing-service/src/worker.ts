import { resolve } from "node:path";
import { runWorkerProcess } from "@commerce/service-runtime";
import { publishingServiceDefinition } from "./definition.js";
import { createPublishingWorker } from "./worker-runtime.js";

const storeService = process.env.STORE_SERVICE_URL && process.env.STORE_SERVICE_TOKEN
  ? { baseUrl: process.env.STORE_SERVICE_URL, token: process.env.STORE_SERVICE_TOKEN }
  : undefined;
const worker = createPublishingWorker({
  dataDir: resolve(
    process.env.PUBLISHING_DATA_DIR ?? "../../data/publishing-service",
  ),
  // 店铺连接恢复由店铺服务拥有：worker 需要它才能读到权威恢复状态并把原任务放回队列。
  ...(storeService ? { storeService } : {}),
});

await runWorkerProcess(publishingServiceDefinition.serviceName, worker);
