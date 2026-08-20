import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import { createSnapshotPackage } from "../../../tests/support/snapshot-package.js";
import type { PublishingPlatformAdapter } from "../src/publishing-browser.js";
import { createPublishingService } from "../src/service.js";

const resources: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => Promise.all(resources.splice(0).map((item) => item.close())));

describe("claim and draft revisions", () => {
  test("keeps successful targets when another target fails", async () => {
    const baseUrl = await startService();
    await importPackage(baseUrl);
    const storeId = await createReadyStore(baseUrl, "aliexpress-global", "partial-store");

    const response = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "partial-claim" },
      body: JSON.stringify({ targets: [
        { importedProductId: "imported-snapshot-1", storeId, categoryId: "necklaces" },
        { importedProductId: "imported-snapshot-1", storeId: "missing-store", categoryId: "necklaces" },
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
      importedProductId: "imported-snapshot-1", storeId, status: "drafting",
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
    await importPackage(baseUrl);
    const storeId = await createReadyStore(baseUrl, "aliexpress-global", "mapping-store");
    await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "mapped-claim-1" },
      body: JSON.stringify({ targets: [{
        importedProductId: "imported-snapshot-1", storeId, categoryId: "necklaces",
      }] }),
    });
    await request(baseUrl, "/v1/imports/snapshot-packages", {
      method: "POST",
      headers: { "content-type": "application/zip", "idempotency-key": "import-2" },
      body: createSnapshotPackage((manifest) => {
        manifest.packageId = "package-2";
        manifest.snapshot.snapshotId = "imported-snapshot-2";
        (manifest.snapshot.source as { productId: string }).productId = "source-product-2";
      }),
    });

    const response = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "mapped-claim-2" },
      body: JSON.stringify({ targets: [{
        importedProductId: "imported-snapshot-2", storeId,
      }] }),
    });

    expect(await response.json()).toMatchObject({ items: [{
      ok: true, status: "drafting", draftId: expect.any(String), categoryReused: true,
    }] });
  });

  test("verifies uploaded replacement media dimensions on the server", async () => {
    const baseUrl = await startService();
    await importPackage(baseUrl);
    const storeId = await createReadyStore(baseUrl, "aliexpress-global", "media-store");
    const claim = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "media-claim" },
      body: JSON.stringify({ targets: [{
        importedProductId: "imported-snapshot-1", storeId, categoryId: "necklaces",
      }] }),
    });
    const { items } = await claim.json() as { items: Array<{ draftId: string }> };

    const uploaded = await request(baseUrl, `/v1/drafts/${items[0]!.draftId}/media`, {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: pngHeader(1400, 1300),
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
    for (const [index, platform] of platforms.entries()) {
      await request(baseUrl, "/v1/imports/snapshot-packages", {
        method: "POST",
        headers: { "content-type": "application/zip", "idempotency-key": `source-${platform}` },
        body: createSnapshotPackage((manifest) => {
          manifest.packageId = `package-${index + 1}`;
          manifest.snapshot.snapshotId = `snapshot-${platform}`;
          const source = manifest.snapshot.source as { platform: string; productId: string };
          source.platform = platform;
          source.productId = `product-${platform}`;
        }),
      });
    }
    const storeId = await createReadyStore(baseUrl, "aliexpress-global", "neutral-store");
    const claim = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "neutral-claim" },
      body: JSON.stringify({ targets: platforms.map((platform, index) => ({
        importedProductId: `snapshot-${platform}`,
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
    await importPackage(baseUrl);
    const aliStore = await createReadyStore(baseUrl, "aliexpress-global", "ali");
    const sheinStore = await createReadyStore(baseUrl, "shein-us-marketplace", "shein");

    const claim = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "claim-1" },
      body: JSON.stringify({ targets: [aliStore, sheinStore].map((storeId) => ({
        importedProductId: "imported-snapshot-1",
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
    expect(draft.revision.content.media[0]?.assetRef).toContain(`store-media/${aliStore}/`);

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
        importedProductId: "imported-snapshot-1", storeId, categoryId: "necklaces",
      })) }),
    });
    expect(replay.status).toBe(200);
    expect((await replay.json() as { items: unknown[] }).items).toHaveLength(2);

    await request(baseUrl, "/v1/imports/snapshot-packages", {
      method: "POST",
      headers: { "content-type": "application/zip", "idempotency-key": "replacement-1" },
      body: createSnapshotPackage((manifest) => {
        manifest.packageId = "package-2";
        manifest.snapshot.snapshotId = "imported-snapshot-2";
      }),
    });
    const blocked = await request(baseUrl, `/v1/drafts/${draft.draftId}`);
    expect(await blocked.json()).toMatchObject({ status: "source_replaced" });
    const continued = await request(
      baseUrl,
      `/v1/drafts/${draft.draftId}/continue-old-snapshot`,
      { method: "POST" },
    );
    expect(await continued.json()).toMatchObject({ status: "needs_input" });
  });

  test("resumes an awaiting-connection task after the store is connected", async () => {
    const baseUrl = await startService();
    await importPackage(baseUrl);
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
        importedProductId: "imported-snapshot-1", storeId, categoryId: "necklaces",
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
        importedProductId: "imported-snapshot-1", storeId, categoryId: "necklaces",
      }] }),
    });
    expect(await resumed.json()).toMatchObject({
      items: [expect.objectContaining({ status: "drafting", draftId: expect.any(String) })],
    });
  });
});

async function startService() {
  const dataDir = await mkdtemp(join(tmpdir(), "publishing-claims-"));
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
    body: JSON.stringify({ name: key, platform }),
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

async function importPackage(baseUrl: string) {
  await request(baseUrl, "/v1/imports/snapshot-packages", {
    method: "POST",
    headers: { "content-type": "application/zip", "idempotency-key": "import-1" },
    body: createSnapshotPackage(),
  });
}

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: "Bearer publishing-secret", ...init?.headers },
  });
}

function pngHeader(width: number, height: number): Uint8Array {
  const body = new Uint8Array(24);
  body.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(body.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return body;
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
  return comparable;
}

function withoutAssetRefs(asset: Record<string, unknown>) {
  const comparable = { ...asset };
  delete comparable.assetRef;
  delete comparable.sourceAssetRef;
  return comparable;
}
