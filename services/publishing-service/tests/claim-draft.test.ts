import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import { createPng } from "../../../tests/support/media-fixtures.js";
import type { PublishingPlatformAdapter } from "../src/publishing-browser.js";
import { createPublishingService } from "../src/service.js";
import { startCollectionFixture } from "./collection-fixture.js";

const resources: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => Promise.all(resources.splice(0).map((item) => item.close())));

describe("claim and draft revisions", () => {
  test("maps SKC image paths and saves a manual assignment without changing source media", async () => {
    const baseUrl = await startService();
    const claimed = await request(baseUrl, "/v1/platform-products/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "classification-claim" },
      body: JSON.stringify({ sourceProductIds: ["classification-product"], platform: "shein-us-marketplace" }),
    });

    expect(claimed.status).toBe(201);
    const claimedBody = await claimed.json() as { items: Array<{
      platformProductId: string;
      content: { media: Array<{ sourceAssetRef: string; skcId: string | null; mappingSource: string }> };
    }> };
    const platformProductId = claimedBody.items[0]!.platformProductId;
    expect(claimedBody.items[0]!.content.media).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceAssetRef: "skc/red/images/red-sku.jpg", skcId: "red", mappingSource: "path" }),
      expect.objectContaining({ sourceAssetRef: "skc/unassigned/images/detail.jpg", skcId: null, mappingSource: "unassigned" }),
    ]));

    const saved = await request(baseUrl, `/v1/platform-products/${platformProductId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mediaAssignments: [{ sourceAssetRef: "skc/unassigned/images/detail.jpg", skcId: "black" }] }),
    });

    expect(saved.status).toBe(201);
    expect(await saved.json()).toMatchObject({ version: 2, content: {
      media: expect.arrayContaining([
        expect.objectContaining({ sourceAssetRef: "skc/red/images/red-sku.jpg", skcId: "red", mappingSource: "path" }),
        expect.objectContaining({ sourceAssetRef: "skc/unassigned/images/detail.jpg", skcId: "black", mappingSource: "manual" }),
      ]),
    } });

    const storeId = await createReadyStore(baseUrl, "shein-us-marketplace", "classification-store");
    const dispatched = await request(baseUrl, `/v1/platform-products/${platformProductId}/placements`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "classification-dispatch" },
      body: JSON.stringify({ storeId, categoryId: "necklaces" }),
    });
    const dispatchBody = await dispatched.json() as { items: Array<{ draftId: string }> };
    const draft = await (await request(baseUrl, `/v1/drafts/${dispatchBody.items[0]!.draftId}`)).json() as {
      revision: { content: { media: Array<{ sourceAssetRef: string; skcId: string | null; mappingSource: string }> } };
    };
    expect(draft.revision.content.media).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceAssetRef: "skc/unassigned/images/detail.jpg", skcId: "black", mappingSource: "manual" }),
    ]));
  });

  test("claims an editable platform product before dispatching it to a matching store", async () => {
    const baseUrl = await startService();
    const sheinStore = await createReadyStore(baseUrl, "shein-us-marketplace", "platform-pool-shein");
    const aliStore = await createReadyStore(baseUrl, "aliexpress-global", "platform-pool-ali");

    const claimed = await request(baseUrl, "/v1/platform-products/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "platform-pool-claim" },
      body: JSON.stringify({ sourceProductIds: ["collected-product-1"], platform: "shein-us-marketplace" }),
    });
    expect(claimed.status).toBe(201);
    const { items } = await claimed.json() as { items: Array<{ platformProductId: string; content: { title: { value: string } } }> };
    expect(items[0]?.content.title.value).toBeTruthy();
    const platformProductId = items[0]!.platformProductId;
    expect((await (await request(baseUrl, "/v1/placement-tasks")).json() as { items: unknown[] }).items).toHaveLength(0);

    const edited = await request(baseUrl, `/v1/platform-products/${platformProductId}/revisions`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: { value: "Edited SHEIN title" }, description: { value: "Edited SHEIN description" } }),
    });
    expect(await edited.json()).toMatchObject({ version: 2, content: { title: { value: "Edited SHEIN title" } } });

    const mismatch = await request(baseUrl, `/v1/platform-products/${platformProductId}/placements`, {
      method: "POST", headers: { "content-type": "application/json", "idempotency-key": "wrong-store" },
      body: JSON.stringify({ storeId: aliStore, categoryId: "necklaces" }),
    });
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toMatchObject({ code: "platform_mismatch" });

    const dispatched = await request(baseUrl, `/v1/platform-products/${platformProductId}/placements`, {
      method: "POST", headers: { "content-type": "application/json", "idempotency-key": "right-store" },
      body: JSON.stringify({ storeId: sheinStore, categoryId: "necklaces" }),
    });
    expect(dispatched.status).toBe(201);
    const dispatchBody = await dispatched.json() as { items: Array<{ draftId: string }> };
    const draft = await (await request(baseUrl, `/v1/drafts/${dispatchBody.items[0]!.draftId}`)).json() as {
      revision: { content: { title: { value: string }; description: { value: string } } };
    };
    expect(draft.revision.content).toMatchObject({
      title: { value: "Edited SHEIN title" }, description: { value: "Edited SHEIN description" },
    });
  });

  test("keeps successful targets when another target fails", async () => {
    const baseUrl = await startService();

    const storeId = await createReadyStore(baseUrl, "aliexpress-global", "partial-store");

    const response = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "partial-claim" },
      body: JSON.stringify({ targets: [
        { sourceProductId: "collected-product-1", storeId, categoryId: "necklaces" },
        { sourceProductId: "collected-product-1", storeId: "missing-store", categoryId: "necklaces" },
      ] }),
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ items: [
      { ok: true, status: "drafting", draftId: expect.any(String) },
      { ok: false, code: "not_found" },
    ] });
    const drafts = await request(baseUrl, "/v1/drafts");
    expect((await drafts.json() as { items: unknown[] }).items).toHaveLength(1);
    const tasks = await request(baseUrl, "/v1/placement-tasks");
    expect(await tasks.json()).toMatchObject({ items: [{
      sourceProductId: "collected-product-1", storeId, status: "drafting",
    }] });
    const operations = await request(
      baseUrl,
      "/v1/operations?action=products_claimed&result=failed",
    );
    expect(await operations.json()).toMatchObject({ items: [{
      result: "failed",
      details: { itemCount: 2, successCount: 1, failureCount: 1 },
    }] });
  });

  test("reuses a store category mapping for the same standard category", async () => {
    const baseUrl = await startService();

    const storeId = await createReadyStore(baseUrl, "aliexpress-global", "mapping-store");
    await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "mapped-claim-1" },
      body: JSON.stringify({ targets: [{
        sourceProductId: "collected-product-1", storeId, categoryId: "necklaces",
      }] }),
    });
    const response = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "mapped-claim-2" },
      body: JSON.stringify({ targets: [{
        sourceProductId: "collected-product-2", storeId,
      }] }),
    });

    expect(await response.json()).toMatchObject({ items: [{
      ok: true, status: "drafting", draftId: expect.any(String), categoryReused: true,
    }] });
  });

  test("verifies uploaded replacement media dimensions on the server", async () => {
    const baseUrl = await startService();

    const storeId = await createReadyStore(baseUrl, "aliexpress-global", "media-store");
    const claim = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "media-claim" },
      body: JSON.stringify({ targets: [{
        sourceProductId: "collected-product-1", storeId, categoryId: "necklaces",
      }] }),
    });
    const { items } = await claim.json() as { items: Array<{ draftId: string }> };

    const uploaded = await request(baseUrl, `/v1/drafts/${items[0]!.draftId}/media`, {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: createPng(1400, 1300),
    });

    expect(uploaded.status).toBe(201);
    expect(await uploaded.json()).toMatchObject({ revision: { version: 2, content: {
      media: expect.arrayContaining([expect.objectContaining({ width: 1400, height: 1300 })]),
    } } });

    const invalid = await request(baseUrl, `/v1/drafts/${items[0]!.draftId}/media`, {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: new Uint8Array([1, 2, 3]),
    });
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toMatchObject({ code: "invalid_media" });
  });

  test("builds equivalent platform-neutral drafts from all three source platforms", async () => {
    const baseUrl = await startService();
    const platforms = ["1688", "shein", "aliexpress"];
    const storeId = await createReadyStore(baseUrl, "aliexpress-global", "neutral-store");
    const claim = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "neutral-claim" },
      body: JSON.stringify({ targets: platforms.map((platform, index) => ({
        sourceProductId: `collected-product-${platform}`,
        storeId,
        ...(index === 0 ? { categoryId: "necklaces" } : {}),
      })) }),
    });
    const { items } = await claim.json() as { items: Array<{ draftId: string }> };
    const contents = await Promise.all(items.map(async ({ draftId }) => {
      const response = await request(baseUrl, `/v1/drafts/${draftId}`);
      const draft = await response.json() as { revision: { content: Record<string, unknown> } };
      return comparableDraftContent(draft.revision.content);
    }));

    expect(contents[1]).toEqual(contents[0]);
    expect(contents[2]).toEqual(contents[0]);
  });

  test("creates isolated multi-store drafts and preserves manual revisions", async () => {
    const baseUrl = await startService();

    const aliStore = await createReadyStore(baseUrl, "aliexpress-global", "ali");
    const sheinStore = await createReadyStore(baseUrl, "shein-us-marketplace", "shein");

    const claim = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "claim-1" },
      body: JSON.stringify({ targets: [aliStore, sheinStore].map((storeId) => ({
        sourceProductId: "collected-product-1",
        storeId,
        categoryId: "necklaces",
      })) }),
    });
    expect(claim.status).toBe(201);
    const claimed = await claim.json() as { items: Array<{ draftId: string }> };
    expect(claimed.items).toHaveLength(2);

    const firstDraft = await request(baseUrl, `/v1/drafts/${claimed.items[0]!.draftId}`);
    const draft = await firstDraft.json() as {
      draftId: string;
      status: string;
      revision: { version: number; content: {
        skus: Array<{ storeSku: string; inventory: number }>;
        defaults: { currency: string };
        media: Array<{ assetRef: string; width: number; height: number }>;
      } };
    };
    expect(draft.status).toBe("needs_input");
    expect(draft.revision.version).toBe(1);
    expect(draft.revision.content.skus[0]).toMatchObject({
      storeSku: expect.any(String),
      inventory: 150,
    });
    expect(draft.revision.content.defaults.currency).toBe("USD");
    expect(draft.revision.content.media[0]?.assetRef).toContain("/tmp/collection-resources/");
    expect(draft.revision.content.media).toHaveLength(1);

    const saved = await request(baseUrl, `/v1/drafts/${draft.draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: { value: "Classic necklace", source: "manual" },
        description: { value: "A timeless fashion necklace.", source: "manual" },
        dynamicFields: {
          brand: { value: "no-brand", source: "platform_rule" },
          material: { value: "alloy", source: "manual" },
        },
        skus: draft.revision.content.skus.map((sku) => ({
          ...sku,
          enabled: true,
          price: { amount: "19.99", currency: "USD", confirmed: true },
        })),
        defaults: {
          shipFrom: "US",
          warehouse: "default",
          currency: "USD",
          logisticsTemplate: "standard",
          serviceTemplate: "standard",
        },
        media: draft.revision.content.media,
      }),
    });
    expect(saved.status).toBe(201);
    expect(await saved.json()).toMatchObject({ status: "ready", revision: { version: 2 } });

    const readyDraft = await (await request(baseUrl, `/v1/drafts/${draft.draftId}`)).json() as {
      revision: { content: Record<string, unknown> & {
        dynamicFields: Record<string, unknown>;
      } };
    };
    const fakeBarcode = await request(baseUrl, `/v1/drafts/${draft.draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...readyDraft.revision.content,
        dynamicFields: {
          ...readyDraft.revision.content.dynamicFields,
          ean: { value: "1234567890123", source: "ai" },
        },
      }),
    });
    expect(await fakeBarcode.json()).toMatchObject({ status: "needs_input" });

    const refreshedRules = await request(baseUrl, `/v1/target-stores/${aliStore}/rules`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "necklaces" }),
    });
    expect(refreshedRules.status).toBe(201);
    const invalidatedByRules = await request(baseUrl, `/v1/drafts/${draft.draftId}`);
    expect(await invalidatedByRules.json()).toMatchObject({
      status: "needs_input",
      revision: { content: { dynamicFields: { material: { value: "alloy", source: "manual" } } } },
    });
    const changedDrafts = await request(baseUrl, "/v1/drafts?issue=rule_changed");
    const changedDraftBody = await changedDrafts.json() as { items: Array<Record<string, unknown>> };
    expect(changedDraftBody.items).toHaveLength(1);
    expect(changedDraftBody.items[0]).toMatchObject({
      draftId: draft.draftId,
      ruleChanges: { addedFields: ["occasion"] },
    });

    await request(baseUrl, `/v1/target-stores/${aliStore}/defaults`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        shipFrom: "US", warehouse: "default", currency: "USD",
        logisticsTemplate: "standard", serviceTemplate: "standard",
      }),
    });
    const invalidatedByDefaults = await request(baseUrl, `/v1/drafts/${draft.draftId}`);
    expect(await invalidatedByDefaults.json()).toMatchObject({ status: "needs_input" });

    const forged = await request(baseUrl, `/v1/drafts/${draft.draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: { value: "Forged ready draft", source: "manual" },
        description: { value: "Should stay blocked.", source: "manual" },
        dynamicFields: {
          brand: { value: "no-brand", source: "platform_rule" },
          material: { value: "wood", source: "manual" },
        },
        skus: draft.revision.content.skus.map((sku) => ({
          ...sku,
          enabled: true,
          inventory: -1,
          price: { amount: "free", confirmed: true },
        })),
        defaults: {
          shipFrom: "forged", warehouse: "forged", currency: "USD",
          logisticsTemplate: "forged", serviceTemplate: "forged",
        },
        media: [{ assetRef: "not-owned.jpg", width: 9999, height: 9999 }],
      }),
    });
    expect(await forged.json()).toMatchObject({
      status: "needs_input",
      revision: { content: { defaults: { shipFrom: "US" }, media: [{ width: 0, height: 0 }] } },
    });

    const replay = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "claim-1" },
      body: JSON.stringify({ targets: [aliStore, sheinStore].map((storeId) => ({
        sourceProductId: "collected-product-1", storeId, categoryId: "necklaces",
      })) }),
    });
    expect(replay.status).toBe(200);
    expect((await replay.json() as { items: unknown[] }).items).toHaveLength(2);

  });

  test("resumes an awaiting-connection task after the store is connected", async () => {
    const baseUrl = await startService();

    const created = await request(baseUrl, "/v1/target-stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "late-store" },
      body: JSON.stringify({ name: "Late store", platform: "aliexpress-global" }),
    });
    const { storeId } = await created.json() as { storeId: string };
    const waiting = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "waiting-claim" },
      body: JSON.stringify({ targets: [{
        sourceProductId: "collected-product-1", storeId, categoryId: "necklaces",
      }] }),
    });
    expect(await waiting.json()).toMatchObject({
      items: [expect.objectContaining({ status: "awaiting_connection", draftId: null })],
    });

    await request(baseUrl, `/v1/target-stores/${storeId}/connect`, { method: "POST" });
    await request(baseUrl, `/v1/target-stores/${storeId}/rules`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "necklaces" }),
    });
    const resumed = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "resumed-claim" },
      body: JSON.stringify({ targets: [{
        sourceProductId: "collected-product-1", storeId, categoryId: "necklaces",
      }] }),
    });
    expect(await resumed.json()).toMatchObject({
      items: [expect.objectContaining({ status: "drafting", draftId: expect.any(String) })],
    });
  });
});

