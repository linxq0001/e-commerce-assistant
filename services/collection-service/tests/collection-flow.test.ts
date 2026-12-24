import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext } from "playwright-core";
import { afterEach, describe, expect, test, vi } from "vitest";
import { openAsyncServiceDatabase } from "@commerce/service-runtime";
import { close, listen } from "../../../tests/support/http-service.js";
import { collectionServiceDefinition } from "../src/definition.js";
import type {
  BrowserSessionBoundary,
  CapturedProduct,
  CollectionSourceAdapter,
  SourcePlatform,
} from "../src/browser-session.js";
import { createCollectionService } from "../src/service.js";
import { createCollectionWorker } from "../src/worker-runtime.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("durable collection flow", () => {
  test("looks up multiple batches and rejects invalid lookup requests", async () => {
    const harness = await startHarness();
    const response = await createBatch(harness.baseUrl, "lookup-batch", { urls: ["https://detail.1688.com/offer/1001.html"] });
    const { batchId } = await response.json() as { batchId: string };
    const lookup = await request(harness.baseUrl, "/v1/collection-batches/lookup", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ batchIds: [batchId, "missing"] }),
    });
    expect(lookup.status).toBe(200);
    const body = await lookup.json() as { items: Array<{ batchId: string }> };
    expect(body.items.map((batch) => batch.batchId)).toEqual([batchId]);
    const invalid = await request(harness.baseUrl, "/v1/collection-batches/lookup", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ batchIds: [1] }),
    });
    expect(invalid.status).toBe(400);
  });
  test("does not start another worker cycle while a capture is pending", async () => {
    const harness = await startHarness();
    await connectAll(harness.baseUrl);
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const original = harness.adapters["1688"].captureProduct;
    harness.adapters["1688"].captureProduct = async (context, url) => {
      entered();
      await gate;
      return original(context, url);
    };
    await createBatch(harness.baseUrl, "first-cycle", { urls: ["https://detail.1688.com/offer/1001.html"] });
    const first = harness.worker.runOnce();
    await started;
    try {
      await createBatch(harness.baseUrl, "second-cycle", { urls: ["https://us.shein.com/Minimal-Necklace-p-2002.html"] });
      expect(await harness.worker.runOnce()).toBe(false);
    } finally {
      release();
      await first;
    }
    await harness.worker.runUntilIdle();
  });
  test("collects three source platforms with local image and video resources", async () => {
    const harness = await startHarness();
    await connectAll(harness.baseUrl);

    const response = await createBatch(harness.baseUrl, "three-platforms", {
      urls: [
        "https://detail.1688.com/offer/1001.html?spm=tracking",
        "https://us.shein.com/Minimal-Necklace-p-2002.html?src_identifier=st",
        "https://www.aliexpress.com/item/3003.html?gatewayAdapt=glo2usa",
      ],
    });
    expect(response.status).toBe(201);
    const created = (await response.json()) as { batchId: string };

    await harness.worker.runUntilIdle();

    const batch = await json(
      request(harness.baseUrl, `/v1/collection-batches/${created.batchId}`),
    );
    expect(batch).toMatchObject({
      status: "succeeded",
      counts: { succeeded: 3, failed: 0, duplicate: 0 },
    });

    const pool = await json(request(harness.baseUrl, "/v1/shared-products"));
    expect(pool.items).toHaveLength(3);
    const compact = await json(request(harness.baseUrl, "/v1/shared-products?view=pool&limit=1&offset=1"));
    expect(compact.items).toHaveLength(1);
    expect(compact.items[0]).toMatchObject({ imageCount: 4, sourceProductId: pool.items[1].sourceProductId, skuCount: 1 });
    expect(compact.items[0].media).not.toHaveProperty("storagePath");
    expect(compact.items[0]).not.toHaveProperty("skus");
    expect(
      new Set(
        pool.items.map(
          (item: { source: { platform: string } }) => item.source.platform,
        ),
      ),
    ).toEqual(new Set(["aliexpress", "shein", "1688"]));
    for (const item of pool.items) {
      expect(item).toMatchObject({
        standardCategoryId: "adult-fashion-jewelry.necklace",
        skuCount: 1,
        imageCount: 4,
        videoCount: 1,
        media: expect.objectContaining({ width: 1400, height: 1400 }),
      });
      expect(item.resources).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "image", resourceRef: expect.stringMatching(/^skc\//) }),
        expect.objectContaining({ kind: "video", resourceRef: expect.stringMatching(/^skc\//) }),
      ]));
    }
    const rootCategory = await json(request(
      harness.baseUrl,
      "/v1/shared-products?standardCategoryId=adult-fashion-jewelry",
    ));
    expect(rootCategory.items).toHaveLength(3);
    const otherCategory = await json(request(
      harness.baseUrl,
      "/v1/shared-products?standardCategoryId=women-shoes",
    ));
    expect(otherCategory.items).toHaveLength(0);
    const exactOffer = await json(request(
      harness.baseUrl,
      "/v1/shared-products?platform=1688&platformProductId=1001&archived=false",
    ));
    expect(exactOffer.items).toEqual([
      expect.objectContaining({ source: expect.objectContaining({ platform: "1688", productId: "1001" }) }),
    ]);
    const partialOffer = await json(request(
      harness.baseUrl,
      "/v1/shared-products?platform=1688&platformProductId=100",
    ));
    expect(partialOffer.items).toEqual([]);
    const product = await json(request(
      harness.baseUrl,
      `/v1/shared-products/${pool.items[0].sourceProductId}`,
    ));
    expect(product).toMatchObject({
      source: {
        platform: expect.any(String),
        productId: expect.any(String),
        canonicalUrl: expect.stringMatching(/^https:\/\//),
        submittedUrl: expect.stringMatching(/^https:\/\//),
        parserVersion: expect.any(String),
      },
      title: { language: expect.any(String), text: expect.any(String) },
      standardCategoryId: "adult-fashion-jewelry.necklace",
      attributes: [{ name: "Material", value: "Alloy" }],
      variants: {
        axes: [],
        skus: [expect.objectContaining({
          sourceSkuId: expect.any(String),
          enabled: true,
          imageResourceIds: expect.any(Array),
        })],
      },
      purchasePrice: {
        money: { amount: "2.50", currency: expect.any(String) },
        basis: "non_discounted_unit",
      },
      qualityIssues: [expect.objectContaining({
        code: "original_media_low_resolution",
        resourceId: expect.any(String),
      })],
      collectedAt: expect.any(String),
      evidence: [expect.objectContaining({ evidenceId: "evidence-1" })],
    });
  });

  test("deduplicates normalized URLs and replays a batch idempotently", async () => {
    const harness = await startHarness();
    await connect(harness.baseUrl, "1688");
    const first = await createBatch(harness.baseUrl, "same-request", {
      urls: ["https://detail.1688.com/offer/1001.html"],
    });
    const firstBody = (await first.json()) as { batchId: string; idempotent: boolean };

    const replay = await createBatch(harness.baseUrl, "same-request", {
      urls: ["https://detail.1688.com/offer/1001.html"],
    });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ ...firstBody, idempotent: true });

    await harness.worker.runUntilIdle();
    expect(harness.adapters["1688"].captureProduct).toHaveBeenCalledOnce();
    const duplicateBatch = await createBatch(harness.baseUrl, "new-request", {
      urls: ["https://m.1688.com/offer/1001.html?share_token=abc"],
    });
    const duplicateBody = (await duplicateBatch.json()) as { batchId: string };
    await harness.worker.runUntilIdle();

    expect(
      await json(
        request(
          harness.baseUrl,
          `/v1/collection-batches/${duplicateBody.batchId}`,
        ),
      ),
    ).toMatchObject({ status: "succeeded", counts: { duplicate: 1 } });
    expect(harness.adapters["1688"].captureProduct).toHaveBeenCalledOnce();
    expect(
      (await json(request(harness.baseUrl, "/v1/shared-products"))).items,
    ).toHaveLength(1);
  });

  test("returns a not-found response when an asset file is missing without stopping the service", async () => {
    const harness = await startHarness();
    await connect(harness.baseUrl, "1688");
    const created = await createBatch(harness.baseUrl, "missing-asset", {
      urls: ["https://detail.1688.com/offer/1001.html"],
    });
    expect(created.status).toBe(201);
    await harness.worker.runUntilIdle();
    const pool = await json(request(harness.baseUrl, "/v1/shared-products"));
    const product = await json(request(
      harness.baseUrl,
      `/v1/shared-products/${pool.items[0].sourceProductId}`,
    ));
    const resource = product.resources.find((entry: { kind: string }) => entry.kind === "image");
    expect(resource).toBeDefined();
    await rm(join(harness.dataDir, resource.storagePath), { force: true });

    const missing = await request(
      harness.baseUrl,
      `/v1/shared-products/${product.sourceProductId}/assets?ref=${encodeURIComponent(resource.resourceRef)}`,
    );
    expect(missing.status).toBe(404);
    expect((await request(harness.baseUrl, "/v1/health")).status).toBe(200);
  });

  test("rejects search URLs and caps list discovery at 100 direct products", async () => {
    const harness = await startHarness({ discoveredCount: 120 });
    await connect(harness.baseUrl, "shein");

    const rejected = await createBatch(harness.baseUrl, "search", {
      listUrl: "https://us.shein.com/pdsearch/necklace/",
    });
    expect(rejected.status).toBe(422);
    expect(await rejected.json()).toMatchObject({ code: "unsupported_source_url" });

    const accepted = await createBatch(harness.baseUrl, "bounded-list", {
      listUrl: "https://us.shein.com/Women-Jewelry-c-3634.html",
    });
    const acceptedBody = (await accepted.json()) as { batchId: string };
    await harness.worker.runUntilIdle();

    const batch = await json(
      request(harness.baseUrl, `/v1/collection-batches/${acceptedBody.batchId}`),
    );
    expect(batch).toMatchObject({
      status: "succeeded",
      capped: true,
      discoveredCount: 100,
      counts: { succeeded: 100 },
    });
  });

  test("completes a list batch that discovers no products", async () => {
    const harness = await startHarness({ discoveredCount: 0 });
    await connect(harness.baseUrl, "shein");
    const created = await createBatch(harness.baseUrl, "empty-list", {
      listUrl: "https://us.shein.com/Women-Jewelry-c-3634.html",
    });
    const { batchId } = (await created.json()) as { batchId: string };

    await harness.worker.runUntilIdle();

    expect(await json(request(harness.baseUrl, `/v1/collection-batches/${batchId}`)))
      .toMatchObject({
        status: "succeeded",
        discoveryStatus: "completed",
        discoveredCount: 0,
        items: [],
      });
  });

  test("recovers collecting items as interrupted and retries only the item", async () => {
    const harness = await startHarness();
    await connect(harness.baseUrl, "aliexpress");
    const created = await createBatch(harness.baseUrl, "restart", {
      urls: ["https://www.aliexpress.com/item/3003.html"],
    });
    const body = (await created.json()) as { batchId: string };

    await harness.worker.close();
    const item = (
      await json(request(harness.baseUrl, `/v1/collection-batches/${body.batchId}`))
    ).items[0];
    await harness.mutateDatabase(
      "UPDATE collection_items SET status = 'collecting' WHERE item_id = $1",
      item.itemId,
    );
    await harness.restartWorker();

    const interrupted = await json(
      request(harness.baseUrl, `/v1/collection-batches/${body.batchId}`),
    );
    expect(interrupted.items[0]).toMatchObject({ status: "interrupted" });

    const retry = await request(
      harness.baseUrl,
      `/v1/collection-items/${item.itemId}/retry`,
      { method: "POST" },
    );
    expect(retry.status).toBe(202);
    await harness.worker.runUntilIdle();
    expect(
      await json(request(harness.baseUrl, `/v1/collection-batches/${body.batchId}`)),
    ).toMatchObject({ status: "succeeded", counts: { succeeded: 1 } });
  });

  test("recovers an interrupted list discovery from its persisted cursor", async () => {
    const harness = await startHarness({ discoveredCount: 2 });
    await connect(harness.baseUrl, "shein");
    const created = await createBatch(harness.baseUrl, "list-restart", {
      listUrl: "https://us.shein.com/Women-Jewelry-c-3634.html",
    });
    const { batchId } = (await created.json()) as { batchId: string };
    await harness.worker.close();
    await harness.mutateDatabase(
      "UPDATE collection_batches SET discovery_status = 'discovering' WHERE batch_id = $1",
      batchId,
    );

    await harness.restartWorker();
    expect(await json(request(harness.baseUrl, `/v1/collection-batches/${batchId}`)))
      .toMatchObject({ discoveryStatus: "queued" });
    await harness.worker.runUntilIdle();
    expect(await json(request(harness.baseUrl, `/v1/collection-batches/${batchId}`)))
      .toMatchObject({ status: "succeeded", discoveredCount: 2 });
  });

  test("reports a fully cancelled batch as cancelled", async () => {
    const harness = await startHarness();
    const created = await createBatch(harness.baseUrl, "cancelled", {
      urls: ["https://detail.1688.com/offer/1001.html"],
    });
    const { batchId } = (await created.json()) as { batchId: string };
    const batch = await json(request(harness.baseUrl, `/v1/collection-batches/${batchId}`));
    const cancelled = await request(
      harness.baseUrl,
      `/v1/collection-items/${batch.items[0].itemId}/cancel`,
      { method: "POST" },
    );

    expect(cancelled.status).toBe(200);
    expect(await json(request(harness.baseUrl, `/v1/collection-batches/${batchId}`)))
      .toMatchObject({ status: "cancelled", counts: { cancelled: 1 } });
  });

  test("collects a non-jewelry product without an internal standard category", async () => {
    const harness = await startHarness({ omitCategory: true });
    await connect(harness.baseUrl, "1688");
    const created = await createBatch(harness.baseUrl, "needs-category", {
      urls: ["https://detail.1688.com/offer/1001.html"],
    });
    const body = (await created.json()) as { batchId: string };
    await harness.worker.runUntilIdle();
    const completed = await json(
      request(harness.baseUrl, `/v1/collection-batches/${body.batchId}`),
    );
    expect(completed).toMatchObject({
      status: "succeeded",
      items: [expect.objectContaining({ status: "succeeded" })],
    });
    const pool = await json(request(harness.baseUrl, "/v1/shared-products"));
    expect(pool.items).toHaveLength(1);
    expect(pool.items[0].source.sourceCategory).toEqual({
      id: "1031910",
      name: "童凉鞋",
      path: ["童鞋", "童凉鞋"],
    });
    const product = await json(request(
      harness.baseUrl,
      `/v1/shared-products/${pool.items[0].sourceProductId}`,
    ));
    expect(product.standardCategoryId).toBeUndefined();
    expect(product.attributes).toEqual([
      expect.objectContaining({ name: "Material", value: "Alloy" }),
    ]);
  });

  test("physically deletes shared products with their stored resources", async () => {
    const harness = await startHarness();
    await connectAll(harness.baseUrl);
    const created = await createBatch(harness.baseUrl, "delete-products", {
      urls: [
        "https://detail.1688.com/offer/1001.html",
        "https://us.shein.com/Minimal-Necklace-p-2002.html",
      ],
    });
    expect(created.status).toBe(201);
    await harness.worker.runUntilIdle();

    const pool = await json(request(harness.baseUrl, "/v1/shared-products"));
    expect(pool.items).toHaveLength(2);
    const removeId = pool.items[0].sourceProductId as string;
    const detail = await json(request(
      harness.baseUrl,
      `/v1/shared-products/${removeId}`,
    ));
    const storedPaths = [
      ...detail.resources.map((resource: { storagePath: string }) => resource.storagePath),
      ...detail.evidence.map((evidence: { storagePath: string }) => evidence.storagePath),
    ];
    expect(storedPaths.length).toBeGreaterThan(0);

    const response = await request(harness.baseUrl, "/v1/shared-products/delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourceProductIds: [removeId, "missing-product"] }),
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      deleted: [removeId],
      missing: ["missing-product"],
    });

    const remaining = await json(request(harness.baseUrl, "/v1/shared-products"));
    expect(remaining.items).toHaveLength(1);
    expect(
      remaining.items.map((item: { sourceProductId: string }) => item.sourceProductId),
    ).not.toContain(removeId);
    expect(
      (await request(harness.baseUrl, `/v1/shared-products/${removeId}`)).status,
    ).toBe(404);
    for (const storagePath of storedPaths) {
      expect(existsSync(join(harness.dataDir, storagePath))).toBe(false);
    }
  });

  test("rejects a shared product deletion without product ids", async () => {
    const harness = await startHarness();
    const response = await request(harness.baseUrl, "/v1/shared-products/delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourceProductIds: [] }),
    });
    expect(response.status).toBe(400);
  });
});

