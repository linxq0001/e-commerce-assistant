import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { listPersistedJobs, openAsyncServiceDatabase } from "@commerce/service-runtime";
import { close, listen } from "../../../tests/support/http-service.js";
import { processCloudStoreJobs } from "../src/cloud-job-consumer.js";
import { storeServiceDefinition } from "../src/definition.js";
import type { SheinOpenApiClient } from "../src/shein-openapi.js";
import type { StoreAdapter } from "../src/store-browser.js";
import { createStoreLaneQueue } from "../src/store-lanes.js";
import { createStoreService } from "../src/service.js";
import { parseStoreServiceMode } from "../src/store-routes.js";
import { syncZiniaoStoreCache } from "../src/stores.js";

const resources: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

const TOKEN = "test-store-token";
const INTERNAL_TOKEN = "test-internal-secret";

function request(baseUrl: string, path: string, init: RequestInit = {}) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${TOKEN}`,
      ...init.headers,
    },
  });
}

function createFakeOpenApi(): SheinOpenApiClient {
  return {
    env: "prod",
    buildAuthorizeUrl: ({ redirectUrl, state }: { redirectUrl: string; state?: string }) => `https://openapi-test.example.com/auth?redirect=${encodeURIComponent(redirectUrl)}&state=${encodeURIComponent(state ?? "")}`,
    exchangeTempToken: vi.fn(async () => ({ openKeyId: "ok-1", secretKey: "sk-1" })),
    queryStoreInfo: vi.fn(async () => ({ supplierId: "sup-1" })),
    queryPublishQuota: vi.fn(async () => ({
      isControlled: false,
      totalQuota: 100,
      availableQuota: 95,
      usedCount: 5,
      quotaDate: "2026-12-23",
    })),
    readRules: vi.fn(async () => ({ categoryId: "cat-1", attributes: [] })),
    readCategories: vi.fn(async () => ({ items: [] })),
    suggestCategories: vi.fn(async () => [{ categoryId: "cat-1", label: "Shoes" }]),
    readOrders: vi.fn(async () => ({ items: [] })),
    readReturns: vi.fn(async () => ({ items: [] })),
    listOnlineProducts: vi.fn(async () => ({ items: [] })),
    readOnlineProduct: vi.fn(async () => ({ spu: "SPU1" })),
    submitCn46Backfill: vi.fn(async () => ({ state: "submitted" })),
    runPublicationStep: vi.fn(async () => ({ state: "verified", verified: true })),
    stagePublicationForm: vi.fn(async () => ({ verified: true })),
    submitStagedPublication: vi.fn(async () => ({ state: "platform_processing" })),
    syncPublicationStatus: vi.fn(async () => ({ state: "published" })),
    listWarehouses: vi.fn(async () => [{ warehouseName: "零界限-美东JFK" }]),
    observeFirstListing: vi.fn(async () => null),
    applyFirstListing: vi.fn(async () => "submitted"),
  } as unknown as SheinOpenApiClient;
}

function createFakeAdapter(): StoreAdapter {
  return {
    connect: vi.fn(async () => "connected" as const),
    openPublishingPage: vi.fn(async () => ({ verified: true })),
    listExternalStores: vi.fn(async () => [{ externalStoreId: "z-1", name: "Ziniao Store 1" }]),
    fetchSheinMarketKeywords: vi.fn(async () => ({
      site: "US" as const,
      categoryLabel: "Women Shoes",
      statisticsPeriod: "7d",
      collectedAt: "2026-12-23T00:00:00.000Z",
      popular: [],
      fastGrowing: [],
    })),
  };
}