async function startService() {
  const dataDir = await mkdtemp(join(tmpdir(), "publishing-claims-"));
  const collection = await startCollectionFixture((resource) => resources.push(resource));
  const adapter = (platform: PublishingPlatformAdapter["platform"]): PublishingPlatformAdapter => {
    let ruleReads = 0;
    return {
      platform,
      connect: vi.fn(async () => "connected" as const),
      readRules: vi.fn(async () => {
        ruleReads += 1;
        return {
          parserVersion: `${platform}-fixture-${ruleReads}`,
          categories: [{ id: "necklaces", label: "Necklaces" }],
          fields: [
            { id: "brand", required: true, options: ["no-brand"] },
            { id: "material", required: true, options: ["alloy"] },
            ...(ruleReads > 1
              ? [{ id: "occasion", required: true, options: ["casual"] }]
              : []),
          ],
          media: { minimumWidth: 1000, minimumHeight: 1000 },
        };
      }),
      fillAndVerify: vi.fn(async () => ({ verified: true })),
      submit: vi.fn(async () => ({ state: "platform_processing" as const })),
      syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
    };
  };
  const service = createPublishingService({
    dataDir,
    token: "publishing-secret",
    adapters: {
      "aliexpress-global": adapter("aliexpress-global"),
      "shein-us-marketplace": adapter("shein-us-marketplace"),
    },
    randomInventory: () => 150,
    collectionService: { baseUrl: collection.baseUrl, token: "collection-secret" },
  });
  const baseUrl = await listen(service.server);
  resources.push({ close: async () => {
    await close(service.server); service.close();
    await rm(dataDir, { recursive: true, force: true });
  } });
  return baseUrl;
}

