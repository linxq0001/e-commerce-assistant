import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createApiApp } from "../../../src/app.js";
import type { SheinOpenApiClient } from "../../../src/modules/store/openapi/types.js";
import { createIsolatedTestDatabase } from "../../helpers/test-db.js";

function createMockSheinOpenApi(): SheinOpenApiClient {
  return {
    env: "prod",
    baseUrl: "https://openapi.sheincorp.com",
    authorizeBaseUrl: "https://openapi-sem.sheincorp.com",
    buildAuthorizeUrl: ({ redirectUrl, state }) =>
      `https://openapi-sem.sheincorp.com/#/empower?redirect=${encodeURIComponent(redirectUrl)}&state=${encodeURIComponent(state)}`,
    exchangeTempToken: vi.fn(async (tempToken: string) => ({
      openKeyId: `ok-${tempToken}`,
      secretKey: "decrypted-secret",
      supplierId: "sup-1",
      rawInfo: { tempToken },
    })),
    getBusinessApi: (async () => ({})) as SheinOpenApiClient["getBusinessApi"],
    postBusinessApi: (async () => ({})) as SheinOpenApiClient["postBusinessApi"],
    queryStoreInfo: vi.fn(async () => ({ storeName: "鞋05" })),
    queryPublishQuota: vi.fn(async () => ({
      isControlled: true,
      totalQuota: 50,
      availableQuota: 42,
      usedCount: 8,
    })),
    listWarehouses: vi.fn(async () => [
      { warehouseCode: "WH-JFK", warehouseName: "零界限-美东JFK", saleCountryList: ["US"] },
    ]),
    readCategories: vi.fn(async () => ({
      parserVersion: "1",
      categories: [{ id: "101", label: "Women Sandals", leaf: true }],
    })),
    suggestCategories: vi.fn(async () => [{ categoryId: "101", order: 1 }]),
    readRules: vi.fn(async () => ({
      parserVersion: "1",
      categories: [{ id: "101", label: "Women Sandals" }],
      fields: [],
    })),
    listOnlineProducts: vi.fn(async () => ({
      expectedCount: 1,
      scannedAt: "2026-10-06T00:00:00.000Z",
      items: [{ spu: "SPU-1", itemCode: "ITEM-1" }],
    })),
    readOnlineProduct: vi.fn(async (_creds, input: { spu: string; itemCode: string }) => ({
      spu: input.spu,
      itemCode: input.itemCode,
      productStatus: "online" as const,
      sizes: ["CN32", "CN37"],
      colors: [],
    })),
    readOnlineProductCatalog: vi.fn(async () => ({
      scannedAt: "2026-10-06T00:00:00.000Z",
      expectedSpuCount: 1,
      scannedSpuCount: 1,
      failedSpuCount: 0,
      items: [],
    })),
    submitCn46Backfill: vi.fn(async () => ({ state: "reviewing" as const, reason: "ok" })),
    updateSpuTitle: vi.fn(async () => ({ status: "submitted" as const })),
    readOrders: vi.fn(async () => ({
      items: [
        {
          lineId: "L1",
          orderNumber: "ORD-1",
          orderStatus: "待发货",
          orderCreatedAt: "2026-10-01T10:00:00.000Z",
          updatedAt: "2026-10-01T10:00:00.000Z",
          requiredAt: "2026-10-03T10:00:00.000Z",
          productName: "Sandals",
          productCode: "ITEM-1",
          spec: "Black-CN38",
          sheinSku: "SSKU-1",
          skc: "SKC-1",
          productId: "P-1",
          trackingNumber: "TRK-1",
          packageCode: "PKG-1",
          currency: "USD",
          expectedIncome: 20,
          consumptionTaxCny: 0,
          fulfillmentServiceFeeCny: 5,
          stockMark: "",
          state: "CA",
          city: "LA",
        },
      ],
    })),
    readReturns: vi.fn(async () => ({ items: [] })),
    queryDocumentState: vi.fn(async () => []),
    syncPublicationStatus: vi.fn(async () => ({ state: "platform_processing" as const })),
    queryDiscussList: vi.fn(async () => ({ count: 0, items: [] })),
    processDiscuss: vi.fn(async () => ({ successCount: 0, failCount: 0 })),
    updateCost: vi.fn(async () => undefined),
    changeInventoryV2: vi.fn(async () => undefined),
    modifySkcShelf: vi.fn(async () => ({
      successCount: 0,
      failureCount: 0,
      totalCount: 0,
      failureResults: [],
    })),
    observeFirstListing: vi.fn(async () => null),
    applyFirstListing: vi.fn(async () => "submitted" as const),
    uploadPic: vi.fn(async () => ({ imageUrl: "https://img.ltwebstatic.com/uploaded.jpg" })),
    transformPic: vi.fn(async () => ({ imageUrl: "https://img.ltwebstatic.com/transformed.jpg" })),
    queryPublishFillInStandard: vi.fn(async () => ({
      fillInStandardList: [],
      pictureConfigList: [],
      raw: {},
    })),
    publishOrEdit: vi.fn(async () => ({ spuName: "SPU-1", skcList: [], raw: {} })),
    runPublicationStep: vi.fn(async () => ({ state: "verified" as const, verified: true as const })),
    stagePublicationForm: vi.fn(async () => ({ state: "verified" as const, verified: true as const })),
    submitStagedPublication: vi.fn(async () => ({ state: "platform_processing" as const })),
    hasStagedPublication: vi.fn(() => false),
  };
}

