import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import { createCollectionService } from "../src/service.js";
import { createCollectionWorker } from "../src/worker-runtime.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("collection service HTTP API", () => {
  test("reports its own ready state through the authenticated v1 health endpoint", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "collection-service-test-"));
    const service = await createCollectionService({ dataDir, token: "collection-secret" });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await close(service.server);
        await service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const response = await fetch(`${baseUrl}/v1/health`, {
      headers: { authorization: "Bearer collection-secret" },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toMatchObject({
      service: "collection-service",
      status: "available",
      apiVersion: "v1",
      database: "ready",
      worker: "configured",
    });
  });

  test("rejects missing credentials with a stable problem response", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "collection-auth-test-"));
    const service = await createCollectionService({ dataDir, token: "collection-secret" });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await close(service.server);
        await service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const response = await fetch(`${baseUrl}/v1/health`);

    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    expect(await response.json()).toEqual({
      type: "urn:commerce-assistant:problem:authentication-required",
      title: "Authentication required",
      status: 401,
      code: "authentication_required",
      detail: "Provide a valid bearer token for this service.",
      retryable: false,
    });
  });

  test("publishes its own versioned OpenAPI contract", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "collection-openapi-test-"));
    const service = await createCollectionService({
      dataDir,
      token: "collection-secret",
    });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await close(service.server);
        await service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const response = await fetch(`${baseUrl}/v1/openapi.json`, {
      headers: { authorization: "Bearer collection-secret" },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      openapi: "3.1.0",
      info: { title: "Collection Service API", version: "1.0.0" },
      paths: {
        "/v1/health": expect.any(Object),
      },
    });
  });

  test("reports its own persistent worker when that worker is running", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "collection-worker-test-"));
    const service = await createCollectionService({ dataDir, token: "collection-secret" });
    const worker = await createCollectionWorker({ dataDir });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await worker.close();
        await close(service.server);
        await service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const response = await fetch(`${baseUrl}/v1/health`, {
      headers: { authorization: "Bearer collection-secret" },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      service: "collection-service",
      worker: "ready",
    });
  });

  test("rejects browser discovery endpoints with 501 when COLLECTION_SERVICE_MODE=cloud", async () => {
    const previousMode = process.env.COLLECTION_SERVICE_MODE;
    process.env.COLLECTION_SERVICE_MODE = "cloud";
    const dataDir = await mkdtemp(join(tmpdir(), "collection-cloud-guard-test-"));
    const service = await createCollectionService({ dataDir, token: "collection-secret" });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        if (previousMode === undefined) delete process.env.COLLECTION_SERVICE_MODE;
        else process.env.COLLECTION_SERVICE_MODE = previousMode;
        await close(service.server);
        await service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const cases = [
      { path: "/v1/discovery/shein/search", body: { keyword: "shoes" } },
      { path: "/v1/discovery/1688/image-search", body: { imageUrl: "https://example.com/a.jpg" } },
      { path: "/v1/discovery/1688/enrich-details", body: { candidates: [{ productId: "123" }] } },
    ];
    for (const item of cases) {
      const response = await fetch(`${baseUrl}${item.path}`, {
        method: "POST",
        headers: {
          authorization: "Bearer collection-secret",
          "content-type": "application/json",
        },
        body: JSON.stringify(item.body),
      });
      expect(response.status).toBe(501);
      expect(await response.json()).toMatchObject({
        code: "local_execution_required",
        status: 501,
      });
    }
  });
});