async function createReadyStore(baseUrl: string, platform: string, key: string): Promise<string> {
  const created = await request(baseUrl, "/v1/target-stores", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({
      name: key,
      platform,
      ...(platform === "shein-us-marketplace" ? { platformStoreId: `GS-${key}` } : {}),
    }),
  });
  const { storeId } = await created.json() as { storeId: string };
  await request(baseUrl, `/v1/target-stores/${storeId}/connect`, { method: "POST" });
  await request(baseUrl, `/v1/target-stores/${storeId}/rules`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ categoryId: "necklaces" }),
  });
  await request(baseUrl, `/v1/target-stores/${storeId}/defaults`, {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({
      shipFrom: "US", warehouse: "default", currency: "USD",
      logisticsTemplate: "standard", serviceTemplate: "standard",
    }),
  });
  return storeId;
}

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: "Bearer publishing-secret", ...init?.headers },
  });
}

function comparableDraftContent(content: Record<string, unknown>) {
  const skus = content.skus as Array<Record<string, unknown>>;
  const media = content.media as Array<Record<string, unknown>>;
  return {
    title: content.title,
    description: content.description,
    sourceTitle: content.sourceTitle,
    dynamicFields: content.dynamicFields,
    defaults: content.defaults,
    skus: skus.map(withoutStoreSku),
    media: media.map(withoutAssetRefs),
  };
}

function withoutStoreSku(sku: Record<string, unknown>) {
  const comparable = { ...sku };
  delete comparable.storeSku;
  delete comparable.sourceSkuId;
  return comparable;
}

function withoutAssetRefs(asset: Record<string, unknown>) {
  const comparable = { ...asset };
  delete comparable.assetRef;
  delete comparable.sourceAssetRef;
  return comparable;
}
