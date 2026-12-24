import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  createAsyncLocalService,
  createAsyncLocalWorker,
  openAsyncServiceDatabase,
  pausePersistedJobForAuth,
} from "@commerce/service-runtime";
import {
  CONTROL_PLANE_SERVICES,
  enqueueCloudQueueJob,
  isControlPlaneConfigured,
  listCloudActiveWorkers,
  listCloudQueueJobs,
  readControlPlaneConfig,
  resumeCloudPausedJob,
} from "../src/lib/cloud-control-plane";

const definition = {
  serviceName: "collection-service",
  apiTitle: "Collection Service",
};

function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (/\.(ts|tsx|mts|js|mjs)$/.test(entry)) {
      results.push(full);
    }
  }
  return results;
}

describe("HTTP service-backed control plane (no direct frontend DB)", () => {
  const token = "web-cp-http-token";
  let dataDir = "";
  let baseUrl = "";
  let service: Awaited<ReturnType<typeof createAsyncLocalService>> | undefined;
  let worker: Awaited<ReturnType<typeof createAsyncLocalWorker>> | undefined;

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "web-cp-http-"));
    service = await createAsyncLocalService(definition, { dataDir, token });
    await new Promise<void>((resolve) => {
      service!.server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = service.server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    process.env.WORKER_ID = "web-cp-worker";
    process.env.WORKER_CAPABILITIES = "1688";
    worker = await createAsyncLocalWorker(definition, { dataDir });
  });

  afterAll(async () => {
    delete process.env.WORKER_ID;
    delete process.env.WORKER_CAPABILITIES;
    await worker?.close();
    await new Promise<void>((resolve) => service?.server.close(() => resolve()));
    await service?.close();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  test("apps/web/src contains zero direct pg imports", () => {
    const srcFiles = collectTsFiles(join(process.cwd(), "apps/web/src"));
    for (const file of srcFiles) {
      const content = readFileSync(file, "utf8");
      expect(content).not.toMatch(/from\s+["']pg["']|require\(\s*["']pg["']\s*\)/);
    }
  });

  test("enqueues, filters, resumes jobs and reads worker heartbeats via microservice HTTP API", async () => {
    const env = Object.fromEntries(
      CONTROL_PLANE_SERVICES.flatMap((name) => [
        [`${name.toUpperCase()}_SERVICE_URL`, baseUrl],
        [`${name.toUpperCase()}_SERVICE_TOKEN`, token],
      ]),
    );
    const config = readControlPlaneConfig(env);
    expect(isControlPlaneConfigured(config)).toBe(true);

    const created = await enqueueCloudQueueJob(
      {
        service: "collection",
        jobId: "http-job-1",
        kind: "collection.create_batch",
        payload: { url: "https://detail.1688.com/offer/1.html" },
        requiredCapabilities: ["1688"],
      },
      { config },
    );
    expect(created.requiredCapabilities).toEqual(["1688"]);
    const queued = await listCloudQueueJobs("collection", { config, status: "queued" });
    expect(queued[0]?.payload).toEqual({ url: "https://detail.1688.com/offer/1.html" });

    const db = await openAsyncServiceDatabase(definition, { dataDir });
    try {
      await pausePersistedJobForAuth(db, "http-job-1", {
        checkpoint: { step: 1 },
      });
    } finally {
      await db.close();
    }

    const resumed = await resumeCloudPausedJob("collection", "http-job-1", { config });
    expect(resumed?.checkpoint).toEqual({ step: 1 });
    expect(resumed?.status).toBe("queued");
    expect(await resumeCloudPausedJob("collection", "http-job-1", { config })).toBeNull();

    const workers = await listCloudActiveWorkers("collection", { config });
    expect(workers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          workerId: "web-cp-worker",
          online: true,
          capabilities: ["1688"],
        }),
      ]),
    );
  });
});
