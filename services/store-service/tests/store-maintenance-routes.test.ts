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

async function startService(ziniao: StoreAdapter) {
  const dataDir = await mkdtemp(join(tmpdir(), "store-maintenance-routes-"));
  const service = createStoreService({
    dataDir,
    token: "store-secret",
    adapters: { "shein-us-marketplace": adapter() },
    providerAdapters: { ziniao: { "shein-us-marketplace": ziniao } },
    recoveryIntervalMs: 0,
  });
  const baseUrl = await listen(service.server);
  resources.push({ close: async () => {
    await close(service.server);
    service.close();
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
