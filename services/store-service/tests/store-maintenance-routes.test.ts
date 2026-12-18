import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import type { Cn46BackfillPlan, StoreAdapter } from "../src/store-browser.js";
import { createStoreService } from "../src/service.js";

const resources: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("store maintenance routes", () => {
  test("已授权店铺不需要浏览器登录，人工复核走 API，撤销凭据后不切到浏览器提交", async () => {
    const browser = vi.fn();
    const runPublicationStep = vi.fn(async () => ({ state: "verified", verified: true }));
    const { baseUrl, storeId } = await startService(adapter({ runPublicationStep: browser }), {
      env: "prod", runPublicationStep,
    } as unknown as import("../src/shein-openapi.js").SheinOpenApiClient);
    const path = `/v1/stores/${storeId}`;
    const saved = await request(baseUrl, path + "/openapi/credentials", {
      method: "PUT", body: JSON.stringify({ openKeyId: "test", secretKey: "secret" }),
    });
    expect(saved.status).toBe(200);
    expect(await (await request(baseUrl, path + "/connection-recovery")).json()).toMatchObject({ openApiReady: true });
    const step = (name: string) => request(baseUrl, path + "/publication-steps/" + name, {
      method: "POST", body: JSON.stringify({
        submissionMode: "manual", openApiTarget: "openapi:test", categoryId: "123",
        attemptId: "attempt", revisionId: "rev", productCode: "item", content: {},
      }),
    });
    expect((await step("manual_review")).status).toBe(200);
    expect(runPublicationStep).toHaveBeenCalledOnce();
    await request(baseUrl, path + "/openapi/credentials", { method: "DELETE" });
    expect((await step("automatic_submission")).status).toBe(409);
    expect(browser).not.toHaveBeenCalled();
  });

  test("已授权店铺直接通过 API 复色、改价、写库存，不打开浏览器取消上架计划", async () => {
    const browser = vi.fn();
    const applyFirstListing = vi.fn(async () => "submitted");
    const observeFirstListing = vi.fn(async () => ({ spu: "SPU", pricesVerified: true, pendingListing: true, automaticShelf: true }));
    const { baseUrl, storeId } = await startService(adapter({ applyFirstListing: browser, observeFirstListing: browser }), {
      env: "prod", applyFirstListing, observeFirstListing,
    } as unknown as import("../src/shein-openapi.js").SheinOpenApiClient);
    const path = `/v1/stores/${storeId}`;
    await request(baseUrl, path + "/openapi/credentials", {
      method: "PUT", body: JSON.stringify({ openKeyId: "test", secretKey: "secret" }),
    });
    const target = {
      spu: "SPU", productCode: "ITEM", submittedAt: "2026-12-11T00:00:00Z", warehouse: "零界限-美东JFK",
      skus: [{ storeSku: "SKU", priceCents: 1999, inventory: 100, size: 38, color: "黑色" }],
      pads: [], galleries: [],
    };
    const apply = async (action: string) => (await request(baseUrl, path + "/first-listing", {
      method: "POST", body: JSON.stringify({ action, target }),
    })).json();
    for (const action of ["recolor", "price", "stock"]) {
      expect(await apply(action)).toEqual({ state: "submitted" });
    }
    expect(await (await request(baseUrl, path + "/first-listing", {
      method: "POST", body: JSON.stringify({ target }),
    })).json()).toMatchObject({ automaticShelf: true });
    expect((await request(baseUrl, path + "/first-listing", {
      method: "POST", body: JSON.stringify({ action: "stock", target: { ...target, openApiTarget: "openapi:other" } }),
    })).status).toBe(409);
    expect(applyFirstListing).toHaveBeenCalledTimes(3);
    expect(browser).not.toHaveBeenCalled();
  });

  test("reads paged orders and returns through the active store lane", async () => {
    const readOrders = vi.fn(async () => ({
      items: [{
        lineId: "L-1", orderNumber: "SO-1", orderStatus: "待处理",
        orderCreatedAt: "2026-11-20T00:00:00.000Z", updatedAt: "2026-11-21T00:00:00.000Z",
        requiredAt: "", productName: "Boots", productCode: "1001", spec: "Black-CN38",
        sheinSku: "SKU-1", skc: "SKC-1", productId: "P-1", trackingNumber: "", packageCode: "",
        currency: "USD", expectedIncome: 20, consumptionTaxCny: 0, fulfillmentServiceFeeCny: 0,
        stockMark: "", state: "", city: "",
      }], nextCursor: "2",
    }));
    const readReturns = vi.fn(async () => ({
      items: [{
        returnId: "R-1", returnNumber: "R-1", orderNumber: "SO-1", status: "运输中", reason: "尺码",
        createdAt: "2026-11-20T00:00:00.000Z", updatedAt: "2026-11-21T00:00:00.000Z",
        completedAt: "", currency: "USD", refundAmount: 20, carrier: "USPS", trackingNumber: "RET-1", items: [],
      }],
    }));
    const { baseUrl, storeId } = await startService(adapter({ readOrders, readReturns }));
    const body = JSON.stringify({
      from: "2026-08-24T00:00:00.000Z",
      to: "2026-11-22T00:00:00.000Z",
      cursor: "1",
    });

    const orders = await request(baseUrl, `/v1/stores/${storeId}/commerce/orders`, { method: "POST", body });
    const returns = await request(baseUrl, `/v1/stores/${storeId}/commerce/returns`, { method: "POST", body });

    expect(orders.status).toBe(200);
    expect(await orders.json()).toMatchObject({ items: [{ orderNumber: "SO-1" }], nextCursor: "2" });
    expect(returns.status).toBe(200);
    expect(await returns.json()).toMatchObject({ items: [{ returnNumber: "R-1" }] });
    expect(readOrders).toHaveBeenCalledWith(expect.objectContaining({
      storeId, externalStoreId: "zn-1", visible: false, cursor: "1",
    }));
    expect(readReturns).toHaveBeenCalledWith(expect.objectContaining({ storeId, externalStoreId: "zn-1" }));
  });

  test("lists, reads, and submits online products through the bound store lane", async () => {
    let active = 0;
    let maximumActive = 0;
    const listOnlineProducts = vi.fn(async () => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active -= 1;
      return {
        expectedCount: 1,
        scannedAt: "2026-10-06T02:00:00.000Z",
        items: [{ spu: "SPU-1", itemCode: "ITEM-1" }],
      };
    });
    const readOnlineProduct = vi.fn(async () => ({
      spu: "SPU-1",
      itemCode: "ITEM-1",
      productStatus: "online" as const,
      sizes: ["CN32"],
      colors: [],
    }));
    const submitCn46Backfill = vi.fn(async () => ({
      state: "reviewing" as const,
      reason: "提交成功，等待审核中",
    }));
    const ziniao = adapter({ listOnlineProducts, readOnlineProduct, submitCn46Backfill });
    const { baseUrl, storeId } = await startService(ziniao);

    const [firstList, secondList] = await Promise.all([
      request(baseUrl, `/v1/stores/${storeId}/maintenance/online-products`, { method: "POST" }),
      request(baseUrl, `/v1/stores/${storeId}/maintenance/online-products`, { method: "POST" }),
    ]);
    expect(firstList.status).toBe(200);
    expect(secondList.status).toBe(200);
    expect(maximumActive).toBe(1);
    expect(listOnlineProducts).toHaveBeenCalledWith(expect.objectContaining({
      storeId,
      externalStoreId: "zn-1",
      visible: true,
    }));

    const detail = await request(
      baseUrl,
      `/v1/stores/${storeId}/maintenance/online-products/SPU-1`,
      { method: "POST", body: JSON.stringify({ itemCode: "ITEM-1" }) },
    );
    expect(detail.status).toBe(200);
    expect(readOnlineProduct).toHaveBeenCalledWith(expect.objectContaining({
      storeId,
      externalStoreId: "zn-1",
      visible: true,
      spu: "SPU-1",
      itemCode: "ITEM-1",
    }));

    const plan = backfillPlan();
    const submitted = await request(
      baseUrl,
      `/v1/stores/${storeId}/maintenance/online-products/SPU-1/cn46`,
      { method: "POST", body: JSON.stringify(plan) },
    );
    expect(submitted.status).toBe(200);
    expect(await submitted.json()).toEqual({ state: "reviewing", reason: "提交成功，等待审核中" });
    expect(submitCn46Backfill).toHaveBeenCalledWith(expect.objectContaining({
      visible: true,
      plan,
    }));
  });

  test("rejects a maintenance plan whose product identity does not match the route", async () => {
    const ziniao = adapter({
      submitCn46Backfill: vi.fn(async () => ({ state: "succeeded" as const })),
    });
    const { baseUrl, storeId } = await startService(ziniao);
    const response = await request(
      baseUrl,
      `/v1/stores/${storeId}/maintenance/online-products/OTHER-SPU/cn46`,
      { method: "POST", body: JSON.stringify(backfillPlan()) },
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "invalid_request" });
    expect(ziniao.submitCn46Backfill).not.toHaveBeenCalled();
  });
});

