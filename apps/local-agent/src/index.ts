import { LocalBrowserSessionManager } from "./browser/session-manager.js";
import { CliZiniaoBridge } from "./browser/ziniao-client.js";
import { createRealCollectionHooks } from "./capabilities/collection-hooks.js";
import { createRealLogisticsHooks } from "./capabilities/logistics-hooks.js";
import { createRealPublishingStepExecutor } from "./capabilities/publishing-executor.js";
import { createRealRadarExecutor } from "./capabilities/radar-executor.js";
import { loadLocalAgentConfig } from "./config.js";
import { createDefaultJobRegistry } from "./registry.js";
import { LocalAgentRunner } from "./runner.js";
import { HttpWorkerClient } from "./worker-client.js";

async function main(): Promise<void> {
  const config = loadLocalAgentConfig(process.env);
  const workerApi = new HttpWorkerClient({ config });
  const browsers = new LocalBrowserSessionManager({
    baseProfileDir: config.profileDir,
    defaultHeadless: config.headless,
  });
  const ziniao = new CliZiniaoBridge({ bin: config.ziniaoBin });
  const registry = createDefaultJobRegistry({
    collectionHooks: createRealCollectionHooks(),
    logisticsHooks: createRealLogisticsHooks(),
    publishingExecutor: createRealPublishingStepExecutor(),
    radarExecutor: createRealRadarExecutor(),
  });

  const runner = new LocalAgentRunner({
    config,
    workerApi,
    registry,
    browsers,
    ziniao,
  });

  const shutdown = (signal: string) => {
    console.log(JSON.stringify({ level: "info", message: "shutdown signal received", signal }));
    void runner
      .stop()
      .then(() => ziniao.close().catch(() => undefined))
      .finally(() => {
        process.exit(0);
      });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  await runner.start();
}

void main().catch((error) => {
  console.error(
    JSON.stringify({
      level: "error",
      message: "local-agent fatal startup error",
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  process.exit(1);
});
