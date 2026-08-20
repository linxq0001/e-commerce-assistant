import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import { createSnapshotPackage } from "../../../tests/support/snapshot-package.js";
import type { PublishingPlatformAdapter } from "../src/publishing-browser.js";
import { createPublishingService } from "../src/service.js";
import { createPublishingWorker } from "../src/worker-runtime.js";

const resources: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => Promise.all(resources.splice(0).map((item) => item.close())));

describe("publication lifecycle", () => {
  test("publishes through the manual endpoint, syncs status, then unlocks automatic mode", async () => {
    const adapter: PublishingPlatformAdapter = {
      platform: "aliexpress-global",
      connect: vi.fn(async () => "connected" as const),
      readRules: vi.fn(async () => ({
        parserVersion: "fixture-1",
        categories: [{ id: "necklaces", label: "Necklaces" }],
        fields: [{ id: "brand", required: true, options: ["no-brand"] }],
        media: { minimumWidth: 1000, minimumHeight: 1000 },
      })),
      fillAndVerify: vi.fn(async () => ({ verified: true })),
      submit: vi.fn(async () => ({ state: "platform_processing" as const, platformProductId: "p-1" })),
      syncStatus: vi.fn(async () => ({ state: "published" as const, platformProductId: "p-1" })),
    };
    const harness = await startHarness(adapter);
    const { storeId, draftId } = await readyDraft(harness.baseUrl);

    const confirmed = await request(harness.baseUrl, `/v1/drafts/${draftId}/confirm`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "publish-1" },
      body: JSON.stringify({ confirmed: true }),
    });
    expect(confirmed.status).toBe(202);
    const { attemptId } = await confirmed.json() as { attemptId: string };

    await harness.worker.runUntilIdle();
    expect(await (await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}`)).json())
      .toMatchObject({ status: "awaiting_manual_submit" });

    await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}/manual-result`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "platform_processing", platformProductId: "p-1" }),
    });
    const submittedDraft = await (await request(
      harness.baseUrl,
      `/v1/drafts/${draftId}`,
    )).json() as { revision: { content: Record<string, unknown> & {
      skus: Array<Record<string, unknown>>;
    } } };
    const changedSku = await request(harness.baseUrl, `/v1/drafts/${draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...submittedDraft.revision.content,
        skus: submittedDraft.revision.content.skus.map((sku, index) =>
          index ? sku : { ...sku, storeSku: "changed-after-submit" }),
      }),
    });
    expect(changedSku.status).toBe(409);
    expect(await changedSku.json()).toMatchObject({ code: "submitted_sku_locked" });
    const synced = await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}/sync`, {
      method: "POST",
    });
    expect(await synced.json()).toMatchObject({ status: "published", platformProductId: "p-1" });

    const automatic = await request(harness.baseUrl, `/v1/target-stores/${storeId}/submission-mode`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "automatic", confirmed: true }),
    });
    expect(automatic.status).toBe(200);
    expect(await automatic.json()).toMatchObject({ submissionMode: "automatic" });
  });

  test("processes different stores concurrently while keeping one job per store", async () => {
    let active = 0;
    let maximumActive = 0;
    let releaseBoth!: () => void;
    const bothStarted = new Promise<void>((resolve) => { releaseBoth = resolve; });
    const adapter: PublishingPlatformAdapter = {
      platform: "aliexpress-global",
      connect: vi.fn(async () => "connected" as const),
      readRules: vi.fn(async () => ({
        parserVersion: "fixture-1",
        categories: [{ id: "necklaces", label: "Necklaces" }],
        fields: [{ id: "brand", required: true, options: ["no-brand"] }],
        media: { minimumWidth: 1000, minimumHeight: 1000 },
      })),
      fillAndVerify: vi.fn(async () => {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        if (active === 2) releaseBoth();
        await bothStarted;
        active -= 1;
        return { verified: true };
      }),
      submit: vi.fn(async () => ({ state: "platform_processing" as const })),
      syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
    };
    const harness = await startHarness(adapter);
    const first = await readyDraft(harness.baseUrl, "a");
    const second = await readyDraft(harness.baseUrl, "b");
    const attemptIds = await Promise.all([first, second].map(async ({ draftId }, index) => {
      const response = await request(harness.baseUrl, `/v1/drafts/${draftId}/confirm`, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": `publish-${index}` },
        body: JSON.stringify({ confirmed: true }),
      });
      return (await response.json() as { attemptId: string }).attemptId;
    }));

    await harness.worker.runOnce();

    expect(maximumActive).toBe(2);
    for (const attemptId of attemptIds) {
      expect(await (await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}`)).json())
        .toMatchObject({ status: "awaiting_manual_submit" });
    }
  });
});

async function startHarness(adapter: PublishingPlatformAdapter) {
  const dataDir = await mkdtemp(join(tmpdir(), "publishing-lifecycle-"));
  const adapters = {
    "aliexpress-global": adapter,
    "shein-us-marketplace": { ...adapter, platform: "shein-us-marketplace" as const },
  };
  const service = createPublishingService({
    dataDir, token: "publishing-secret", adapters, randomInventory: () => 150,
  });
  const worker = createPublishingWorker({ dataDir, adapters });
  const baseUrl = await listen(service.server);
  resources.push({ close: async () => {
    worker.close(); await close(service.server); service.close();
    await rm(dataDir, { recursive: true, force: true });
  } });
  return { baseUrl, worker };
}

async function readyDraft(baseUrl: string, suffix = "") {
  const key = suffix || "default";
  const importedProductId = suffix ? `imported-snapshot-${suffix}` : "imported-snapshot-1";
  await request(baseUrl, "/v1/imports/snapshot-packages", {
    method: "POST", headers: { "content-type": "application/zip", "idempotency-key": `import-${key}` },
    body: createSnapshotPackage(suffix ? (manifest) => {
      manifest.packageId = `package-${suffix}`;
      manifest.snapshot.snapshotId = importedProductId;
      const source = manifest.snapshot.source as { productId: string };
      source.productId = `source-product-${suffix}`;
    } : undefined),
  });
  const store = await request(baseUrl, "/v1/target-stores", {
    method: "POST", headers: { "content-type": "application/json", "idempotency-key": `store-${key}` },
    body: JSON.stringify({ name: `store-${key}`, platform: "aliexpress-global" }),
  });
  const { storeId } = await store.json() as { storeId: string };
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
  const claim = await request(baseUrl, "/v1/claims", {
    method: "POST", headers: { "content-type": "application/json", "idempotency-key": `claim-${key}` },
    body: JSON.stringify({ targets: [{ importedProductId, storeId, categoryId: "necklaces" }] }),
  });
  const { draftId } = (await claim.json() as { items: Array<{ draftId: string }> }).items[0]!;
  const draft = await (await request(baseUrl, `/v1/drafts/${draftId}`)).json() as {
    revision: { content: {
      skus: Array<Record<string, unknown>>;
      media: Array<Record<string, unknown>>;
    } };
  };
  await request(baseUrl, `/v1/drafts/${draftId}/revisions`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: { value: "Classic necklace", source: "manual" },
      description: { value: "Fashion necklace", source: "manual" },
      dynamicFields: { brand: { value: "no-brand", source: "platform_rule" } },
      skus: draft.revision.content.skus.map((sku) => ({
        ...sku, price: { amount: "19.99", currency: "USD", confirmed: true },
      })),
      defaults: { shipFrom: "US", warehouse: "default", currency: "USD", logisticsTemplate: "standard", serviceTemplate: "standard" },
      media: draft.revision.content.media,
    }),
  });
  return { storeId, draftId };
}

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: "Bearer publishing-secret", ...init?.headers },
  });
}