function adapter(overrides: Partial<StoreAdapter> = {}): StoreAdapter {
  return {
    connect: vi.fn(async () => "connected" as const),
    openPublishingPage: vi.fn(async () => ({ verified: true })),
    listExternalStores: vi.fn(async () => [{ externalStoreId: "zn-1", name: "鞋05" }]),
    ...overrides,
  };
}

function backfillPlan(): Cn46BackfillPlan {
  return {
    spu: "SPU-1",
    itemCode: "ITEM-1",
    sourceSize: "CN32",
    targetSize: "CN46",
    colors: [{
      color: "黑色",
      skc: "SKC-1",
      price: "18.20",
      package: {
        weightGrams: 420,
        dimensionsCm: { length: 30, width: 18, height: 11 },
        unit: "cm",
      },
      warehouse: { name: "西仓", inventory: 1 },
    }],
  };
}

async function startService(ziniao: StoreAdapter, sheinOpenApi?: import("../src/shein-openapi.js").SheinOpenApiClient) {
  const dataDir = await mkdtemp(join(tmpdir(), "store-maintenance-routes-"));
  const service = await createStoreService({
    dataDir,
    token: "store-secret",
    ...(sheinOpenApi ? { sheinOpenApi } : {}),
    adapters: { "shein-us-marketplace": adapter() },
    providerAdapters: { ziniao: { "shein-us-marketplace": ziniao } },
    recoveryIntervalMs: 0,
  });
  const baseUrl = await listen(service.server);
  resources.push({ close: async () => {
    await close(service.server);
    await service.close();
    await rm(dataDir, { recursive: true, force: true });
  } });

  const created = await request(baseUrl, "/v1/stores", {
    method: "POST",
    headers: { "idempotency-key": "store-05" },
    body: JSON.stringify({
      name: "鞋05",
      platform: "shein-us-marketplace",
      platformStoreId: "GS10005",
    }),
  });
  const { storeId } = await created.json() as { storeId: string };
  await request(baseUrl, `/v1/stores/${storeId}/browser-bindings/ziniao`, {
    method: "PUT",
    body: JSON.stringify({ externalStoreId: "zn-1" }),
  });
  await request(baseUrl, "/v1/browser-settings", {
    method: "PUT",
    body: JSON.stringify({ activeProvider: "ziniao" }),
  });
  return { baseUrl, storeId };
}

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      authorization: "Bearer store-secret",
      "content-type": "application/json",
      ...init?.headers,
    },
  });
}
