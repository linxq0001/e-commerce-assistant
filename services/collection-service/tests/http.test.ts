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
});
