import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FirstListingTarget } from "@commerce/contracts";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createApiApp } from "../../../src/app.js";
import { createSchemaDatabase } from "../../../src/db/schema-db.js";
import { createInProcessPublishingStorePort } from "../../../src/modules/publishing/ports.js";
import type { SheinOpenApiClient } from "../../../src/modules/store/openapi/types.js";
import { saveStoreOpenApiCredentials } from "../../../src/modules/store/stores.js";
import { createIsolatedTestDatabase } from "../../helpers/test-db.js";

function createMockSheinOpenApi(): SheinOpenApiClient {
  return {
    env: "prod",
    baseUrl: "https://openapi.sheincorp.com",
    authorizeBaseUrl: "https://openapi-sem.sheincorp.com",
    buildAuthorizeUrl: ({ redirectUrl, state }: { redirectUrl: string; state: string }) =>
      `https://openapi-sem.sheincorp.com/#/empower?redirect=${encodeURIComponent(redirectUrl)}&state=${encodeURIComponent(state)}`,
    exchangeTempToken: vi.fn(),
    getBusinessApi: vi.fn(),
    postBusinessApi: vi.fn(),
    queryStoreInfo: vi.fn(),
    queryPublishQuota: vi.fn(),
    listWarehouses: vi.fn(async () => [
      { warehouseCode: "WH-JFK", warehouseName: "零界限-美东JFK", saleCountryList: ["US"] },
    ]),
    readCategories: vi.fn(),
    suggestCategories: vi.fn(),
    readRules: vi.fn(),
    listOnlineProducts: vi.fn(),
    readOnlineProduct: vi.fn(),
    submitCn46Backfill: vi.fn(),
    readOrders: vi.fn(),
    readReturns: vi.fn(),
    queryDocumentState: vi.fn(),
    syncPublicationStatus: vi.fn(),
    queryDiscussList: vi.fn(),
    processDiscuss: vi.fn(),
    updateCost: vi.fn(),
    changeInventoryV2: vi.fn(),
    modifySkcShelf: vi.fn(),
    observeFirstListing: vi.fn(async () => null),
    applyFirstListing: vi.fn(async () => "submitted" as const),
    uploadPic: vi.fn(),
    transformPic: vi.fn(),
    queryPublishFillInStandard: vi.fn(),
    publishOrEdit: vi.fn(),
    runPublicationStep: vi.fn(),
    stagePublicationForm: vi.fn(),
    submitStagedPublication: vi.fn(),
    hasStagedPublication: vi.fn(() => false),
  } as unknown as SheinOpenApiClient;
}

const sampleTarget: FirstListingTarget = {
  openApiTarget: "openapi:ok-test-1",
  productCode: "PROD-123",
  submittedAt: "2026-12-24T00:00:00.000Z",
  warehouse: "零界限-美东JFK",
  skus: [],
  pads: [],
  galleries: [],
};

describe("publishing storePort first-listing wiring", () => {
  let rootDir = "";
  let mediaDir = "";
  let publishingDataDir = "";
  let dbHandle: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;

  beforeAll(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "eca-first-listing-port-"));
    mediaDir = join(rootDir, "collection-media");
    publishingDataDir = join(rootDir, "publishing-data");
    dbHandle = await createIsolatedTestDatabase("eca_first_listing_port_test");
  });

  afterAll(async () => {
    await dbHandle?.cleanup();
    if (rootDir) await rm(rootDir, { recursive: true, force: true });
  });

  test("omits observeFirstListing and applyFirstListing when sheinOpenApi is not configured", () => {
    const storeDb = createSchemaDatabase(dbHandle.ctx.pool, "store");
    const port = createInProcessPublishingStorePort({
      storeDb,
      appDb: dbHandle.ctx.db,
      now: () => new Date("2026-12-25T10:00:00.000Z"),
    });
    expect(port.observeFirstListing).toBeUndefined();
    expect(port.applyFirstListing).toBeUndefined();
  });

  test("delegates observeFirstListing/applyFirstListing, rejects mismatched openApiTarget, and serves scan route", async () => {
    const now = new Date("2026-12-25T10:00:00.000Z");
    const sheinOpenApi = createMockSheinOpenApi();
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      publishingDataDir,
      sheinOpenApi,
      now: () => now,
    });

    const createStoreRes = await app.request("/api/publishing/target-stores", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "fl-port-store-1",
      },
      body: JSON.stringify({
        name: "US First Listing Store",
        platform: "shein-us-marketplace",
        platformStoreId: "shein-fl-001",
      }),
    });
    expect(createStoreRes.status).toBe(201);
    const { storeId } = (await createStoreRes.json()) as { storeId: string };

    const storeDb = createSchemaDatabase(dbHandle.ctx.pool, "store");
    await saveStoreOpenApiCredentials(
      storeDb,
      storeId,
      {
        environment: "prod",
        openKeyId: "ok-test-1",
        secretKey: "sec-test-1",
      },
      now,
    );

    const port = createInProcessPublishingStorePort({
      storeDb,
      appDb: dbHandle.ctx.db,
      sheinOpenApi,
      now: () => now,
    });
    expect(port.observeFirstListing).toBeDefined();
    expect(port.applyFirstListing).toBeDefined();

    await expect(port.observeFirstListing!(storeId, sampleTarget)).resolves.toBeNull();
    expect(sheinOpenApi.observeFirstListing).toHaveBeenCalledWith(
      expect.objectContaining({ openKeyId: "ok-test-1", environment: "prod" }),
      sampleTarget,
    );

    await expect(port.applyFirstListing!(storeId, sampleTarget, "accept_quote", 1200)).resolves.toBe(
      "submitted",
    );
    expect(sheinOpenApi.applyFirstListing).toHaveBeenCalledWith(
      expect.objectContaining({ openKeyId: "ok-test-1", environment: "prod" }),
      sampleTarget,
      "accept_quote",
      1200,
    );

    await expect(
      port.observeFirstListing!(storeId, { ...sampleTarget, openApiTarget: "openapi:other-key" }),
    ).rejects.toMatchObject({
      code: "store_identity_mismatch",
      status: 409,
    });

    // Enable first-listing on the store and verify the scan route no longer returns first_listing_browser_unavailable
    const enableRes = await app.request(`/api/publishing/stores/${storeId}/first-listing`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    expect(enableRes.status).toBe(200);

    const scanRes = await app.request(`/api/publishing/stores/${storeId}/first-listing/scan`, {
      method: "POST",
    });
    expect(scanRes.status).toBe(200);
    expect(await scanRes.json()).toEqual({ checked: 0 });
  });
});
