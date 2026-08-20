import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import { createPublishingService } from "../src/service.js";
import { createPublishingWorker } from "../src/worker-runtime.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("publishing service HTTP API", () => {
  test("starts independently and exposes only its own authenticated health", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "publishing-service-test-"));
    const service = createPublishingService({
      dataDir,
      token: "publishing-secret",
    });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await close(service.server);
        service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const response = await fetch(`${baseUrl}/v1/health`, {
      headers: { authorization: "Bearer publishing-secret" },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      service: "publishing-service",
      status: "available",
      apiVersion: "v1",
      database: "ready",
      worker: "configured",
    });
  });

  test("publishes its own OpenAPI document through the authenticated API", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "publishing-openapi-test-"));
    const service = createPublishingService({
      dataDir,
      token: "publishing-secret",
    });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await close(service.server);
        service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const response = await fetch(`${baseUrl}/v1/openapi.json`, {
      headers: { authorization: "Bearer publishing-secret" },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      openapi: "3.1.0",
      info: { title: "Publishing Service API", version: "1.0.0" },
      paths: {
        "/v1/health": expect.any(Object),
        "/v1/imports/snapshot-packages": expect.objectContaining({
          post: expect.objectContaining({ operationId: "importSnapshotPackage" }),
        }),
      },
    });
  });

  test("returns stable problem details for unknown API resources", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "publishing-problem-test-"));
    const service = createPublishingService({
      dataDir,
      token: "publishing-secret",
    });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await close(service.server);
        service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const response = await fetch(`${baseUrl}/v1/not-found`, {
      headers: { authorization: "Bearer publishing-secret" },
    });

    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    expect(await response.json()).toMatchObject({
      code: "not_found",
      retryable: false,
      status: 404,
    });
  });

  test("reports only the publishing worker connected to its data directory", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "publishing-worker-test-"));
    const service = createPublishingService({
      dataDir,
      token: "publishing-secret",
    });
    const worker = createPublishingWorker({ dataDir });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        worker.close();
        await close(service.server);
        service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const response = await fetch(`${baseUrl}/v1/health`, {
      headers: { authorization: "Bearer publishing-secret" },
    });

    expect(await response.json()).toMatchObject({
      service: "publishing-service",
      worker: "ready",
    });
  });
});
