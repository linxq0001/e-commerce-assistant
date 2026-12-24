import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  createAsyncLocalService,
  createAsyncLocalWorker,
  openAsyncServiceDatabase,
  pausePersistedJobForAuth,
} from "../src/index.js";

const definition = {
  serviceName: "control-plane-test-service",
  apiTitle: "Control Plane Test Service",
};

describe("service-runtime control plane endpoints", () => {
  const token = "control-plane-test-token";
  let dataDir = "";
  let baseUrl = "";
  let service: Awaited<ReturnType<typeof createAsyncLocalService>> | undefined;
  let worker: Awaited<ReturnType<typeof createAsyncLocalWorker>> | undefined;

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "service-runtime-cp-"));
    service = await createAsyncLocalService(definition, { dataDir, token });
    await new Promise<void>((resolve) => {
      service!.server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = service.server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    process.env.WORKER_ID = "cp-test-worker-01";
    process.env.WORKER_CAPABILITIES = "ziniao,shopmell";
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

  test("serves control-plane health, jobs, enqueue, and resume endpoints", async () => {
    const authHeaders = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    };

    const healthRes = await fetch(`${baseUrl}/v1/control-plane/health`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(healthRes.status).toBe(200);
    const health = await healthRes.json() as {
      service: string;
      workers: Array<{ workerId: string; online: boolean; capabilities: string[] }>;
      counts: Record<string, number>;
    };
    expect(health.service).toBe("control-plane-test-service");
    expect(health.workers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          workerId: "cp-test-worker-01",
          online: true,
          capabilities: ["ziniao", "shopmell"],
        }),
      ]),
    );

    const createRes = await fetch(`${baseUrl}/v1/control-plane/jobs`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        jobId: "cp-job-1",
        kind: "store.connect",
        payload: { storeId: "store-1" },
        requiredCapabilities: ["ziniao"],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = await createRes.json() as { job: { jobId: string; status: string } };
    expect(created.job).toMatchObject({ jobId: "cp-job-1", status: "queued" });

    const listRes = await fetch(`${baseUrl}/v1/control-plane/jobs?status=queued&limit=10`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(listRes.status).toBe(200);
    const list = await listRes.json() as { jobs: Array<{ jobId: string }> };
    expect(list.jobs.map((j) => j.jobId)).toContain("cp-job-1");

    const db = await openAsyncServiceDatabase(definition, { dataDir });
    try {
      await pausePersistedJobForAuth(db, "cp-job-1", {
        checkpoint: { step: "captcha" },
        reason: "needs_login",
      });
    } finally {
      await db.close();
    }

    const resumeRes = await fetch(`${baseUrl}/v1/control-plane/jobs/cp-job-1/resume`, {
      method: "POST",
      headers: authHeaders,
    });
    expect(resumeRes.status).toBe(200);
    const resumed = await resumeRes.json() as { job: { jobId: string; status: string } };
    expect(resumed.job).toMatchObject({ jobId: "cp-job-1", status: "queued" });
  });
});
