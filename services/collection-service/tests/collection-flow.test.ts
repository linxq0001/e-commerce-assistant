import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext } from "playwright-core";
import { afterEach, describe, expect, test, vi } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import { close, listen } from "../../../tests/support/http-service.js";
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
  test("collects three source platforms into the same snapshot contract and exports packages", async () => {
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
        media: expect.objectContaining({ width: 1400, height: 1400 }),
      });
    }

    const aliexpressProduct = pool.items.find(
      (item: { source: { platform: string } }) =>
        item.source.platform === "aliexpress",
    );
    const exported = await request(
      harness.baseUrl,
      `/v1/shared-products/${aliexpressProduct.sourceProductId}/snapshot-package`,
    );
    expect(exported.status).toBe(200);
    expect(exported.headers.get("content-type")).toContain("application/zip");
    const files = unzipSync(new Uint8Array(await exported.arrayBuffer()));
    const manifest = JSON.parse(strFromU8(files["manifest.json"]!));
    expect(manifest).toMatchObject({
      schemaVersion: "1.0.0",
      snapshot: {
        schemaVersion: "1.0.0",
        source: { platform: "aliexpress", productId: "3003" },
        media: [
          expect.objectContaining({ role: "main", width: 1400, height: 1400 }),
          expect.objectContaining({ role: "gallery" }),
          expect.objectContaining({ role: "gallery" }),
        ],
        variants: {
          skus: [expect.objectContaining({
            sourceSkuId: "3003-sku",
            mediaIds: ["media-1", "media-2"],
          })],
        },
      },
      assets: expect.arrayContaining([
        expect.objectContaining({ kind: "original-media" }),
        expect.objectContaining({ kind: "raw-evidence" }),
      ]),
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
    expect(
      (await json(request(harness.baseUrl, "/v1/shared-products"))).items,
    ).toHaveLength(1);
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

  test("recovers collecting items as interrupted and retries only the item", async () => {
    const harness = await startHarness();
    await connect(harness.baseUrl, "aliexpress");
    const created = await createBatch(harness.baseUrl, "restart", {
      urls: ["https://www.aliexpress.com/item/3003.html"],
    });
    const body = (await created.json()) as { batchId: string };

    harness.worker.close();
    const item = (
      await json(request(harness.baseUrl, `/v1/collection-batches/${body.batchId}`))
    ).items[0];
    await harness.mutateDatabase(
      "UPDATE collection_items SET status = 'collecting' WHERE item_id = ?",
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
    harness.worker.close();
    await harness.mutateDatabase(
      "UPDATE collection_batches SET discovery_status = 'discovering' WHERE batch_id = ?",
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

  test("waits for a supported standard category and continues after confirmation", async () => {
    const harness = await startHarness({ omitCategory: true });
    await connect(harness.baseUrl, "1688");
    const created = await createBatch(harness.baseUrl, "needs-category", {
      urls: ["https://detail.1688.com/offer/1001.html"],
    });
    const body = (await created.json()) as { batchId: string };
    await harness.worker.runUntilIdle();
    const waiting = await json(
      request(harness.baseUrl, `/v1/collection-batches/${body.batchId}`),
    );
    expect(waiting).toMatchObject({
      status: "needs_category",
      items: [expect.objectContaining({ status: "needs_category" })],
    });

    const confirmation = await request(
      harness.baseUrl,
      `/v1/collection-items/${waiting.items[0].itemId}/standard-category`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          standardCategoryId: "adult-fashion-jewelry.necklace",
        }),
      },
    );
    expect(confirmation.status).toBe(202);
    await harness.worker.runUntilIdle();
    expect(
      await json(request(harness.baseUrl, `/v1/collection-batches/${body.batchId}`)),
    ).toMatchObject({ status: "succeeded", counts: { succeeded: 1 } });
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
  const service = createCollectionService({
    dataDir,
    token: "collection-secret",
    browserSessions: boundary,
    adapters,
  });
  let worker = createCollectionWorker({ dataDir, browserSessions: boundary, adapters });
  const baseUrl = await listen(service.server);
  const harness = {
    baseUrl,
    dataDir,
    get worker() {
      return worker;
    },
    async mutateDatabase(sql: string, value: string) {
      const { DatabaseSync } = await import("node:sqlite");
      const database = new DatabaseSync(join(dataDir, "collection-service.sqlite"));
      database.prepare(sql).run(value);
      database.close();
    },
    async restartWorker() {
      worker = createCollectionWorker({ dataDir, browserSessions: boundary, adapters });
    },
  };
  resources.push({
    close: async () => {
      worker.close();
      await close(service.server);
      service.close();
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
    title: { language: platform === "1688" ? "zh-CN" : "en", text: `${platform} necklace ${productId}` },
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
