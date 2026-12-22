import type {
  LocalService,
  LocalWorker,
  ServiceProcessOptions,
} from "./types.js";

export function resolveServiceHost(
  fallback: string,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  return environment.SERVICE_HOST?.trim() || fallback;
}

export async function runHttpServiceProcess(
  serviceName: string,
  service: LocalService,
  options: ServiceProcessOptions,
): Promise<void> {
  const host = resolveServiceHost(options.host);
  await new Promise<void>((resolve, reject) => {
    service.server.once("error", reject);
    service.server.listen(options.port, host, () => {
      service.server.off("error", reject);
      const address = service.server.address();
      const port =
        typeof address === "object" && address ? address.port : options.port;
      console.info(
        JSON.stringify({
          event: "service_listening",
          service: serviceName,
          host,
          port,
        }),
      );
      resolve();
    });
  });

  await waitForShutdown(async () => {
    await new Promise<void>((resolve, reject) => {
      service.server.close((error) => (error ? reject(error) : resolve()));
    });
    await service.close();
  });
}

export async function runWorkerProcess(
  serviceName: string,
  worker: LocalWorker,
): Promise<void> {
  console.info(JSON.stringify({ event: "worker_ready", service: serviceName }));
  await waitForShutdown(async () => worker.close());
}

export function parseServicePort(
  value: string | undefined,
  fallback: number,
): number {
  if (value === undefined) {
    return fallback;
  }

  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error(`Invalid service port: ${value}`);
  }
  return port;
}

async function waitForShutdown(
  close: () => void | Promise<void>,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    // Keep the event loop alive while awaiting SIGINT/SIGTERM even if worker timers use unref().
    const keepAlive = setInterval(() => undefined, 60_000);
    let closing = false;
    const shutdown = () => {
      if (closing) {
        return;
      }
      closing = true;
      clearInterval(keepAlive);
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      Promise.resolve(close()).then(resolve, reject);
    };

    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
}
