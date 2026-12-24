import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApiApp } from "../src/app.js";
import { createIsolatedTestDatabase } from "./helpers/test-db.js";

describe("API authentication middleware", () => {
  let mediaDir = "";
  let dbHandle: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;

  beforeAll(async () => {
    mediaDir = await mkdtemp(join(tmpdir(), "eca-auth-media-"));
    dbHandle = await createIsolatedTestDatabase("eca_auth_test");
  });

  afterAll(async () => {
    await dbHandle?.cleanup();
    if (mediaDir) {
      await rm(mediaDir, { recursive: true, force: true });
    }
  });

  test("enforces control-plane token on protected routes while allowing public health", async () => {
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      controlPlaneToken: "secret-cp-token",
      internalApiToken: "secret-worker-token",
    });

    const healthRes = await app.request("/api/health");
    expect(healthRes.status).toBe(200);

    const unauthorizedRes = await app.request("/api/control-plane/health");
    expect(unauthorizedRes.status).toBe(401);
    const problem = (await unauthorizedRes.json()) as { code: string };
    expect(problem.code).toBe("control_plane_auth_required");

    const bearerRes = await app.request("/api/control-plane/health", {
      headers: { Authorization: "Bearer secret-cp-token" },
    });
    expect(bearerRes.status).toBe(200);

    const customHeaderRes = await app.request("/api/control-plane/health", {
      headers: { "x-control-plane-token": "secret-cp-token" },
    });
    expect(customHeaderRes.status).toBe(200);

    const cookieRes = await app.request("/api/control-plane/health", {
      headers: { Cookie: "eca_control_token=secret-cp-token" },
    });
    expect(cookieRes.status).toBe(200);
  });

  test("enforces X-Internal-Token on /api/worker/* endpoints", async () => {
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      controlPlaneToken: "secret-cp-token",
      internalApiToken: "secret-worker-token",
    });

    const unauthWorkerRes = await app.request("/api/worker/jobs/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workerId: "mac-01", capabilities: ["1688"] }),
    });
    expect(unauthWorkerRes.status).toBe(401);

    // Control plane token must NOT grant access to worker API
    const cpTokenOnWorkerRes = await app.request("/api/worker/jobs/claim", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-internal-token": "secret-cp-token",
      },
      body: JSON.stringify({ workerId: "mac-01", capabilities: ["1688"] }),
    });
    expect(cpTokenOnWorkerRes.status).toBe(401);

    const validWorkerRes = await app.request("/api/worker/jobs/claim", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-internal-token": "secret-worker-token",
      },
      body: JSON.stringify({ workerId: "mac-01", capabilities: ["1688"] }),
    });
    expect(validWorkerRes.status).toBe(200);
  });
});
