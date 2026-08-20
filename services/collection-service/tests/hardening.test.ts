import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { BrowserContext } from "playwright-core";
import { afterEach, describe, expect, test, vi } from "vitest";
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

describe("collection service hardening", () => {
  test("filters and paginates a ten-thousand-product pool before applying the limit", async () => {
    const harness = await startHarness();
    const database = new DatabaseSync(join(harness.dataDir, "collection-service.sqlite"));
    const insertProduct = database.prepare(`
      INSERT INTO source_products (
        source_product_id, platform, platform_product_id, active_snapshot_id,
        archived, created_at
      ) VALUES (?, ?, ?, ?, 0, ?)
    `);
    const insertSnapshot = database.prepare(`
      INSERT INTO product_snapshots (
        snapshot_id, source_product_id, snapshot_json, created_at
      ) VALUES (?, ?, ?, ?)
    `);
    database.exec("BEGIN IMMEDIATE;");
    const insert = (index: number, platform: SourcePlatform) => {
      const sourceProductId = `product-${index}`;
      const snapshotId = `snapshot-${index}`;
      insertProduct.run(
        sourceProductId,
        platform,
        String(index),
        snapshotId,
        "2026-08-20T00:00:00.000Z",
      );
      insertSnapshot.run(
        snapshotId,
        sourceProductId,
        JSON.stringify(minimalSnapshot(platform, String(index))),
        "2026-08-20T00:00:00.000Z",
      );
    };
    insert(0, "shein");
    for (let index = 1; index < 10_000; index += 1) insert(index, "1688");
    database.exec("COMMIT;");
    database.close();

    const response = await request(
      harness.baseUrl,
      "/v1/shared-products?platform=shein&limit=20",
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      items: [expect.objectContaining({ sourceProductId: "product-0" })],
    });
  });

  test("uses one context and at most three pages per source while sources progress independently", async () => {
    const activePages = { "1688": 0, shein: 0, aliexpress: 0 };
    const maximumPages = { "1688": 0, shein: 0, aliexpress: 0 };
    const activeContexts = { "1688": 0, shein: 0, aliexpress: 0 };
    const maximumContexts = { "1688": 0, shein: 0, aliexpress: 0 };
    let activeSources = 0;
    let maximumSources = 0;
    const boundary: BrowserSessionBoundary = {
      openPersistentContext: vi.fn(async (
        { platform }: Parameters<BrowserSessionBoundary["openPersistentContext"]>[0],
      ) => {
        activeContexts[platform] += 1;
        maximumContexts[platform] = Math.max(
          maximumContexts[platform],
          activeContexts[platform],
        );
        return {
          close: vi.fn(async () => {
            activeContexts[platform] -= 1;
          }),
        } as unknown as BrowserContext;
      }),
    };
    const createAdapter = (platform: SourcePlatform): CollectionSourceAdapter => ({
      platform,
      connect: vi.fn(async () => "connected" as const),
      captureProduct: vi.fn(async (_context, url) => {
        activePages[platform] += 1;
        maximumPages[platform] = Math.max(maximumPages[platform], activePages[platform]);
        if (activePages[platform] === 1) {
          activeSources += 1;
          maximumSources = Math.max(maximumSources, activeSources);
        }
        await new Promise((resolve) => setTimeout(resolve, 8));
        activePages[platform] -= 1;
        if (activePages[platform] === 0) activeSources -= 1;
        return fixtureProduct(platform, url);
      }),
      discoverProducts: vi.fn(),
    });
    const adapters = {
      "1688": createAdapter("1688"),
      shein: createAdapter("shein"),
      aliexpress: createAdapter("aliexpress"),
    };
    const harness = await startHarness(boundary, adapters);
    await connect(harness.baseUrl, "1688");
    await connect(harness.baseUrl, "shein");
    maximumContexts["1688"] = 0;
    maximumContexts.shein = 0;
    const urls = [
      ...Array.from({ length: 8 }, (_, index) =>
        `https://detail.1688.com/offer/${1_000 + index}.html`,
      ),
      ...Array.from({ length: 8 }, (_, index) =>
        `https://us.shein.com/Necklace-p-${2_000 + index}.html`,
      ),
    ];
    const response = await request(harness.baseUrl, "/v1/collection-batches", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "parallel" },
      body: JSON.stringify({ urls }),
    });
    expect(response.status).toBe(201);
    await harness.worker.runUntilIdle();

    expect(maximumPages["1688"]).toBe(3);
    expect(maximumPages.shein).toBe(3);
    expect(maximumContexts["1688"]).toBe(1);
    expect(maximumContexts.shein).toBe(1);
    expect(maximumSources).toBeGreaterThanOrEqual(2);
    const operations = JSON.stringify(
      await (await request(harness.baseUrl, "/v1/operations")).json(),
    );
    expect(operations).toContain("product_snapshot_captured");
    expect(operations).not.toContain("collection-secret");
    expect(operations).not.toMatch(/cookie|password/i);
  });
});

