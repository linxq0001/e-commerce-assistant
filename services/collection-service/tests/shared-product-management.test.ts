import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext } from "playwright-core";
import { afterEach, describe, expect, test, vi } from "vitest";
import { strFromU8, unzipSync } from "fflate";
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

describe("shared product management", () => {
  test("recollects a correction as a replacement while retaining immutable history", async () => {
    let revision = 0;
    const harness = await startHarness((platform, url) => {
      revision += 1;
      return fixtureProduct(platform, url, `Necklace revision ${revision}`);
    });
    await connect(harness.baseUrl, "1688");
    await collect(harness, "https://detail.1688.com/offer/1001.html", "initial");
    const original = (await pool(harness.baseUrl))[0];

    const rejected = await request(
      harness.baseUrl,
      `/v1/shared-products/${original.sourceProductId}/corrections`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "empty-reason" },
        body: JSON.stringify({ reason: "" }),
      },
    );
    expect(rejected.status).toBe(400);

    const correction = await request(
      harness.baseUrl,
      `/v1/shared-products/${original.sourceProductId}/corrections`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "correction-1" },
        body: JSON.stringify({ reason: "The original parser selected a stale title." }),
      },
    );
    expect(correction.status).toBe(202);
    await harness.worker.runUntilIdle();

    const current = (await pool(harness.baseUrl))[0];
    expect(current.activeSnapshotId).not.toBe(original.activeSnapshotId);
    const history = await json(
      request(
        harness.baseUrl,
        `/v1/shared-products/${original.sourceProductId}/snapshots`,
      ),
    );
    expect(history.items).toEqual([
      expect.objectContaining({
        snapshotId: current.activeSnapshotId,
        supersedesSnapshotId: original.activeSnapshotId,
        correctionReason: "The original parser selected a stale title.",
      }),
      expect.objectContaining({ snapshotId: original.activeSnapshotId }),
    ]);

    const comparison = await json(
      request(
        harness.baseUrl,
        `/v1/shared-products/${original.sourceProductId}/snapshot-comparison?from=${original.activeSnapshotId}&to=${current.activeSnapshotId}`,
      ),
    );
    expect(comparison.changedSections).toContain("content");

    const archive = await request(
      harness.baseUrl,
      `/v1/shared-products/${original.sourceProductId}/snapshot-package`,
    );
    const files = unzipSync(new Uint8Array(await archive.arrayBuffer()));
    const manifest = JSON.parse(strFromU8(files["manifest.json"]!));
    expect(manifest.supersedesSnapshotId).toBe(original.activeSnapshotId);
  });

  test("keeps the active snapshot when corrective capture fails", async () => {
    let shouldFail = false;
    const harness = await startHarness((platform, url) => {
      if (shouldFail) throw new Error("fixture source unavailable");
      return fixtureProduct(platform, url, "Stable necklace");
    });
    await connect(harness.baseUrl, "1688");
    await collect(harness, "https://detail.1688.com/offer/1001.html", "initial");
    const original = (await pool(harness.baseUrl))[0];
    shouldFail = true;

    await request(
      harness.baseUrl,
      `/v1/shared-products/${original.sourceProductId}/corrections`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "correction-fails" },
        body: JSON.stringify({ reason: "Check suspected bad capture" }),
      },
    );
    await harness.worker.runUntilIdle();

    expect((await pool(harness.baseUrl))[0].activeSnapshotId).toBe(
      original.activeSnapshotId,
    );
  });

  test("rejects stale or overlapping corrective collections", async () => {
    const harness = await startHarness((platform, url) =>
      fixtureProduct(platform, url, "Corrected necklace"),
    );
    await connect(harness.baseUrl, "1688");
    await collect(harness, "https://detail.1688.com/offer/1001.html", "initial-stale");
    const original = (await pool(harness.baseUrl))[0];
    const correction = await request(
      harness.baseUrl,
      `/v1/shared-products/${original.sourceProductId}/corrections`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "stale-correction" },
        body: JSON.stringify({ reason: "Verify a possible stale capture" }),
      },
    );
    const { batchId } = await correction.json() as { batchId: string };
    await harness.mutateDatabase((database) => {
      database.prepare(`
        INSERT INTO product_snapshots (
          snapshot_id, source_product_id, snapshot_json, created_at
        ) SELECT 'concurrent-snapshot', source_product_id, snapshot_json,
          '2026-08-20T11:00:00.000Z'
        FROM product_snapshots WHERE snapshot_id = ?
      `).run(original.activeSnapshotId);
      database.prepare(`
        UPDATE source_products SET active_snapshot_id = 'concurrent-snapshot'
        WHERE source_product_id = ?
      `).run(original.sourceProductId);
    });

    await harness.worker.runUntilIdle();

    expect((await pool(harness.baseUrl))[0].activeSnapshotId).toBe("concurrent-snapshot");
    expect(await json(request(harness.baseUrl, `/v1/collection-batches/${batchId}`)))
      .toMatchObject({ status: "failed", counts: { failed: 1 } });

    const retryBlocked = await request(
      harness.baseUrl,
      `/v1/shared-products/${original.sourceProductId}/corrections`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "overlap" },
        body: JSON.stringify({ reason: "Do not overlap a retryable correction" }),
      },
    );
    expect(retryBlocked.status).toBe(409);
  });

  test("explains cross-platform duplicate hints without merging or deleting products", async () => {
    const harness = await startHarness((platform, url) =>
      fixtureProduct(platform, url, "Minimal alloy necklace"),
    );
    await connect(harness.baseUrl, "1688");
    await connect(harness.baseUrl, "shein");
    await collect(harness, "https://detail.1688.com/offer/1001.html", "source-a");
    await collect(harness, "https://us.shein.com/Minimal-Necklace-p-2002.html", "source-b");

    const hints = await json(request(harness.baseUrl, "/v1/duplicate-hints"));
    expect(hints.items).toEqual([
      expect.objectContaining({
        evidence: expect.arrayContaining([
          expect.objectContaining({ signal: "identical_original_media" }),
          expect.objectContaining({ signal: "similar_source_title" }),
        ]),
        decision: "pending",
      }),
    ]);
    const hint = hints.items[0];

    const decision = await request(
      harness.baseUrl,
      `/v1/duplicate-hints/${hint.hintId}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision: "ignored" }),
      },
    );
    expect(decision.status).toBe(200);
    expect((await json(request(harness.baseUrl, "/v1/duplicate-hints"))).items[0])
      .toMatchObject({ decision: "ignored" });
    expect(await pool(harness.baseUrl)).toHaveLength(2);

    const product = (await pool(harness.baseUrl))[0];
    const archived = await request(
      harness.baseUrl,
      `/v1/shared-products/${product.sourceProductId}/archive`,
      { method: "POST" },
    );
    expect(archived.status).toBe(200);
    expect((await pool(harness.baseUrl, "?archived=true"))).toEqual([
      expect.objectContaining({ sourceProductId: product.sourceProductId, archived: true }),
    ]);
    expect(await pool(harness.baseUrl)).toHaveLength(2);
  });
});

async function startHarness(
  capture: (platform: SourcePlatform, url: string) => CapturedProduct,
) {
  const dataDir = await mkdtemp(join(tmpdir(), "shared-product-management-test-"));
  const boundary: BrowserSessionBoundary = {
    openPersistentContext: vi.fn(async () => ({ close: vi.fn() }) as unknown as BrowserContext),
  };
  const createAdapter = (platform: SourcePlatform): CollectionSourceAdapter => ({
    platform,
    connect: vi.fn(async () => "connected" as const),
    captureProduct: vi.fn(async (_context, url) => capture(platform, url)),
    discoverProducts: vi.fn(),
  });
  const adapters = {
    "1688": createAdapter("1688"),
    shein: createAdapter("shein"),
    aliexpress: createAdapter("aliexpress"),
  };
  const service = createCollectionService({
    dataDir,
    token: "collection-secret",
    browserSessions: boundary,
    adapters,
  });
  const worker = createCollectionWorker({ dataDir, browserSessions: boundary, adapters });
  const baseUrl = await listen(service.server);
  resources.push({
    close: async () => {
      worker.close();
      await close(service.server);
      service.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  });
  return {
    baseUrl,
    worker,
    async mutateDatabase(work: (database: import("node:sqlite").DatabaseSync) => void) {
      const { DatabaseSync } = await import("node:sqlite");
      const database = new DatabaseSync(join(dataDir, "collection-service.sqlite"));
      try {
        work(database);
      } finally {
        database.close();
      }
    },
  };
}

function fixtureProduct(
  platform: SourcePlatform,
  url: string,
  title: string,
): CapturedProduct {
  const id = /(?:offer\/|p-)(\d+)/.exec(url)?.[1] ?? "1";
  return {
    productId: id,
    canonicalUrl:
      platform === "1688"
        ? `https://detail.1688.com/offer/${id}.html`
        : `https://us.shein.com/product-p-${id}.html`,
    title: { language: platform === "1688" ? "zh-CN" : "en", text: title },
    standardCategoryId: "adult-fashion-jewelry.necklace",
    attributes: [],
    variants: { axes: [], skus: [{ sourceSkuId: `${id}-sku`, enabled: true, selections: [] }] },
    priceCandidates: [{ amount: "2.00", currency: "USD", executable: true, discounted: false }],
    mediaCandidates: [{
      url: "https://img.example/shared.jpg",
      role: "main",
      width: 1200,
      height: 1200,
      mimeType: "image/jpeg",
      body: new Uint8Array([0xff, 0xd8, 7, 7]),
    }],
    rawEvidence: new TextEncoder().encode(JSON.stringify({ platform, id, title })),
  };
}

async function collect(
  harness: { baseUrl: string; worker: { runUntilIdle(): Promise<void> } },
  url: string,
  key: string,
) {
  const response = await request(harness.baseUrl, "/v1/collection-batches", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({ urls: [url] }),
  });
  expect(response.status).toBe(201);
  await harness.worker.runUntilIdle();
}

async function connect(baseUrl: string, platform: SourcePlatform) {
  expect(
    (await request(baseUrl, `/v1/collection-connections/${platform}`, { method: "POST" })).status,
  ).toBe(200);
}

async function pool(baseUrl: string, query = "") {
  return (await json(request(baseUrl, `/v1/shared-products${query}`))).items;
}

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: "Bearer collection-secret", ...init?.headers },
  });
}

async function json(response: Promise<Response>) {
  // Test helpers intentionally preserve arbitrary endpoint response shapes.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (await (await response).json()) as any;
}