describe("store Hono module & in-process ports", () => {
  let mediaDir = "";
  let dbHandle: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;

  beforeAll(async () => {
    mediaDir = await mkdtemp(join(tmpdir(), "eca-store-media-"));
    dbHandle = await createIsolatedTestDatabase("eca_store_test");
  });

  afterAll(async () => {
    await dbHandle?.cleanup();
    if (mediaDir) {
      await rm(mediaDir, { recursive: true, force: true });
    }
  });

  test("store CRUD, proxy conflict, Ziniao binding, OpenAPI quotas, and browser jobs", async () => {
    const sheinOpenApi = createMockSheinOpenApi();
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      sheinOpenApi,
      now: () => new Date("2026-10-06T08:00:00.000Z"),
    });

    // 1. Create stores with idempotency & proxy uniqueness
    const createRes = await app.request("/api/stores", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "idem-store-5",
      },
      body: JSON.stringify({
        storeId: "store-05",
        name: "鞋05",
        platform: "shein-us-marketplace",
        platformStoreId: "10005",
        proxyUrl: "http://127.0.0.1:7905",
      }),
    });
    expect(createRes.status).toBe(201);
    expect(await createRes.json()).toEqual({ storeId: "store-05", idempotent: false });

    const replayRes = await app.request("/api/stores", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "idem-store-5",
      },
      body: JSON.stringify({
        storeId: "store-05",
        name: "鞋05",
        platform: "shein-us-marketplace",
        platformStoreId: "10005",
        proxyUrl: "http://127.0.0.1:7905",
      }),
    });
    expect(replayRes.status).toBe(200);
    expect(await replayRes.json()).toEqual({ storeId: "store-05", idempotent: true });

    const proxyConflictRes = await app.request("/api/stores", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "idem-store-4",
      },
      body: JSON.stringify({
        storeId: "store-04",
        name: "鞋04",
        platform: "shein-us-marketplace",
        platformStoreId: "10004",
        proxyUrl: "http://127.0.0.1:7905",
      }),
    });
    expect(proxyConflictRes.status).toBe(409);

    // 2. Enqueue browser job under default cloak provider
    const connectCloakRes = await app.request("/api/stores/store-05/connect", { method: "POST" });
    expect(connectCloakRes.status).toBe(202);
    const cloakJobBody = (await connectCloakRes.json()) as {
      queued: boolean;
      jobId: string;
      capability: string;
    };
    expect(cloakJobBody).toMatchObject({ queued: true, capability: "cloak" });

    // 3. Sync Ziniao cache, bind store, switch provider to ziniao, enqueue market analysis
    const syncCacheRes = await app.request("/api/browser-providers/ziniao/stores", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        items: [{ externalStoreId: "ziniao-5", name: "紫鸟-鞋05" }],
      }),
    });
    expect(syncCacheRes.status).toBe(200);

    const bindRes = await app.request("/api/stores/store-05/browser-bindings/ziniao", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ externalStoreId: "ziniao-5" }),
    });
    expect(bindRes.status).toBe(200);

    const switchRes = await app.request("/api/browser-settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ activeProvider: "ziniao" }),
    });
    expect(switchRes.status).toBe(200);
    expect(await switchRes.json()).toMatchObject({ activeProvider: "ziniao" });

    const marketRes = await app.request("/api/stores/store-05/market-analysis/keywords", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ category: "women_shoes", site: "US", limit: 50 }),
    });
    expect(marketRes.status).toBe(202);
    expect(await marketRes.json()).toMatchObject({ queued: true, capability: "ziniao" });

    // 4. OpenAPI authorization + exchange + quota + callback exemption
    const authUrlRes = await app.request(
      "/api/stores/store-05/openapi/authorize-url?redirectUrl=https%3A%2F%2Fapp.example.com%2Fcb",
    );
    expect(authUrlRes.status).toBe(200);
    expect(await authUrlRes.json()).toMatchObject({ storeId: "store-05", environment: "prod" });

    const exchangeRes = await app.request("/api/stores/store-05/openapi/exchange-token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tempToken: "temp-xyz" }),
    });
    expect(exchangeRes.status).toBe(200);
    expect(await exchangeRes.json()).toMatchObject({
      storeId: "store-05",
      authorized: true,
      openKeyId: "ok-temp-xyz",
    });

    const quotasRes = await app.request("/api/stores/publish-quotas");
    expect(quotasRes.status).toBe(200);
    expect(await quotasRes.json()).toMatchObject({
      items: [{ storeId: "store-05", status: "ok", availableQuota: 42, usedCount: 8 }],
    });

    const consumeRes = await app.request("/api/stores/store-05/publish-quota/consume", {
      method: "POST",
    });
    expect(consumeRes.status).toBe(200);
    expect(await consumeRes.json()).toMatchObject({
      storeId: "store-05",
      quota: { remainingCount: 41, usedCount: 9 },
    });

    // 5. Verify in-process ports wired into maintenance & settlement without overrides
    const maintRes = await app.request("/api/maintenance/cn46-backfills", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "maint-inprocess-1",
      },
      body: JSON.stringify({ storeNames: ["鞋05"] }),
    });
    expect(maintRes.status).toBe(202);
    const maintBody = (await maintRes.json()) as {
      task: { stores: Array<{ storeId: string }> };
    };
    expect(maintBody.task.stores[0]?.storeId).toBe("store-05");

    const settlementSyncRes = await app.request("/api/settlement/order-sync-runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeId: "store-05" }),
    });
    expect(settlementSyncRes.status).toBe(202);
    const syncBody = (await settlementSyncRes.json()) as { runId: string };
    expect(syncBody.runId).toBeTruthy();

    // Let background maintenance & order-sync microtasks finish cleanly against mocked sheinOpenApi
    await new Promise((resolve) => setTimeout(resolve, 100));

    // 6. Verify OpenAPI callback path works without control-plane auth header even when token is configured
    const authedApp = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      sheinOpenApi,
      controlPlaneToken: "super-secret-token",
    });
    const deniedStores = await authedApp.request("/api/stores");
    expect(deniedStores.status).toBe(401);

    const callbackRes = await authedApp.request(
      "/api/openapi/shein/callback?tempToken=cb-tok&state=store%3Astore-05",
    );
    expect(callbackRes.status).toBe(200);
    expect(await callbackRes.json()).toMatchObject({
      storeId: "store-05",
      openKeyId: "ok-cb-tok",
    });
  });
});
