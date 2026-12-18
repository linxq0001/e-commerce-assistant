import {
  execFile as execFileCallback,
  spawn,
  type ChildProcess,
} from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";

interface RunningProcess {
  child: ChildProcess;
  output: () => string;
}

const processes: RunningProcess[] = [];
const temporaryDirectories: string[] = [];
const execFile = promisify(execFileCallback);

afterEach(async () => {
  await Promise.all(processes.splice(0).map(stopProcess));
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("independent deployment processes", () => {
  test("starts both APIs and workers concurrently, then keeps collection online when publishing stops", async () => {
    const rootDirectory = resolve(import.meta.dirname, "..");
    const dataRoot = await mkdtemp(join(tmpdir(), "deployment-process-test-"));
    temporaryDirectories.push(dataRoot);
    await Promise.all(
      ["@commerce/collection-service", "@commerce/publishing-service"].map(
        (workspace) =>
          execFile("npm", ["run", "build", "--workspace", workspace], {
            cwd: rootDirectory,
          }),
      ),
    );

    const collectionEnvironment = {
      COLLECTION_DATA_DIR: join(dataRoot, "collection"),
      COLLECTION_SERVICE_PORT: "0",
      COLLECTION_SERVICE_TOKEN: "collection-process-secret",
    };
    const publishingEnvironment = {
      PUBLISHING_DATA_DIR: join(dataRoot, "publishing"),
      PUBLISHING_SERVICE_PORT: "0",
      PUBLISHING_SERVICE_TOKEN: "publishing-process-secret",
    };

    const collectionApi = startProcess(
      rootDirectory,
      "services/collection-service/dist/main.js",
      collectionEnvironment,
    );
    const collectionWorker = startProcess(
      rootDirectory,
      "services/collection-service/dist/worker.js",
      collectionEnvironment,
    );
    const publishingApi = startProcess(
      rootDirectory,
      "services/publishing-service/dist/main.js",
      publishingEnvironment,
    );
    const publishingWorker = startProcess(
      rootDirectory,
      "services/publishing-service/dist/worker.js",
      publishingEnvironment,
    );
    processes.push(
      collectionApi,
      collectionWorker,
      publishingApi,
      publishingWorker,
    );

    const [collectionEvent, publishingEvent] = await Promise.all([
      waitForEvent(collectionApi, "service_listening"),
      waitForEvent(publishingApi, "service_listening"),
      waitForEvent(collectionWorker, "worker_ready"),
      waitForEvent(publishingWorker, "worker_ready"),
    ]);

    expect(collectionWorker.child.exitCode).toBeNull();
    expect(publishingWorker.child.exitCode).toBeNull();

    const collectionUrl = `http://127.0.0.1:${collectionEvent.port}`;
    const publishingUrl = `http://127.0.0.1:${publishingEvent.port}`;
    await expectHealth(
      collectionUrl,
      "collection-process-secret",
      "collection-service",
    );
    await expectHealth(
      publishingUrl,
      "publishing-process-secret",
      "publishing-service",
    );

    await stopProcess(publishingApi);
    processes.splice(processes.indexOf(publishingApi), 1);

    await expectHealth(
      collectionUrl,
      "collection-process-secret",
      "collection-service",
    );
  }, 15_000);

  test("starts selection, store, settlement, maintenance, and logistics APIs plus selection worker concurrently", async () => {
    const rootDirectory = resolve(import.meta.dirname, "..");
    const dataRoot = await mkdtemp(join(tmpdir(), "deployment-process-all-test-"));
    temporaryDirectories.push(dataRoot);
    await Promise.all(
      [
        "@commerce/selection-service",
        "@commerce/store-service",
        "@commerce/settlement-service",
        "@commerce/maintenance-service",
        "@commerce/logistics-service",
      ].map((workspace) =>
        execFile("npm", ["run", "build", "--workspace", workspace], {
          cwd: rootDirectory,
        }),
      ),
    );

    const sharedTokens = {
      COLLECTION_SERVICE_TOKEN: "collection-process-secret",
      COLLECTION_SERVICE_URL: "http://127.0.0.1:1",
      PUBLISHING_SERVICE_TOKEN: "publishing-process-secret",
      PUBLISHING_SERVICE_URL: "http://127.0.0.1:1",
      SELECTION_SERVICE_TOKEN: "selection-process-secret",
      SELECTION_SERVICE_URL: "http://127.0.0.1:1",
      STORE_SERVICE_TOKEN: "store-process-secret",
      STORE_SERVICE_URL: "http://127.0.0.1:1",
      SETTLEMENT_SERVICE_TOKEN: "settlement-process-secret",
      MAINTENANCE_SERVICE_TOKEN: "maintenance-process-secret",
      LOGISTICS_SERVICE_TOKEN: "logistics-process-secret",
      STORE_RECOVERY_INTERVAL_MS: "0",
      SETTLEMENT_SYNC_POLL_INTERVAL_MS: "0",
      LOGISTICS_SYNC_INTERVAL_MINUTES: "0",
    };

    const selectionEnvironment = {
      ...sharedTokens,
      SELECTION_DATA_DIR: join(dataRoot, "selection"),
      SELECTION_SERVICE_PORT: "0",
    };
    const selectionApi = startProcess(
      rootDirectory,
      "services/selection-service/dist/main.js",
      selectionEnvironment,
    );
    const selectionWorker = startProcess(
      rootDirectory,
      "services/selection-service/dist/worker.js",
      selectionEnvironment,
    );
    const storeApi = startProcess(
      rootDirectory,
      "services/store-service/dist/main.js",
      {
        ...sharedTokens,
        STORE_DATA_DIR: join(dataRoot, "store"),
        STORE_SERVICE_PORT: "0",
      },
    );
    const settlementApi = startProcess(
      rootDirectory,
      "services/settlement-service/dist/main.js",
      {
        ...sharedTokens,
        SETTLEMENT_DATA_DIR: join(dataRoot, "settlement"),
        SETTLEMENT_SERVICE_PORT: "0",
      },
    );
    const maintenanceApi = startProcess(
      rootDirectory,
      "services/maintenance-service/dist/main.js",
      {
        ...sharedTokens,
        MAINTENANCE_DATA_DIR: join(dataRoot, "maintenance"),
        MAINTENANCE_SERVICE_PORT: "0",
      },
    );
    const logisticsApi = startProcess(
      rootDirectory,
      "services/logistics-service/dist/main.js",
      {
        ...sharedTokens,
        LOGISTICS_DATA_DIR: join(dataRoot, "logistics"),
        LOGISTICS_SERVICE_PORT: "0",
      },
    );
    processes.push(
      selectionApi,
      selectionWorker,
      storeApi,
      settlementApi,
      maintenanceApi,
      logisticsApi,
    );

    const [
      selectionEvent,
      storeEvent,
      settlementEvent,
      maintenanceEvent,
      logisticsEvent,
    ] = await Promise.all([
      waitForEvent(selectionApi, "service_listening"),
      waitForEvent(storeApi, "service_listening"),
      waitForEvent(settlementApi, "service_listening"),
      waitForEvent(maintenanceApi, "service_listening"),
      waitForEvent(logisticsApi, "service_listening"),
      waitForEvent(selectionWorker, "worker_ready"),
    ]);

    expect(selectionWorker.child.exitCode).toBeNull();
    await Promise.all([
      expectHealth(
        `http://127.0.0.1:${selectionEvent.port}`,
        "selection-process-secret",
        "selection-service",
      ),
      expectHealthWithoutWorker(
        `http://127.0.0.1:${storeEvent.port}`,
        "store-process-secret",
        "store-service",
      ),
      expectHealthWithoutWorker(
        `http://127.0.0.1:${settlementEvent.port}`,
        "settlement-process-secret",
        "settlement-service",
      ),
      expectHealthWithoutWorker(
        `http://127.0.0.1:${maintenanceEvent.port}`,
        "maintenance-process-secret",
        "maintenance-service",
      ),
      expectHealthWithoutWorker(
        `http://127.0.0.1:${logisticsEvent.port}`,
        "logistics-process-secret",
        "logistics-service",
      ),
    ]);
  }, 20_000);
});

function startProcess(
  cwd: string,
  entry: string,
  environment: Record<string, string>,
): RunningProcess {
  const child = spawn(process.execPath, [entry], {
    cwd,
    env: { ...process.env, ...environment },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  return { child, output: () => output };
}

async function waitForEvent(
  process: RunningProcess,
  eventName: string,
): Promise<{ port?: number }> {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    for (const line of process.output().split("\n")) {
      try {
        const event = JSON.parse(line) as { event?: string; port?: number };
        if (event.event === eventName) {
          return event;
        }
      } catch {
        // The process can include non-JSON runtime diagnostics.
      }
    }
    if (process.child.exitCode !== null) {
      throw new Error(
        `Process exited before ${eventName}:\n${process.output()}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${eventName}:\n${process.output()}`);
}

async function expectHealth(
  baseUrl: string,
  token: string,
  service: string,
): Promise<void> {
  const response = await fetch(`${baseUrl}/v1/health`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    service,
    status: "available",
    worker: "ready",
  });
}

async function expectHealthWithoutWorker(
  baseUrl: string,
  token: string,
  service: string,
): Promise<void> {
  const response = await fetch(`${baseUrl}/v1/health`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    service,
    status: "available",
    database: "ready",
  });
}

async function stopProcess(process: RunningProcess): Promise<void> {
  if (process.child.exitCode !== null) {
    return;
  }
  process.child.kill("SIGTERM");
  await new Promise<void>((resolve) => process.child.once("exit", () => resolve()));
}