async function startHarness(
  options: { discoveredCount?: number; omitCategory?: boolean } = {},
) {
  const dataDir = await mkdtemp(join(tmpdir(), "collection-flow-test-"));
  const boundary: BrowserSessionBoundary = {
    openPersistentContext: vi.fn(async () => ({ close: vi.fn() }) as unknown as BrowserContext),
  };
  const adapters = createAdapters(
    options.discoveredCount ?? 0,
    options.omitCategory ?? false,
  );
  const service = await createCollectionService({
    dataDir,
    token: "collection-secret",
    browserSessions: boundary,
    adapters,
  });
  let worker = await createCollectionWorker({ dataDir, browserSessions: boundary, adapters });
  const baseUrl = await listen(service.server);
  const harness = {
    adapters,
    baseUrl,
    dataDir,
    get worker() {
      return worker;
    },
    async mutateDatabase(sql: string, value: string) {
      const database = await openAsyncServiceDatabase(collectionServiceDefinition, { dataDir });
      await database.execute(sql, [value]);
      await database.close();
    },
    async restartWorker() {
      worker = await createCollectionWorker({ dataDir, browserSessions: boundary, adapters });
    },
  };
  resources.push({
    close: async () => {
      await worker.close();
      await close(service.server);
      await service.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  });
  return harness;
}

function createAdapters(discoveredCount: number, omitCategory: boolean) {
  const create = (platform: SourcePlatform): CollectionSourceAdapter => ({
    platform,
    connect: vi.fn(async () => "connected" as const),
    captureProduct: vi.fn(async (_context, url) =>
      fixtureProduct(platform, url, omitCategory),
    ),
    discoverProducts: vi.fn(async () => ({
      productUrls: Array.from({ length: discoveredCount }, (_, index) =>
        `https://us.shein.com/Fixture-Necklace-p-${10_000 + index}.html`,
      ),
    })),
  });
  return {
    "1688": create("1688"),
    shein: create("shein"),
    aliexpress: create("aliexpress"),
  };
}

function fixtureProduct(
  platform: SourcePlatform,
  url: string,
  omitCategory: boolean,
): CapturedProduct {
  const productId = /(?:offer\/|p-|item\/)(\d+)/.exec(url)?.[1] ?? "unknown";
  return {
    productId,
    canonicalUrl:
      platform === "1688"
        ? `https://detail.1688.com/offer/${productId}.html`
        : platform === "shein"
          ? `https://us.shein.com/product-p-${productId}.html`
          : `https://www.aliexpress.com/item/${productId}.html`,
    title: { language: platform === "1688" ? "zh-CN" : "en", text: omitCategory ? `children sandals ${productId}` : `${platform} necklace ${productId}` },
    ...(omitCategory ? { sourceCategory: { id: "1031910", name: "童凉鞋", path: ["童鞋", "童凉鞋"] } } : {}),
    ...(!omitCategory
      ? { standardCategoryId: "adult-fashion-jewelry.necklace" as const }
      : {}),
    attributes: [{ name: "Material", value: "Alloy" }],
    variants: {
      axes: [],
      skus: [{
        sourceSkuId: `${productId}-sku`,
        enabled: true,
        selections: [],
        mediaCandidateIndexes: [0, 2],
      }],
    },
    priceCandidates: [
      { amount: "2.50", currency: platform === "1688" ? "CNY" : "USD", executable: true, discounted: false },
      { amount: "1.25", currency: platform === "1688" ? "CNY" : "USD", executable: true, discounted: true },
    ],
    mediaCandidates: [
      {
        url: `https://images.example/${platform}/${productId}-thumb.jpg`,
        role: "main",
        width: 200,
        height: 200,
        mimeType: "image/jpeg",
        body: new Uint8Array([0xff, 0xd8, 1]),
        logicalId: "main",
      },
      {
        url: `https://images.example/${platform}/${productId}.jpg`,
        role: "main",
        width: 1400,
        height: 1400,
        mimeType: "image/jpeg",
        body: new Uint8Array([0xff, 0xd8, 2, 3]),
        logicalId: "main",
      },
      {
        url: `https://images.example/${platform}/${productId}-gallery-a.jpg`,
        role: "gallery",
        width: 1200,
        height: 1000,
        mimeType: "image/jpeg",
        body: new Uint8Array([0xff, 0xd8, 4]),
        logicalId: "gallery-a",
      },
      {
        url: `https://images.example/${platform}/${productId}-gallery-b.jpg`,
        role: "gallery",
        width: 1100,
        height: 1100,
        mimeType: "image/jpeg",
        body: new Uint8Array([0xff, 0xd8, 5]),
        logicalId: "gallery-b",
      },
    ],
    videoCandidates: [{
      url: `https://videos.example/${platform}/${productId}.mp4`,
      mimeType: "video/mp4",
      body: new Uint8Array([0, 0, 0, 0, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]),
    }],
    rawEvidence: new TextEncoder().encode(JSON.stringify({ platform, productId })),
  };
}

async function connectAll(baseUrl: string) {
  for (const platform of ["1688", "shein", "aliexpress"] as const) {
    await connect(baseUrl, platform);
  }
}

async function connect(baseUrl: string, platform: SourcePlatform) {
  const response = await request(baseUrl, `/v1/collection-connections/${platform}`, {
    method: "POST",
  });
  expect(response.status).toBe(200);
}

function createBatch(baseUrl: string, key: string, body: unknown) {
  return request(baseUrl, "/v1/collection-batches", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify(body),
  });
}

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      authorization: "Bearer collection-secret",
      ...init?.headers,
    },
  });
}

async function json(response: Promise<Response>) {
  // Test helpers intentionally preserve arbitrary endpoint response shapes.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (await (await response).json()) as any;
}
