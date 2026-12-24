import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApiApp } from "../src/app.js";
import { createIsolatedTestDatabase } from "./helpers/test-db.js";

describe("Worker & Control-Plane HTTP API", () => {
  let mediaDir = "";
  let dbHandle: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;

  beforeAll(async () => {
    mediaDir = await mkdtemp(join(tmpdir(), "eca-worker-api-media-"));
    dbHandle = await createIsolatedTestDatabase("eca_worker_api_test");
  });

  afterAll(async () => {
    await dbHandle?.cleanup();
    if (mediaDir) {
      await rm(mediaDir, { recursive: true, force: true });
    }
  });

  test("executes full job lifecycle: enqueue -> claim -> media upload -> pause -> resume -> complete", async () => {
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      controlPlaneToken: "cp-token",
      internalApiToken: "internal-token",
    });

    const cpHeaders = {
      "content-type": "application/json",
      Authorization: "Bearer cp-token",
    };
    const workerHeaders = {
      "content-type": "application/json",
      "x-internal-token": "internal-token",
    };

    // 1. Heartbeat
    const hbRes = await app.request("/api/worker/heartbeat", {
      method: "POST",
      headers: workerHeaders,
      body: JSON.stringify({
        workerId: "mac-agent-01",
        capabilities: ["1688", "ziniao"],
        status: "idle",
      }),
    });
    expect(hbRes.status).toBe(200);

    // 2. Control plane enqueues job
    const enqueueRes = await app.request("/api/control-plane/jobs", {
      method: "POST",
      headers: cpHeaders,
      body: JSON.stringify({
        type: "collection.1688.fetch",
        capability: "1688",
        payload: { url: "https://detail.1688.com/offer/999.html" },
      }),
    });
    expect(enqueueRes.status).toBe(201);
    const { job: createdJob } = (await enqueueRes.json()) as { job: { id: string } };

    // 3. Worker claims job
    const claimRes = await app.request("/api/worker/jobs/claim", {
      method: "POST",
      headers: workerHeaders,
      body: JSON.stringify({
        workerId: "mac-agent-01",
        capabilities: ["1688", "ziniao"],
        leaseSeconds: 120,
      }),
    });
    expect(claimRes.status).toBe(200);
    const { job: claimedJob } = (await claimRes.json()) as { job: { id: string; status: string } };
    expect(claimedJob.id).toBe(createdJob.id);
    expect(claimedJob.status).toBe("running");

    // 4. Worker uploads screenshot media
    const form = new FormData();
    form.set("scope", "checkpoints");
    form.set("file", new File([new Uint8Array([137, 80, 78, 71])], "captcha.png", { type: "image/png" }));
    const uploadRes = await app.request("/api/worker/media/upload", {
      method: "POST",
      headers: { "x-internal-token": "internal-token" },
      body: form,
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as {
      mediaId: string;
      url: string;
      sizeBytes: number;
    };
    expect(uploaded.sizeBytes).toBe(4);

    // 5. Read uploaded media back
    const readRes = await app.request(uploaded.url, {
      headers: { "x-internal-token": "internal-token" },
    });
    expect(readRes.status).toBe(200);
    expect(readRes.headers.get("content-type")).toBe("image/png");
    expect((await readRes.arrayBuffer()).byteLength).toBe(4);

    // 6. Worker pauses for captcha auth
    const pauseRes = await app.request(`/api/worker/jobs/${createdJob.id}/progress`, {
      method: "POST",
      headers: workerHeaders,
      body: JSON.stringify({
        workerId: "mac-agent-01",
        status: "paused_auth",
        checkpoint: {
          reason: "1688 slider captcha",
          screenshotMediaId: uploaded.mediaId,
        },
      }),
    });
    expect(pauseRes.status).toBe(200);

    // 7. Control plane resumes job
    const resumeRes = await app.request(`/api/control-plane/jobs/${createdJob.id}/resume`, {
      method: "POST",
      headers: cpHeaders,
      body: JSON.stringify({ note: "solved manually" }),
    });
    expect(resumeRes.status).toBe(200);

    // 8. Worker re-claims and completes
    const reclaimRes = await app.request("/api/worker/jobs/claim", {
      method: "POST",
      headers: workerHeaders,
      body: JSON.stringify({
        workerId: "mac-agent-01",
        capabilities: ["1688"],
      }),
    });
    expect(reclaimRes.status).toBe(200);

    const completeRes = await app.request(`/api/worker/jobs/${createdJob.id}/complete`, {
      method: "POST",
      headers: workerHeaders,
      body: JSON.stringify({
        workerId: "mac-agent-01",
        result: { productId: "p-999" },
      }),
    });
    expect(completeRes.status).toBe(200);
    const { job: completed } = (await completeRes.json()) as { job: { status: string } };
    expect(completed.status).toBe("succeeded");

    const cpHealth = await app.request("/api/control-plane/health", {
      headers: { Authorization: "Bearer cp-token" },
    });
    expect(cpHealth.status).toBe(200);
    const healthJson = (await cpHealth.json()) as {
      workers: Array<{ workerId: string }>;
      counts: { pausedAuth: number; queued: number };
    };
    expect(healthJson.workers).toHaveLength(1);
    expect(healthJson.counts.pausedAuth).toBe(0);
    expect(healthJson.counts.queued).toBe(0);
  });
});
