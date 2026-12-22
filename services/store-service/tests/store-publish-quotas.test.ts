import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import { createStoreService } from "../src/service.js";
import { createSheinOpenApiClient } from "../src/shein-openapi.js";
import type { StoreAdapter } from "../src/store-browser.js";
import { StoreRequestError } from "../src/stores.js";

const resources: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("store publish quota cache and optimistic deduction", () => {
  test("caches publish quotas for 15 minutes, supports manual refresh, invalidates across days, deducts on submit, and corrects on quota error", async () => {
    let clock = Date.parse("2026-12-19T10:00:00.000Z"); // UTC+8 = 2026-12-19 18:00
    let liveQuota = { isControlled: true, totalQuota: 100, availableQuota: 10, usedCount: 90 };
    let quotaCalls = 0;
    let shouldRejectQuota = false;

    const baseClient = createSheinOpenApiClient({
      env: "prod",
      baseUrl: "https://openapi.sheincorp.com",
      authorizeBaseUrl: "https://openapi.sheincorp.com",
      appId: "app-1",
      appSecret: "secret-1",
    });
    const sheinOpenApi = {
      ...baseClient,
      queryPublishQuota: vi.fn(async () => {
        quotaCalls += 1;
        return { ...liveQuota };
      }),
      runPublicationStep: vi.fn(async () => {
        if (shouldRejectQuota) {
          throw new StoreRequestError("shein_openapi_rejected", "发布额度已满，超过当日上限", 409);
        }
        return {
          state: "platform_processing" as const,
          verified: true as const,
          platformProductId: "SPU-QUOTA-1",
        };
      }),
    };

    const dataDir = await mkdtemp(join(tmpdir(), "store-quota-"));
    const adapter: StoreAdapter = {
      connect: vi.fn(async () => "connected" as const),
      openPublishingPage: vi.fn(async () => ({ verified: true })),
    };
    const service = await createStoreService({
      dataDir,
      token: "store-secret",
      adapters: { "shein-us-marketplace": adapter },
      sheinOpenApi,
      now: () => new Date(clock),
      recoveryIntervalMs: 0,
      quotaSyncIntervalMs: 0,
    });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await close(service.server);
        await service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const createRes = await request(baseUrl, "/v1/stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "store-q-1" },
      body: JSON.stringify({ name: "女鞋额度测试店", platform: "shein-us-marketplace", platformStoreId: "GS-Q-1" }),
    });
    const { storeId } = await createRes.json() as { storeId: string };
    await request(baseUrl, `/v1/stores/${storeId}/connection-status`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "connected" }),
    });
    await request(baseUrl, `/v1/stores/${storeId}/openapi/credentials`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ openKeyId: "ok-q-1", secretKey: "sk-q-1", environment: "prod" }),
    });

    // 1. 首次查询命中源接口并写入缓存
    const first = await (await request(baseUrl, `/v1/stores/publish-quotas?storeId=${storeId}`)).json() as { items: Array<Record<string, unknown>> };
    expect(quotaCalls).toBe(1);
    expect(first.items[0]).toMatchObject({
      storeId,
      status: "ok",
      availableQuota: 10,
      usedCount: 90,
      limitCount: 100,
      remainingCount: 10,
      quotaDate: "2026-12-19",
      cached: false,
    });

    // 2. 10 分钟内再次查询直接命中缓存，不回源
    clock += 10 * 60_000;
    const second = await (await request(baseUrl, `/v1/stores/publish-quotas?storeId=${storeId}`)).json() as { items: Array<Record<string, unknown>> };
    expect(quotaCalls).toBe(1);
    expect(second.items[0]).toMatchObject({
      storeId,
      availableQuota: 10,
      usedCount: 90,
      cached: true,
    });

    // 3. 提交发布成功后触发写穿乐观扣减（usedCount + 1, remainingCount - 1）
    const submitRes = await request(baseUrl, `/v1/stores/${storeId}/publication-steps/automatic_submission`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        attemptId: "att-q-1",
        openApiTarget: "openapi:ok-q-1",
        categoryId: "8735",
        content: {},
        submissionMode: "automatic",
        revisionId: "rev-1",
        productCode: "SKU-Q-1",
      }),
    });
    expect(submitRes.status).toBe(200);
    const afterDeduct = await (await request(baseUrl, `/v1/stores/publish-quotas?storeId=${storeId}`)).json() as { items: Array<Record<string, unknown>> };
    expect(quotaCalls).toBe(1);
    expect(afterDeduct.items[0]).toMatchObject({
      availableQuota: 9,
      remainingCount: 9,
      usedCount: 91,
      cached: true,
    });

    // 4. 手动 refresh=1 强制回源刷新
    liveQuota = { isControlled: true, totalQuota: 100, availableQuota: 8, usedCount: 92 };
    const refreshed = await (await request(baseUrl, `/v1/stores/publish-quotas?storeId=${storeId}&refresh=1`)).json() as { items: Array<Record<string, unknown>> };
    expect(quotaCalls).toBe(2);
    expect(refreshed.items[0]).toMatchObject({ availableQuota: 8, usedCount: 92, cached: false });

    // 5. 调用 SHEIN 提交返回额度超限时，立即触发单店强制回源纠偏并回写缓存
    liveQuota = { isControlled: true, totalQuota: 100, availableQuota: 0, usedCount: 100 };
    shouldRejectQuota = true;
    const quotaFailRes = await request(baseUrl, `/v1/stores/${storeId}/publication-steps/automatic_submission`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        attemptId: "att-q-2",
        openApiTarget: "openapi:ok-q-1",
        categoryId: "8735",
        content: {},
        submissionMode: "automatic",
        revisionId: "rev-1",
        productCode: "SKU-Q-2",
      }),
    });
    expect(quotaFailRes.status).toBe(409);
    expect(quotaCalls).toBe(3);
    const corrected = await (await request(baseUrl, `/v1/stores/publish-quotas?storeId=${storeId}`)).json() as { items: Array<Record<string, unknown>> };
    expect(quotaCalls).toBe(3);
    expect(corrected.items[0]).toMatchObject({ availableQuota: 0, usedCount: 100, cached: true });

    // 6. 跨自然日（UTC+8 切换到 2026-12-20）自动失效并触发后台同步任务重拉
    clock = Date.parse("2026-12-19T16:05:00.000Z"); // UTC+8 = 2026-12-20 00:05
    liveQuota = { isControlled: true, totalQuota: 100, availableQuota: 100, usedCount: 0 };
    expect(await service.tickPublishQuotas()).toBe(1);
    expect(quotaCalls).toBe(4);
    const nextDay = await (await request(baseUrl, `/v1/stores/publish-quotas?storeId=${storeId}`)).json() as { items: Array<Record<string, unknown>> };
    expect(quotaCalls).toBe(4);
    expect(nextDay.items[0]).toMatchObject({
      availableQuota: 100,
      usedCount: 0,
      quotaDate: "2026-12-20",
      cached: true,
    });
  });
});

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: "Bearer store-secret", ...init?.headers },
  });
}
