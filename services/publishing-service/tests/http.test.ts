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
    const service = await createPublishingService({
      dataDir,
      token: "publishing-secret",
    });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await close(service.server);
        await service.close();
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
    const service = await createPublishingService({
      dataDir,
      token: "publishing-secret",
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
      headers: { authorization: "Bearer publishing-secret" },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      openapi: "3.1.0",
      info: { title: "Publishing Service API", version: "1.0.0" },
      paths: {
        "/v1/health": expect.any(Object),
        "/v1/claims": expect.objectContaining({
          post: expect.objectContaining({ operationId: "claimCollectedProducts" }),
        }),
        "/v1/platform-drafts/{draftId}/preflight": expect.objectContaining({
          post: expect.objectContaining({
            operationId: "preflightPlatformDraft",
            requestBody: expect.objectContaining({ required: true }),
          }),
        }),
        "/v1/platform-drafts/{draftId}/publish": expect.objectContaining({
          post: expect.objectContaining({
            operationId: "publishPlatformDraft",
            parameters: expect.arrayContaining([expect.objectContaining({ name: "Idempotency-Key", required: true })]),
          }),
        }),
        "/v1/publication-tasks": expect.objectContaining({
          get: expect.objectContaining({
            operationId: "listPublicationTasks",
            parameters: expect.arrayContaining([expect.objectContaining({ name: "limit", in: "query" })]),
          }),
        }),
        "/v1/publication-tasks/{attemptId}": expect.objectContaining({
          get: expect.objectContaining({
            operationId: "getPublicationTask",
            parameters: expect.arrayContaining([expect.objectContaining({ name: "attemptId", in: "path" })]),
          }),
        }),
        "/v1/publication-tasks/{attemptId}/pause": expect.objectContaining({
          post: expect.objectContaining({
            operationId: "pausePublicationTask",
            responses: expect.objectContaining({ "409": expect.any(Object) }),
          }),
        }),
        "/v1/publication-tasks/{attemptId}/resume": expect.objectContaining({
          post: expect.objectContaining({
            operationId: "resumePublicationTask",
            responses: expect.objectContaining({ "409": expect.any(Object) }),
          }),
        }),
        "/v1/publication-tasks/{attemptId}/cancel": expect.objectContaining({
          post: expect.objectContaining({
            operationId: "cancelPublicationTask",
            responses: expect.objectContaining({ "409": expect.any(Object) }),
          }),
        }),
        "/v1/publication-history": expect.objectContaining({
          get: expect.objectContaining({
            operationId: "listPublicationHistory",
            parameters: expect.arrayContaining([
              expect.objectContaining({ name: "platform", in: "query" }),
              expect.objectContaining({ name: "storeId", in: "query" }),
              expect.objectContaining({ name: "productCode", in: "query" }),
              expect.objectContaining({ name: "result", in: "query" }),
              expect.objectContaining({ name: "page", in: "query" }),
              expect.objectContaining({ name: "pageSize", in: "query" }),
            ]),
          }),
        }),
        "/v1/publication-history/eligibility": expect.objectContaining({
          get: expect.objectContaining({
            operationId: "getStorePublicationEligibility",
            parameters: expect.arrayContaining([
              expect.objectContaining({ name: "productCode", in: "query", required: true }),
              expect.objectContaining({ name: "storeId", in: "query", required: true }),
            ]),
          }),
        }),
        "/v1/publication-history/{historyId}": expect.objectContaining({
          delete: expect.objectContaining({
            operationId: "removePublicationHistory",
            parameters: expect.arrayContaining([expect.objectContaining({ name: "scope", in: "query" })]),
            responses: expect.objectContaining({ "400": expect.any(Object) }),
          }),
        }),
        "/v1/platform-drafts/batch-preflight": expect.objectContaining({
          post: expect.objectContaining({
            operationId: "preflightPlatformDraftBatch",
            requestBody: expect.objectContaining({ required: true }),
            responses: expect.objectContaining({ "400": expect.any(Object) }),
          }),
        }),
        "/v1/platform-drafts/batch-publish": expect.objectContaining({
          post: expect.objectContaining({
            operationId: "publishPlatformDraftBatch",
            parameters: expect.arrayContaining([expect.objectContaining({ name: "Idempotency-Key", required: true })]),
            responses: expect.objectContaining({
              "200": expect.any(Object),
              "202": expect.any(Object),
              "409": expect.any(Object),
            }),
          }),
        }),
        "/v1/platform-drafts/{draftId}/copy/confirm": expect.objectContaining({
          post: expect.objectContaining({ operationId: "confirmPlatformDraftCopy" }),
        }),
        "/v1/platform-drafts/{draftId}/copy/regenerate": expect.objectContaining({
          post: expect.objectContaining({ operationId: "regeneratePlatformDraftCopy" }),
        }),
      },
    });
  });

  test("returns stable problem details for unknown API resources", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "publishing-problem-test-"));
    const service = await createPublishingService({
      dataDir,
      token: "publishing-secret",
    });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await close(service.server);
        await service.close();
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
    const service = await createPublishingService({
      dataDir,
      token: "publishing-secret",
    });
    const worker = await createPublishingWorker({ dataDir });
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
      headers: { authorization: "Bearer publishing-secret" },
    });

    expect(await response.json()).toMatchObject({
      service: "publishing-service",
      worker: "ready",
    });
  });
});
