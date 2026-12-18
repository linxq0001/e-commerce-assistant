import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import type { CollectionServiceClient } from "../src/collection-service-client.js";
import type { PublishingServiceClient } from "../src/collection-service-client.js";
import { createSelectionService } from "../src/service.js";
import type { changeProductSelectionPricingPlans } from "../src/product-selection.js";
import { createSelectionWorker } from "../src/worker-runtime.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("selection service HTTP API", () => {
  test("previews, saves, automatically queues collection, and searches through the collection service adapter", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "selection-service-http-"));
    const client: CollectionServiceClient = {
      async createBatch() { return { batchId: "batch-1" }; },
      async getBatch() { return { batchId: "batch-1", status: "queued", items: [{ status: "queued" }] }; },
    };
    const service = await createSelectionService({ dataDir, token: "selection-secret", collectionService: client });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await close(service.server);
        await service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const preview = await request(baseUrl, "/v1/product-selection-previews", { method: "POST", body: JSON.stringify(input()) });
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({ input: { productCode: "1001" } });

    const linkFreePreview = await request(baseUrl, "/v1/product-selection-previews", {
      method: "POST",
      body: JSON.stringify({ ...input(), productCode: "DRAFT-1", supplierProductUrl: "", competitorProductUrl: "" }),
    });
    expect(linkFreePreview.status).toBe(200);
    expect(await linkFreePreview.json()).toMatchObject({ input: { supplierProductUrl: "", competitorProductUrl: "" } });

    const created = await request(baseUrl, "/v1/product-selections", {
      method: "POST",
      headers: { "idempotency-key": "selection-1" },
      body: JSON.stringify(input()),
    });
    expect(created.status).toBe(201);
    const createdBody = await created.json() as { item: { selectionId: string; collection: { batchId: string; itemStatus: string } } };
    expect(createdBody.item.collection).toMatchObject({ batchId: "batch-1", itemStatus: "queued" });
    expect(await json(request(baseUrl, "/v1/product-selections?productCode=001"))).toMatchObject({ page: { total: 1 } });
    expect(await json(request(baseUrl, "/v1/selected-supplier-product-ids"))).toEqual({ productIds: ["1001"] });


    const updated = await request(baseUrl, `/v1/product-selections/${createdBody.item.selectionId}`, {
      method: "PATCH",
      body: JSON.stringify({
        supplierPriceCny: 55,
        weightKg: 0.5,
        competitorProductUrl: "https://us.shein.com/updated-example-p-3003.html",
        suggestedSalePriceUsd: 50,
        marketingDiscountRate: 0.9,
      }),
    });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({
      input: {
        supplierPriceCny: 55,
        weightKg: 0.5,
        competitorProductUrl: "https://us.shein.com/product-p-3003.html",
      },
      parameters: { discountRate: 0.8, marketingDiscountRate: 0.5 },
      calculations: { totalCostCny: 157, suggestedSalePriceUsd: 49.558081, targetProductRevenueCny: 261.666667 },
      marketingPricing: { quoteUsd: 50, discountRate: 0.9, productRevenueCny: 297, grossProfitCny: 140 },
    });

    const collected = await request(baseUrl, `/v1/product-selections/${createdBody.item.selectionId}/collection`, { method: "POST" });
    expect(collected.status).toBe(202);
    expect(await collected.json()).toMatchObject({ collection: { batchId: "batch-1", itemStatus: "queued" } });

    const backupLinks = await request(baseUrl, `/v1/product-selections/${createdBody.item.selectionId}/backup-links`, {
      method: "PUT",
      body: JSON.stringify({ backupSupplierProductUrls: ["https://detail.1688.com/offer/9009.html?spm=a1"] }),
    });
    expect(backupLinks.status).toBe(200);
    expect(await backupLinks.json()).toMatchObject({
      input: { supplierProductUrl: "https://detail.1688.com/offer/1001.html" },
      backupSupplierProductUrls: ["https://detail.1688.com/offer/9009.html"],
    });
  });

  test("manages pricing plans without changing the current quote until activation", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "selection-service-pricing-plans-"));
    const service = await createSelectionService({
      dataDir,
      token: "selection-secret",
      collectionService: { async createBatch() { return { batchId: "batch-1" }; }, async getBatch() { return undefined; } },
    });
    const baseUrl = await listen(service.server);
    resources.push({ close: async () => { await close(service.server); await service.close(); await rm(dataDir, { recursive: true, force: true }); } });
    type PricingResult = Awaited<ReturnType<typeof changeProductSelectionPricingPlans>>;
    const save = async (key: string) => {
      const response = await request(baseUrl, "/v1/product-selections", {
        method: "POST", headers: { "idempotency-key": key }, body: JSON.stringify(input()),
      });
      expect(response.status).toBe(201);
      return (await response.json() as Pick<PricingResult, "item">).item;
    };
    const product = await save("pricing-product");
    const otherProduct = await save("different-pricing-product");
    const path = `/v1/product-selections/${product.selectionId}/pricing-plans/${product.forwarder.forwarderId}`;
    const change = (body: object, url = path) => request(baseUrl, url, { method: "POST", body: JSON.stringify(body) });
    const activity = { action: "create", name: " 活动 ", quoteUsd: 60, discountRate: 0.65 };
    const created = await change(activity);
    expect(created.status).toBe(200);
    const { item, planId } = await created.json() as PricingResult;
    expect(item.marketingPricing).toEqual(product.marketingPricing);
    expect(item.pricingPlans).toContainEqual(expect.objectContaining({
      name: "活动", quoteUsd: 60, discountRate: 0.65, isCurrent: false,
    }));
    expect((await change(activity)).status).toBe(409);
    expect((await change({ ...activity, name: "无效", discountRate: 1.01 })).status).toBe(400);
    expect((await change({ action: "activate", planId }, path.replace(product.selectionId, otherProduct.selectionId))).status).toBe(404);

    const renamed = await change({ action: "update", planId, name: "周末活动", quoteUsd: 62, discountRate: 0.7 });
    expect(renamed.status).toBe(200);
    expect((await renamed.json() as PricingResult).item.marketingPricing).toEqual(product.marketingPricing);
    const initialId = product.pricingPlans[0]!.planId;
    const switches = await Promise.all([
      change({ action: "activate", planId }),
      change({ action: "activate", planId: initialId }),
    ]);
    expect(switches.map((result) => result.status)).toEqual([200, 200]);
    const concurrent = await (await request(baseUrl, path)).json() as { plans: Array<{ isCurrent: boolean }> };
    expect(concurrent.plans.filter((plan) => plan.isCurrent)).toHaveLength(1);

    const activated = await change({ action: "activate", planId });
    expect(await activated.json()).toMatchObject({
      item: {
        marketingPricing: { quoteUsd: 62, discountRate: 0.7 },
        calculations: { suggestedSalePriceUsd: product.calculations.suggestedSalePriceUsd },
      },
    });
    expect((await change({ action: "delete", planId })).status).toBe(409);
    expect((await change({ action: "delete", planId: initialId })).status).toBe(200);
    expect(await json(request(baseUrl, path))).toMatchObject({
      plans: [
        { planId, name: "周末活动", isCurrent: true },
        { name: "65% 折扣 · 10% 毛利", discountRate: 0.65, isCurrent: false },
        { name: "75% 折扣 · 10% 毛利", discountRate: 0.75, isCurrent: false },
      ],
    });
  });

  test("documents selection endpoints in OpenAPI", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "selection-service-openapi-"));
    const service = await createSelectionService({
      dataDir,
      token: "selection-secret",
      collectionService: { async createBatch() { return { batchId: "batch-1" }; }, async getBatch() { return undefined; } },
    });
    const baseUrl = await listen(service.server);
    resources.push({ close: async () => { await close(service.server); await service.close(); await rm(dataDir, { recursive: true, force: true }); } });
    expect(await json(request(baseUrl, "/v1/openapi.json"))).toMatchObject({ paths: {
      "/v1/product-selection-previews": { post: expect.any(Object) },
      "/v1/product-selections": { get: expect.any(Object), post: expect.any(Object) },
      "/v1/selected-supplier-product-ids": { get: expect.any(Object) },
      "/v1/product-selections/bulk-delete": { post: expect.any(Object) },
      "/v1/product-selections/{selectionId}": { delete: expect.any(Object), patch: expect.any(Object) },
      "/v1/product-selections/{selectionId}/pricing-plans/{forwarderId}": { get: expect.any(Object), post: expect.any(Object) },
      "/v1/product-selections/{selectionId}/backup-links": { put: expect.any(Object) },
      "/v1/product-selections/{selectionId}/collection": { post: expect.any(Object) },
      "/v1/product-selections/{selectionId}/publish": { post: expect.any(Object) },
      "/v1/forwarders": { get: expect.any(Object), post: expect.any(Object) },
      "/v1/forwarders/{forwarderId}": { patch: expect.any(Object) },
      "/v1/primary-forwarder": { put: expect.any(Object) },
    } });
  });

  test("deletes selected records in one request", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "selection-service-delete-"));
    const service = await createSelectionService({
      dataDir,
      token: "selection-secret",
      collectionService: { async createBatch() { return { batchId: "batch-1" }; }, async getBatch() { return undefined; } },
    });
    const baseUrl = await listen(service.server);
    resources.push({ close: async () => { await close(service.server); await service.close(); await rm(dataDir, { recursive: true, force: true }); } });
    const created = await request(baseUrl, "/v1/product-selections", {
      method: "POST",
      headers: { "idempotency-key": "selection-1" },
      body: JSON.stringify(input()),
    });
    const selectionId = (await created.json() as { item: { selectionId: string } }).item.selectionId;
    const deleted = await request(baseUrl, "/v1/product-selections/bulk-delete", {
      method: "POST",
      body: JSON.stringify({ selectionIds: [selectionId, "missing"] }),
    });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toMatchObject({ deleted: 1 });
  });

  test("publishes only after collection succeeds", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "selection-service-publish-"));
    let claimed = 0;
    const collectionService: CollectionServiceClient = {
      async createBatch() { return { batchId: "batch-publish" }; },
      async getBatch() {
        return {
          batchId: "batch-publish",
          status: "succeeded",
          items: [{ status: "succeeded", sourceProductId: "source-1" }],
        };
      },
    };
    const publishingService: PublishingServiceClient = {
      async claimPublishingDraft(sourceProductId, platform) {
        claimed += 1;
        expect(sourceProductId).toBe("source-1");
        expect(platform).toBe("shein-us-marketplace");
        return { items: [{ sourceProductId, platform, draftId: "draft-1", platformProductId: "draft-1", existing: false }] };
      },
    };
    const service = await createSelectionService({ dataDir, token: "selection-secret", collectionService, publishingService });
    const worker = await createSelectionWorker({ dataDir, collectionService, publishingService });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await worker.close();
        await close(service.server);
        await service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });
    const created = await request(baseUrl, "/v1/product-selections", {
      method: "POST",
      headers: { "idempotency-key": "selection-publish" },
      body: JSON.stringify(input()),
    });
    const selectionId = (await created.json() as { item: { selectionId: string } }).item.selectionId;
    const missingPlatform = await request(baseUrl, `/v1/product-selections/${selectionId}/publish`, { method: "POST" });
    expect(missingPlatform.status).toBe(400);
    const queued = await request(baseUrl, `/v1/product-selections/${selectionId}/publish`, {
      method: "POST",
      body: JSON.stringify({ platform: "shein-us-marketplace" }),
    });
    expect(queued.status).toBe(202);
    expect(await queued.json()).toMatchObject({ publishing: { status: "collecting", platform: "shein-us-marketplace", storeIds: [] } });
    expect(claimed).toBe(0);
    expect(await worker.runOnce()).toBe(true);
    expect(claimed).toBe(1);
    expect(await json(request(baseUrl, `/v1/product-selections?productCode=1001`))).toMatchObject({ items: [{ publishing: { status: "draft_created", sourceProductId: "source-1", draftId: "draft-1" } }] });
  });

  test("manages forwarder quotes and recalculates stored selections", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "selection-service-forwarders-"));
    const service = await createSelectionService({
      dataDir,
      token: "selection-secret",
      collectionService: { async createBatch() { return { batchId: "batch-1" }; }, async getBatch() { return undefined; } },
    });
    const baseUrl = await listen(service.server);
    resources.push({ close: async () => { await close(service.server); await service.close(); await rm(dataDir, { recursive: true, force: true }); } });

    const directory = await json(request(baseUrl, "/v1/forwarders")) as {
      primaryForwarderId: string;
      items: Array<{ forwarderId: string; name: string; isPrimary: boolean; enabled: boolean }>;
    };
    expect(directory.items).toHaveLength(1);
    expect(directory.items[0]).toMatchObject({ name: "默认货代", isPrimary: true, enabled: true });

    const created = await request(baseUrl, "/v1/forwarders", {
      method: "POST",
      body: JSON.stringify({ name: "林小姐", internationalFreightCnyPerKg: 118, packingFeeCny: 5, operationFeeCny: 2, lastMileFeeCny: 45 }),
    });
    expect(created.status).toBe(201);
    const forwarderId = (await created.json() as { forwarderId: string }).forwarderId;

    const duplicate = await request(baseUrl, "/v1/forwarders", {
      method: "POST",
      body: JSON.stringify({ name: "林小姐", internationalFreightCnyPerKg: 100, packingFeeCny: 0, operationFeeCny: 0, lastMileFeeCny: 0 }),
    });
    expect(duplicate.status).toBe(409);
    const invalidQuote = await request(baseUrl, "/v1/forwarders", {
      method: "POST",
      body: JSON.stringify({ name: "零运费", internationalFreightCnyPerKg: 0, packingFeeCny: 0, operationFeeCny: 0, lastMileFeeCny: 0 }),
    });
    expect(invalidQuote.status).toBe(400);

    const preview = await request(baseUrl, "/v1/product-selection-previews", {
      method: "POST",
      body: JSON.stringify({ ...input(), forwarderId }),
    });
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({
      forwarder: { forwarderId, name: "林小姐", isPrimary: false },
      calculations: { totalCostCny: 127.4 },
    });

    const saved = await request(baseUrl, "/v1/product-selections", {
      method: "POST",
      headers: { "idempotency-key": "forwarder-1" },
      body: JSON.stringify({ ...input(), forwarderId }),
    });
    expect(saved.status).toBe(201);
    const selectionId = (await saved.json() as { item: { selectionId: string } }).item.selectionId;
    expect(await json(request(baseUrl, `/v1/product-selections/${selectionId}`))).toMatchObject({
      forwarderId,
      forwarder: { name: "林小姐" },
      calculations: { totalCostCny: 127.4 },
      forwarderComparison: expect.arrayContaining([
        expect.objectContaining({ name: "默认货代", isPrimary: true, isEffective: false }),
        expect.objectContaining({ name: "林小姐", isPrimary: false, isEffective: true }),
      ]),
    });

    const follow = await request(baseUrl, `/v1/product-selections/${selectionId}`, {
      method: "PATCH",
      body: JSON.stringify({ ...quoteChanges(), forwarderId: null }),
    });
    expect(follow.status).toBe(200);
    expect(await follow.json()).toMatchObject({
      forwarderId: null,
      forwarder: { name: "默认货代" },
      calculations: { totalCostCny: 120 },
    });

    const quoteUpdate = await request(baseUrl, `/v1/forwarders/${directory.primaryForwarderId}`, {
      method: "PATCH",
      body: JSON.stringify({ internationalFreightCnyPerKg: 105 }),
    });
    expect(quoteUpdate.status).toBe(200);
    expect(await json(request(baseUrl, `/v1/product-selections/${selectionId}`))).toMatchObject({
      calculations: { totalCostCny: 118.5 },
      parameters: { internationalFreightCnyPerKg: 105 },
    });

    const pick = await request(baseUrl, `/v1/product-selections/${selectionId}`, {
      method: "PATCH",
      body: JSON.stringify({ ...quoteChanges(), forwarderId }),
    });
    expect(pick.status).toBe(200);
    expect(await pick.json()).toMatchObject({
      forwarderId,
      forwarder: { name: "林小姐" },
      calculations: { totalCostCny: 127.4 },
    });

    const disable = await request(baseUrl, `/v1/forwarders/${forwarderId}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled: false }),
    });
    expect(disable.status).toBe(200);
    const stored = await json(request(baseUrl, `/v1/product-selections/${selectionId}`)) as {
      forwarder: { name: string };
      calculations: { totalCostCny: number };
      forwarderComparison: Array<{ name: string }>;
    };
    expect(stored.forwarder).toMatchObject({ name: "林小姐" });
    expect(stored.calculations.totalCostCny).toBe(127.4);
    expect(stored.forwarderComparison.map((entry) => entry.name)).toEqual(["默认货代"]);

    const pickDisabled = await request(baseUrl, `/v1/product-selections/${selectionId}`, {
      method: "PATCH",
      body: JSON.stringify({ ...quoteChanges(), forwarderId }),
    });
    expect(pickDisabled.status).toBe(400);
    const disablePrimary = await request(baseUrl, `/v1/forwarders/${directory.primaryForwarderId}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled: false }),
    });
    expect(disablePrimary.status).toBe(400);

    const primaryDisabled = await request(baseUrl, "/v1/primary-forwarder", {
      method: "PUT",
      body: JSON.stringify({ forwarderId }),
    });
    expect(primaryDisabled.status).toBe(400);
    const primaryDefault = await request(baseUrl, "/v1/primary-forwarder", {
      method: "PUT",
      body: JSON.stringify({ forwarderId: directory.primaryForwarderId }),
    });
    expect(primaryDefault.status).toBe(200);
    expect(await primaryDefault.json()).toMatchObject({ primaryForwarderId: directory.primaryForwarderId });
  });

  test("filters by exactProductCode and decision without substring false positives", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "selection-exact-code-"));
    const service = await createSelectionService({
      dataDir,
      token: "selection-secret",
      collectionService: { async createBatch() { return { batchId: "batch-1" }; }, async getBatch() { return undefined; } },
    });
    const baseUrl = await listen(service.server);
    resources.push({ close: async () => { await close(service.server); await service.close(); await rm(dataDir, { recursive: true, force: true }); } });

    await request(baseUrl, "/v1/product-selections", {
      method: "POST",
      headers: { "idempotency-key": "exact-1" },
      body: JSON.stringify({ ...input(), supplierProductUrl: "https://detail.1688.com/offer/123.html" }),
    });
    await request(baseUrl, "/v1/product-selections", {
      method: "POST",
      headers: { "idempotency-key": "exact-2" },
      body: JSON.stringify({ ...input(), supplierProductUrl: "https://detail.1688.com/offer/1234.html" }),
    });

    const exact = await json(request(baseUrl, "/v1/product-selections?exactProductCode=123&decision=selected")) as {
      items: Array<{ input: { productCode: string }; decision: string }>;
      page: { total: number };
    };
    expect(exact.page.total).toBe(1);
    expect(exact.items).toHaveLength(1);
    expect(exact.items[0]?.input.productCode).toBe("123");

    const dropped = await json(request(baseUrl, "/v1/product-selections?exactProductCode=123&decision=rejected")) as {
      items: unknown[];
      page: { total: number };
    };
    expect(dropped.page.total).toBe(0);
    expect(dropped.items).toEqual([]);
  });
});

function input() {
  return {
    category: "women_apparel",
    supplierProductUrl: "https://detail.1688.com/offer/1001.html",
    supplierPriceCny: 40,
    weightKg: 0.3,
    competitorProductUrl: "https://us.shein.com/example-p-2002.html",
    competitorPriceUsd: 28,
  };
}

function quoteChanges() {
  return { supplierPriceCny: 40, weightKg: 0.3, suggestedSalePriceUsd: 50, marketingDiscountRate: 0.9 };
}

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, { ...init, headers: { authorization: "Bearer selection-secret", "content-type": "application/json", ...init?.headers } });
}

async function json(response: Promise<Response>) { return await (await response).json() as unknown; }
