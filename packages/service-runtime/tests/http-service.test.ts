import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  createAsyncLocalService,
  sendJson,
  type AsyncLocalServiceExtension,
} from "../src/index.js";
import { close, listen } from "../../../tests/support/http-service.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("local service extensions", () => {
  test("migrates and serves an extension route through the authenticated HTTP API", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "runtime-extension-test-"));
    const extension: AsyncLocalServiceExtension = {
      migrateDatabase: async (database) => {
        await database.exec("CREATE TABLE IF NOT EXISTS extension_records (value TEXT NOT NULL)");
        await database.exec("INSERT INTO extension_records (value) VALUES ('ready')");
      },
      extendOpenApi: (document) => {
        (document.paths as Record<string, unknown>)["/v1/extension-record"] = {
          get: { operationId: "getExtensionRecord" },
        };
      },
      handleRequest: async (request, response, database) => {
        if (request.method !== "GET" || request.url !== "/v1/extension-record") {
          return false;
        }
        const row = await database.queryOne<{ value: string }>(
          "SELECT value FROM extension_records LIMIT 1",
        );
        sendJson(response, 200, row);
        return true;
      },
    };
    const service = await createAsyncLocalService(
      { serviceName: "runtime-extension", apiTitle: "Runtime Extension API" },
      { dataDir, token: "runtime-secret" },
      extension,
    );
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await close(service.server);
        await service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const response = await fetch(`${baseUrl}/v1/extension-record`, {
      headers: { authorization: "Bearer runtime-secret" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ value: "ready" });

    const openApiResponse = await fetch(`${baseUrl}/v1/openapi.json`, {
      headers: { authorization: "Bearer runtime-secret" },
    });
    expect(await openApiResponse.json()).toMatchObject({
      paths: {
        "/v1/extension-record": { get: { operationId: "getExtensionRecord" } },
      },
    });
  });

  test("logs unhandled extension errors before returning 500 problem details", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "runtime-error-test-"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const service = await createAsyncLocalService(
      { serviceName: "runtime-error", apiTitle: "Runtime Error API" },
      { dataDir, token: "runtime-secret" },
      {
        handleRequest: () => {
          throw new Error("unexpected boom");
        },
      },
    );
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        errorSpy.mockRestore();
        await close(service.server);
        await service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const response = await fetch(`${baseUrl}/v1/crash`, {
      headers: { authorization: "Bearer runtime-secret" },
    });
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      code: "internal_error",
      status: 500,
    });
    expect(errorSpy).toHaveBeenCalledOnce();
    expect(JSON.parse(String(errorSpy.mock.calls[0]?.[0]))).toMatchObject({
      event: "service_request_error",
      service: "runtime-error",
      method: "GET",
      url: "/v1/crash",
      error: { message: "unexpected boom" },
    });
  });
});