async function startModeService(options: {
  mode: "cloud" | "local" | "all";
  internalApiToken?: string;
  cloudStoreServiceUrl?: string;
  sheinOpenApi?: SheinOpenApiClient;
  adapter?: StoreAdapter;
}) {
  const dataDir = await mkdtemp(join(tmpdir(), "store-mode-test-"));
  const service = await createStoreService({
    mode: options.mode,
    dataDir,
    token: TOKEN,
    recoveryIntervalMs: 0,
    quotaSyncIntervalMs: 0,
    kickRecoveryOnStart: false,
    ...(options.internalApiToken ? { internalApiToken: options.internalApiToken } : {}),
    ...(options.cloudStoreServiceUrl ? { cloudStoreServiceUrl: options.cloudStoreServiceUrl } : {}),
    ...(options.sheinOpenApi ? { sheinOpenApi: options.sheinOpenApi } : {}),
    ...(options.adapter ? { adapters: { "shein-us-marketplace": options.adapter } } : {}),
  });
  const baseUrl = await listen(service.server);
  resources.push({
    close: async () => {
      await close(service.server);
      await service.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  });
  return { baseUrl, service, dataDir };
}

describe("store-service dual mode", () => {
  test("parses STORE_SERVICE_MODE with default all", () => {
    expect(parseStoreServiceMode(undefined)).toBe("all");
    expect(parseStoreServiceMode("")).toBe("all");
    expect(parseStoreServiceMode("cloud")).toBe("cloud");
    expect(parseStoreServiceMode(" LOCAL ")).toBe("local");
    expect(parseStoreServiceMode("all")).toBe("all");
    expect(() => parseStoreServiceMode("invalid")).toThrow(/Invalid STORE_SERVICE_MODE/);
  });

  test("cloud mode enforces X-Internal-Token, serves OpenAPI + cached Ziniao settings, queues browser jobs, and consumes them via worker", async () => {
    const openApi = createFakeOpenApi();
    const { baseUrl, service, dataDir } = await startModeService({
      mode: "cloud",
      internalApiToken: INTERNAL_TOKEN,
      sheinOpenApi: openApi,
    });

    // Missing / wrong X-Internal-Token returns 401
    const unauth = await request(baseUrl, "/v1/stores");
    expect(unauth.status).toBe(401);
    const wrong = await request(baseUrl, "/v1/stores", {
      headers: { "x-internal-token": "wrong" },
    });
    expect(wrong.status).toBe(401);

    const internalHeaders = { "x-internal-token": INTERNAL_TOKEN };
    const createRes = await request(baseUrl, "/v1/stores", {
      method: "POST",
      headers: { ...internalHeaders, "content-type": "application/json", "idempotency-key": "store-k1" },
      body: JSON.stringify({
        name: "Store Cloud 1",
        platform: "shein-us-marketplace",
        platformStoreId: "1001",
      }),
    });
    expect(createRes.status).toBe(201);
    const { storeId } = (await createRes.json()) as { storeId: string };

    // Sync Ziniao store cache as local store-worker would do
    const db = await openAsyncServiceDatabase(storeServiceDefinition, { dataDir });
    try {
      await syncZiniaoStoreCache(
        db,
        [{ externalStoreId: "z-1", name: "Ziniao Store 1" }],
        new Date("2026-12-23T00:00:00Z"),
      );
    } finally {
      await db.close();
    }

    const browserRes = await request(baseUrl, "/v1/browser-settings", { headers: internalHeaders });
    expect(browserRes.status).toBe(200);

    const ziniaoRes = await request(baseUrl, "/v1/browser-providers/ziniao/stores", { headers: internalHeaders });
    expect(ziniaoRes.status).toBe(200);
    expect(await ziniaoRes.json()).toEqual({
      items: [{ externalStoreId: "z-1", name: "Ziniao Store 1" }],
    });

    const bindRes = await request(baseUrl, `/v1/stores/${storeId}/browser-bindings/ziniao`, {
      method: "PUT",
      headers: { ...internalHeaders, "content-type": "application/json" },
      body: JSON.stringify({ externalStoreId: "z-1" }),
    });
    expect(bindRes.status).toBe(200);

    const switchRes = await request(baseUrl, "/v1/browser-settings", {
      method: "PUT",
      headers: { ...internalHeaders, "content-type": "application/json" },
      body: JSON.stringify({ activeProvider: "ziniao" }),
    });
    expect(switchRes.status).toBe(200);

    const connectRes = await request(baseUrl, `/v1/stores/${storeId}/connect`, {
      method: "POST",
      headers: internalHeaders,
    });
    expect(connectRes.status).toBe(202);
    expect(await connectRes.json()).toMatchObject({
      queued: true,
      storeId,
      requiredCapabilities: ["ziniao"],
    });

    const marketRes = await request(baseUrl, `/v1/stores/${storeId}/market-analysis/keywords`, {
      method: "POST",
      headers: { ...internalHeaders, "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(marketRes.status).toBe(202);

    const publishingPageRes = await request(baseUrl, `/v1/stores/${storeId}/publishing-page`, {
      method: "POST",
      headers: { ...internalHeaders, "content-type": "application/json" },
      body: JSON.stringify({ title: "Shoes" }),
    });
    expect(publishingPageRes.status).toBe(501);
    expect((await publishingPageRes.json() as { code: string }).code).toBe("local_execution_required");

    // Local worker consumes queued store jobs
    const fakeAdapter = createFakeAdapter();
    const workerDb = await openAsyncServiceDatabase(storeServiceDefinition, { dataDir });
    try {
      const lanes = createStoreLaneQueue();
      while (
        await processCloudStoreJobs(workerDb, {
          dataDir,
          providerAdapters: { ziniao: { "shein-us-marketplace": fakeAdapter } },
          lanes,
          now: () => new Date("2026-12-23T01:00:00Z"),
          workerId: "mac-store-worker-01",
          capabilities: ["ziniao"],
        })
      ) {
        // drain queue
      }
      expect(fakeAdapter.connect).toHaveBeenCalledTimes(1);
      expect(fakeAdapter.fetchSheinMarketKeywords).toHaveBeenCalledTimes(1);
      const completed = await listPersistedJobs(workerDb, { status: "completed" });
      expect(completed).toHaveLength(2);
    } finally {
      await workerDb.close();
    }

    // Recovery poller is a no-op in cloud HTTP service
    expect(await service.tickRecoveries()).toBe(false);
  });

  test("local mode serves browser routes and returns 501 for cloud routes when cloudStoreServiceUrl is unset", async () => {
    const adapter = createFakeAdapter();
    const { baseUrl, service } = await startModeService({
      mode: "local",
      adapter,
    });

    const settingsRes = await request(baseUrl, "/v1/browser-settings");
    expect(settingsRes.status).toBe(200);

    const quotasRes = await request(baseUrl, "/v1/stores/publish-quotas");
    expect(quotasRes.status).toBe(501);
    const quotasBody = await quotasRes.json() as { code: string };
    expect(quotasBody.code).toBe("cloud_execution_required");

    // OpenAPI document omits cloud-only routes
    const doc = await (await request(baseUrl, "/v1/openapi.json")).json() as {
      paths: Record<string, unknown>;
    };
    expect(doc.paths["/v1/browser-settings"]).toBeDefined();
    expect(doc.paths["/v1/stores/publish-quotas"]).toBeUndefined();

    // Quota sync is a no-op in local mode
    expect(await service.tickPublishQuotas()).toBe(0);
  });

  test("local mode forwards pure cloud routes to cloudStoreServiceUrl with X-Internal-Token", async () => {
    const cloud = await startModeService({
      mode: "cloud",
      internalApiToken: INTERNAL_TOKEN,
      sheinOpenApi: createFakeOpenApi(),
    });
    const local = await startModeService({
      mode: "local",
      internalApiToken: INTERNAL_TOKEN,
      cloudStoreServiceUrl: cloud.baseUrl,
      adapter: createFakeAdapter(),
    });

    // Forwarded request succeeds against cloud store-service
    const quotasRes = await request(local.baseUrl, "/v1/stores/publish-quotas", {
      headers: { "x-internal-token": INTERNAL_TOKEN },
    });
    expect(quotasRes.status).toBe(200);
    expect(await quotasRes.json()).toEqual({ items: [] });
  });
});
