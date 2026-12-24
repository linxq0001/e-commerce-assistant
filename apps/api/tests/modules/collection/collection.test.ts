import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApiApp } from "../../../src/app.js";
import { createSchemaDatabase } from "../../../src/db/schema-db.js";
import { listJobs } from "../../../src/jobs/queue.js";
import { persistCollectedProduct } from "../../../src/modules/collection/collected-product-store.js";
import {
  parseCapturedProductDocument,
  rebuild1688PackageParameters,
} from "../../../src/modules/collection/parsers/document-parser.js";
import { normalizeSourceUrl } from "../../../src/modules/collection/url.js";
import { createIsolatedTestDatabase } from "../../helpers/test-db.js";

// Minimal valid 1x1 PNG bytes (with valid CRC & IEND)
function makePngBytes(): Uint8Array {
  return Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
    0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
    0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
    0x42, 0x60, 0x82,
  ]);
}

describe("collection Hono module", () => {
  let mediaDir = "";
  let dbHandle: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;

  beforeAll(async () => {
    mediaDir = await mkdtemp(join(tmpdir(), "eca-collection-media-"));
    dbHandle = await createIsolatedTestDatabase("eca_collection_test");
  });

  afterAll(async () => {
    await dbHandle?.cleanup();
    if (mediaDir) {
      await rm(mediaDir, { recursive: true, force: true });
    }
  });

  test("normalizes 1688, aliexpress, and shein URLs while rejecting search URLs", () => {
    expect(normalizeSourceUrl("https://detail.1688.com/offer/123456.html?spm=a26")).toMatchObject({
      platform: "1688",
      kind: "detail",
      productId: "123456",
      canonicalUrl: "https://detail.1688.com/offer/123456.html",
    });
    expect(normalizeSourceUrl("https://www.aliexpress.com/item/998877.html?algo=1")).toMatchObject({
      platform: "aliexpress",
      kind: "detail",
      productId: "998877",
      canonicalUrl: "https://www.aliexpress.com/item/998877.html",
    });
    expect(normalizeSourceUrl("https://us.shein.com/Boots-p-556677.html")).toMatchObject({
      platform: "shein",
      kind: "detail",
      productId: "556677",
    });
    expect(normalizeSourceUrl("https://s.1688.com/selloffer/offer_search.htm?keywords=shoes")).toBeUndefined();
  });

  test("parses embedded product documents and rebuilds 1688 package parameters", async () => {
    const html = `
      <html><body>
        <script data-collection-product type="application/json">${JSON.stringify({
          title: "2026女鞋厚底马丁靴",
          category: "靴子",
          categoryPath: ["女鞋", "靴子"],
          images: [{ url: "https://cbu01.alicdn.com/img/main.png", role: "main" }],
          variants: {
            axes: [{ code: "color", name: "颜色", values: [{ valueId: "c1", label: "黑色" }] }],
            skus: [{ sourceSkuId: "sku-1", enabled: true, selections: [{ axisCode: "color", valueId: "c1" }] }],
          },
          offers: [{ sku: "sku-1", amount: "45.00", currency: "CNY", executable: true, discounted: false }],
        })}</script>
        <script>
          window.context = {"pieceWeightScaleInfo":[{"skuId":"sku-1","length":30,"width":20,"height":12,"weight":650}]};
        </script>
      </body></html>
    `;
    const captured = await parseCapturedProductDocument(
      "1688",
      "https://detail.1688.com/offer/777888.html",
      html,
      async () => ({ body: makePngBytes(), mimeType: "image/png" }),
    );
    expect(captured.standardCategoryId).toBe("women-shoes.boots");
    expect(captured.package).toMatchObject({
      weightGrams: 650,
      dimensionsCm: { length: 30, width: 20, height: 12 },
    });

    const rebuilt = rebuild1688PackageParameters({
      html,
      axes: captured.variants.axes,
      skus: captured.variants.skus,
    });
    expect(rebuilt?.skus[0]?.package?.weightGrams).toBe(650);
  });

  test("manages batches, connections, discovery jobs, shared products, and duplicate hints via Hono API", async () => {
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
    });

    // 1. Connections & connect job dispatch
    const connsRes = await app.request("/api/collection/connections");
    expect(connsRes.status).toBe(200);
    expect(((await connsRes.json()) as { items: Array<{ platform: string }> }).items.map((i) => i.platform)).toEqual([
      "1688",
      "shein",
      "aliexpress",
    ]);

    const connectRes = await app.request("/api/collection/connections/1688", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ forceVisible: true }),
    });
    expect(connectRes.status).toBe(202);
    const connectBody = (await connectRes.json()) as { queued: boolean; job: { capability: string } };
    expect(connectBody.queued).toBe(true);
    expect(connectBody.job.capability).toBe("1688");

    // 2. Create batch with both 1688 & AliExpress URLs
    const batchRes = await app.request("/api/collection/batches", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "batch-key-1",
      },
      body: JSON.stringify({
        urls: [
          "https://detail.1688.com/offer/10001.html",
          "https://www.aliexpress.com/item/20002.html",
        ],
      }),
    });
    expect(batchRes.status).toBe(201);
    const { batchId, jobs } = (await batchRes.json()) as {
      batchId: string;
      jobs: Array<{ capability: string }>;
    };
    expect(jobs.map((j) => j.capability).sort()).toEqual(["1688", "aliexpress"]);

    // Idempotent replay
    const replayRes = await app.request("/api/collection/batches", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "batch-key-1",
      },
      body: JSON.stringify({
        urls: [
          "https://detail.1688.com/offer/10001.html",
          "https://www.aliexpress.com/item/20002.html",
        ],
      }),
    });
    expect(replayRes.status).toBe(200);
    expect(((await replayRes.json()) as { idempotent: boolean }).idempotent).toBe(true);

    const detailRes = await app.request(`/api/collection/batches/${batchId}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      items: Array<{ itemId: string; platform: string; status: string }>;
    };
    expect(detail.items).toHaveLength(2);

    // Cancel an item
    const cancelRes = await app.request(
      `/api/collection/items/${detail.items[0]!.itemId}/cancel`,
      { method: "POST" },
    );
    expect(cancelRes.status).toBe(200);

    // 3. Persist two similar products across 1688 and aliexpress -> verify shared products, assets, duplicate hints
    const collectionDb = createSchemaDatabase(dbHandle.ctx.pool, "collection");
    const png = makePngBytes();
    const first = await persistCollectedProduct(collectionDb, mediaDir, {
      platform: "1688",
      submittedUrl: "https://detail.1688.com/offer/30001.html",
      parserVersion: "1688-v1",
      now: new Date("2026-12-24T10:00:00Z"),
      captured: {
        productId: "30001",
        canonicalUrl: "https://detail.1688.com/offer/30001.html",
        title: { language: "zh-CN", text: "Women Classic Ankle Boots Leather" },
        standardCategoryId: "women-shoes.boots",
        attributes: [{ name: "重量", value: "500g" }],
        variants: {
          axes: [],
          skus: [{ sourceSkuId: "sku-a", enabled: true, selections: [] }],
        },
        priceCandidates: [{ amount: "50", currency: "CNY", executable: true, discounted: false }],
        mediaCandidates: [
          {
            url: "https://cbu01.alicdn.com/a.png",
            role: "main",
            width: 1200,
            height: 1200,
            mimeType: "image/png",
            body: png,
          },
        ],
        rawEvidence: new TextEncoder().encode("<html></html>"),
      },
    });
    const second = await persistCollectedProduct(collectionDb, mediaDir, {
      platform: "aliexpress",
      submittedUrl: "https://www.aliexpress.com/item/30002.html",
      parserVersion: "ae-v1",
      now: new Date("2026-12-24T10:05:00Z"),
      captured: {
        productId: "30002",
        canonicalUrl: "https://www.aliexpress.com/item/30002.html",
        title: { language: "en", text: "Women Classic Ankle Boots Leather" },
        standardCategoryId: "women-shoes.boots",
        attributes: [],
        variants: {
          axes: [],
          skus: [{ sourceSkuId: "sku-b", enabled: true, selections: [] }],
        },
        priceCandidates: [{ amount: "12", currency: "USD", executable: true, discounted: false }],
        mediaCandidates: [
          {
            url: "https://ae01.alicdn.com/b.png",
            role: "main",
            width: 1200,
            height: 1200,
            mimeType: "image/png",
            body: png,
          },
        ],
        rawEvidence: new TextEncoder().encode("<html></html>"),
      },
    });

    const poolRes = await app.request("/api/collection/shared-products?view=pool");
    expect(poolRes.status).toBe(200);
    const poolJson = (await poolRes.json()) as {
      items: Array<{ sourceProductId: string; media: { resourceRef: string } | null }>;
    };
    expect(poolJson.items).toHaveLength(2);

    const summariesRes = await app.request("/api/collection/shared-products/summaries", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourceProductIds: [first.sourceProductId] }),
    });
    expect(summariesRes.status).toBe(200);
    const summariesJson = (await summariesRes.json()) as {
      items: Array<{ sourceProductId: string; mainImageResourceRef: string | null }>;
    };
    expect(summariesJson.items).toHaveLength(1);

    const assetRes = await app.request(
      `/api/collection/shared-products/${first.sourceProductId}/assets?ref=${encodeURIComponent(summariesJson.items[0]!.mainImageResourceRef!)}`,
    );
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get("content-type")).toBe("image/png");

    // Duplicate hint detection and decision
    const hintsRes = await app.request("/api/collection/duplicate-hints");
    expect(hintsRes.status).toBe(200);
    const hintsJson = (await hintsRes.json()) as {
      items: Array<{ hintId: string; decision: string }>;
    };
    expect(hintsJson.items).toHaveLength(1);
    const decideRes = await app.request(
      `/api/collection/duplicate-hints/${hintsJson.items[0]!.hintId}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision: "reviewed" }),
      },
    );
    expect(decideRes.status).toBe(200);

    // Discovery job endpoints enqueue to platform.jobs
    const sheinSearchRes = await app.request("/api/collection/discovery/shein/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ keyword: "women boots", limit: 10 }),
    });
    expect(sheinSearchRes.status).toBe(202);

    const imgSearchRes = await app.request("/api/collection/discovery/1688/image-search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ imageUrl: "https://img.ltwebstatic.com/demo.jpg" }),
    });
    expect(imgSearchRes.status).toBe(202);

    const queuedJobs = await listJobs(dbHandle.ctx.db, { status: "queued", limit: 20 });
    expect(queuedJobs.map((j) => j.type)).toEqual(
      expect.arrayContaining([
        "collection.connect",
        "collection.batch.run",
        "collection.discovery.shein_search",
        "collection.discovery.1688_image_search",
      ]),
    );

    // Archive & delete
    const archiveRes = await app.request(
      `/api/collection/shared-products/${second.sourceProductId}/archive`,
      { method: "POST" },
    );
    expect(archiveRes.status).toBe(200);

    const deleteRes = await app.request("/api/collection/shared-products/delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourceProductIds: [second.sourceProductId] }),
    });
    expect(deleteRes.status).toBe(200);
    expect(await deleteRes.json()).toEqual({ deleted: [second.sourceProductId], missing: [] });
  });
});
