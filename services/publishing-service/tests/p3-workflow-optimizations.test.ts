import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import { createPublishingService } from "../src/service.js";
import { createPublishingWorker } from "../src/worker-runtime.js";
import type { PublishingPlatformAdapter } from "../src/publishing-browser.js";
import type { DraftCopyAiBoundary } from "../src/draft-copy-ai.js";
import { startCollectionFixture } from "./collection-fixture.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((fn) => fn()));
});

function sheinAdapter() {
  const readRules = vi.fn(async () => ({
    parserVersion: "shein-women-shoes-ziniao-6",
    categories: [{ id: "1881", label: "Loafers" }],
    fields: [{ id: "brand", label: "品牌", control: "select" as const, required: true, options: ["no-brand"] }],
  }));
  const adapter: PublishingPlatformAdapter = {
    platform: "shein-us-marketplace",
    connect: vi.fn(async () => "connected" as const),
    readRules,
    fillAndVerify: vi.fn(async () => ({ verified: true as const })),
    submit: vi.fn(async () => ({ state: "platform_processing" as const })),
    syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
  };
  return { adapter, readRules };
}

function api(baseUrl: string, path: string, init: RequestInit = {}) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: "Bearer pub-secret", ...init.headers },
  });
}

describe("P3 publishing workflow optimizations", () => {
  test("keeps default SKU price 99 and prefills missing package weight from selection-service on claim", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "p3-selection-"));
    const collection = await startCollectionFixture((res) => cleanups.push(res.close));
    const selectionServer = createServer((req, res) => {
      if (req.url?.startsWith("/v1/product-selections")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          items: [{
            selectionId: "sel-1",
            input: { productCode: "1688-sel-1", weightKg: 0.42 },
            calculations: { suggestedSalePriceUsd: 24.5 },
            marketingPricing: { quoteUsd: 38.9 },
            collection: { sourceProductId: "sel-prod-1" },
          }],
        }));
        return;
      }
      res.writeHead(404).end();
    });
    const selectionBaseUrl = await listen(selectionServer);
    cleanups.push(() => close(selectionServer));

    const { adapter } = sheinAdapter();
    const service = await createPublishingService({
      dataDir,
      token: "pub-secret",
      adapters: { "aliexpress-global": { ...adapter, platform: "aliexpress-global" }, "shein-us-marketplace": adapter },
      collectionService: { baseUrl: collection.baseUrl, token: "collection-secret" },
      selectionService: { baseUrl: selectionBaseUrl, token: "sel-secret" },
    });
    const pubBaseUrl = await listen(service.server);
    cleanups.push(async () => {
      await close(service.server);
      await service.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const claim = await api(pubBaseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "p3-claim-1" },
      body: JSON.stringify({ sourceProductIds: ["sel-prod-1"], platform: "shein-us-marketplace" }),
    });
    expect(claim.status).toBe(201);
    const body = await claim.json() as {
      items: Array<{
        content: {
          skus: Array<{ price: { amount: string; confirmed: boolean } | null }>;
          package?: { weightGrams: number };
        };
      }>;
    };
    expect(body.items[0]?.content.skus[0]?.price).toEqual({ amount: "99", confirmed: true });
    expect(body.items[0]?.content.package?.weightGrams).toBe(420);
  });

  test("single-draft preflight reuses cached local store rules unless refreshRules=true", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "p3-preflight-cache-"));
    const collection = await startCollectionFixture((res) => cleanups.push(res.close));
    const { adapter, readRules } = sheinAdapter();
    const service = await createPublishingService({
      dataDir,
      token: "pub-secret",
      adapters: { "aliexpress-global": { ...adapter, platform: "aliexpress-global" }, "shein-us-marketplace": adapter },
      collectionService: { baseUrl: collection.baseUrl, token: "collection-secret" },
    });
    const pubBaseUrl = await listen(service.server);
    cleanups.push(async () => {
      await close(service.server);
      await service.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const store = await (await api(pubBaseUrl, "/v1/target-stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "p3-store" },
      body: JSON.stringify({ name: "Store A", platform: "shein-us-marketplace", platformStoreId: "GS-P3" }),
    })).json() as { storeId: string };
    await api(pubBaseUrl, `/v1/target-stores/${store.storeId}/connect`, { method: "POST" });
    const rulesRes = await api(pubBaseUrl, `/v1/target-stores/${store.storeId}/rules`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "1881" }),
    });
    expect(rulesRes.status).toBe(201);
    expect(readRules).toHaveBeenCalledTimes(1);

    const claim = await (await api(pubBaseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "p3-claim-2" },
      body: JSON.stringify({ sourceProductIds: ["cache-prod-1"], platform: "shein-us-marketplace" }),
    })).json() as { items: Array<{ draftId: string }> };
    const draftId = claim.items[0]!.draftId;
    await api(pubBaseUrl, `/v1/platform-drafts/${draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "1881" }),
    });

    await api(pubBaseUrl, `/v1/platform-drafts/${draftId}/preflight`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeIds: [store.storeId] }),
    });
    // 默认命中本地缓存，不再额外调用适配器读页。
    expect(readRules).toHaveBeenCalledTimes(1);

    await api(pubBaseUrl, `/v1/platform-drafts/${draftId}/preflight`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeIds: [store.storeId], refreshRules: true }),
    });
    expect(readRules).toHaveBeenCalledTimes(2);
  });

  test("batch-confirm-copy confirms pending valid drafts and skips drafts without generated copy", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "p3-batch-copy-"));
    const collection = await startCollectionFixture((res) => cleanups.push(res.close));
    const { adapter } = sheinAdapter();
    const copyAi: DraftCopyAiBoundary = {
      generateCopy: vi.fn(async () => ({
        title: "Women's Stylish Casual Loafers",
        description: "Comfortable slip-on shoes.",
        searchKeywords: ["women casual loafers"],
        provider: "commandcode",
        model: "commandcode/deepseek-v4.1-flash",
        promptVersion: "draft-copy-v2",
      })),
    };
    const service = await createPublishingService({
      dataDir,
      token: "pub-secret",
      adapters: { "aliexpress-global": { ...adapter, platform: "aliexpress-global" }, "shein-us-marketplace": adapter },
      collectionService: { baseUrl: collection.baseUrl, token: "collection-secret" },
    });
    const worker = await createPublishingWorker({
      dataDir,
      adapters: { "aliexpress-global": { ...adapter, platform: "aliexpress-global" }, "shein-us-marketplace": adapter },
      collectionService: { baseUrl: collection.baseUrl, token: "collection-secret" },
      draftCopyAi: copyAi,
    });
    const pubBaseUrl = await listen(service.server);
    cleanups.push(async () => {
      await worker.close();
      await close(service.server);
      await service.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const claim = await (await api(pubBaseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "p3-batch-copy-claim" },
      body: JSON.stringify({ sourceProductIds: ["bc-1", "bc-2"], platform: "shein-us-marketplace" }),
    })).json() as { items: Array<{ draftId: string }> };
    await worker.runUntilIdle();

    const thirdClaim = await (await api(pubBaseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "p3-batch-copy-claim-3" },
      body: JSON.stringify({ sourceProductIds: ["bc-3"], platform: "shein-us-marketplace" }),
    })).json() as { items: Array<{ draftId: string }> };

    const batchConfirm = await api(pubBaseUrl, "/v1/platform-drafts/batch-confirm-copy", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        draftIds: [claim.items[0]!.draftId, claim.items[1]!.draftId, thirdClaim.items[0]!.draftId],
      }),
    });
    expect(batchConfirm.status).toBe(200);
    const summary = await batchConfirm.json() as {
      summary: { confirmed: number; skipped: number; total: number };
    };
    expect(summary.summary).toEqual({ confirmed: 2, skipped: 1, total: 3 });
  });
});