async function startHarness(
  boundary: BrowserSessionBoundary = {
    openPersistentContext: vi.fn(async () => ({ close: vi.fn() }) as unknown as BrowserContext),
  },
  adapters?: Record<SourcePlatform, CollectionSourceAdapter>,
) {
  const dataDir = await mkdtemp(join(tmpdir(), "collection-hardening-test-"));
  const actualAdapters = adapters ?? defaultAdapters();
  const service = createCollectionService({
    dataDir,
    token: "collection-secret",
    browserSessions: boundary,
    adapters: actualAdapters,
  });
  const worker = createCollectionWorker({
    dataDir,
    browserSessions: boundary,
    adapters: actualAdapters,
  });
  const baseUrl = await listen(service.server);
  resources.push({
    close: async () => {
      worker.close();
      await close(service.server);
      service.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  });
  return { baseUrl, dataDir, worker };
}

function defaultAdapters() {
  const create = (platform: SourcePlatform): CollectionSourceAdapter => ({
    platform,
    connect: vi.fn(async () => "connected" as const),
    captureProduct: vi.fn(async (_context, url) => fixtureProduct(platform, url)),
    discoverProducts: vi.fn(),
  });
  return { "1688": create("1688"), shein: create("shein"), aliexpress: create("aliexpress") };
}

function fixtureProduct(platform: SourcePlatform, url: string): CapturedProduct {
  const id = /(?:offer\/|p-)(\d+)/.exec(url)![1]!;
  return {
    productId: id,
    canonicalUrl: url,
    title: { language: "en", text: `Necklace ${id}` },
    standardCategoryId: "adult-fashion-jewelry.necklace",
    attributes: [],
    variants: { axes: [], skus: [{ sourceSkuId: `${id}-sku`, enabled: true, selections: [] }] },
    priceCandidates: [],
    mediaCandidates: [{
      url: `https://img.example/${id}.jpg`, role: "main", width: 1200, height: 1200,
      mimeType: "image/jpeg", body: new Uint8Array([0xff, 0xd8, Number(id) % 255]),
    }],
    rawEvidence: new TextEncoder().encode(`{"id":"${id}"}`),
  };
}

function minimalSnapshot(platform: SourcePlatform, id: string) {
  return {
    source: { platform, productId: id },
    standardCategoryId: "adult-fashion-jewelry.necklace",
    content: { sourceTitle: { language: "en", text: `Necklace ${id}` } },
    media: [{ assetRef: "media/main.jpg", width: 1200, height: 1200 }],
    variants: { skus: [{ sourceSkuId: `${id}-sku` }] },
    qualityIssues: [],
  };
}

async function connect(baseUrl: string, platform: SourcePlatform) {
  expect(
    (await request(baseUrl, `/v1/collection-connections/${platform}`, { method: "POST" })).status,
  ).toBe(200);
}

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: "Bearer collection-secret", ...init?.headers },
  });
}
