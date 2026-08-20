import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  createLocalService,
  sendJson,
  type LocalServiceExtension,
} from "../src/index.js";
import { close, listen } from "../../../tests/support/http-service.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("local service extensions", () => {
  test("migrates and serves an extension route through the authenticated HTTP API", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "runtime-extension-test-"));
    const extension: LocalServiceExtension = {
      migrateDatabase: (database) => {
        database.exec("CREATE TABLE extension_records (value TEXT NOT NULL) STRICT;");
        database.exec("INSERT INTO extension_records (value) VALUES ('ready');");
      },
      extendOpenApi: (document) => {
        (document.paths as Record<string, unknown>)["/v1/extension-record"] = {
          get: { operationId: "getExtensionRecord" },
        };
      },
      handleRequest: (request, response, database) => {
        if (request.method !== "GET" || request.url !== "/v1/extension-record") {
          return false;
        }
        const row = database
          .prepare("SELECT value FROM extension_records LIMIT 1")
          .get() as { value: string };
        sendJson(response, 200, row);
        return true;
      },
    };
    const service = createLocalService(
      { serviceName: "runtime-extension", apiTitle: "Runtime Extension API" },
      { dataDir, token: "runtime-secret" },
      extension,
    );
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await close(service.server);
        service.close();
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
});
