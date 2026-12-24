import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAsyncServiceDatabase } from "@commerce/service-runtime";
import { afterEach, describe, expect, test } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import { persistCollectedProduct } from "../src/collected-product-store.js";
import { collectionServiceDefinition } from "../src/definition.js";
import { createCollectionService } from "../src/service.js";
import { listSharedProducts, listSharedProductSummaries } from "../src/shared-product-store.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("shared product batch summaries", () => {
  test("returns lightweight summaries with main image priority via HTTP and store", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "collection-summaries-test-"));
    const service = await createCollectionService({ dataDir, token: "collection-secret" });
    const database = await openAsyncServiceDatabase(collectionServiceDefinition, { dataDir });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await close(service.server);
        await database.close();
        await service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const first = await persistCollectedProduct(database, dataDir, {
      platform: "1688",
      submittedUrl: "https://detail.1688.com/offer/2001.html",
      parserVersion: "test-parser",
      now: new Date("2026-08-30T00:00:00.000Z"),
      captured: {
        productId: "2001",
        canonicalUrl: "https://detail.1688.com/offer/2001.html",
        title: { language: "zh-CN", text: "测试女鞋 2001" },
        attributes: [],
        variants: {
          axes: [{ code: "size", name: "尺码", values: [{ valueId: "s-36", label: "36" }] }],
          skus: [{ sourceSkuId: "2001-36", enabled: true, selections: [{ axisCode: "size", valueId: "s-36" }] }],
        },
        priceCandidates: [{ amount: "38.5", currency: "CNY", executable: true }],
        mediaCandidates: [
          {
            url: "https://images.example/gallery.jpg",
            role: "gallery",
            width: 800,
            height: 800,
            mimeType: "image/jpeg",
            body: new Uint8Array([0xff, 0xd8, 1]),
          },
          {
            url: "https://images.example/main.jpg",
            role: "main",
            width: 1200,
            height: 1200,
            mimeType: "image/jpeg",
            body: new Uint8Array([0xff, 0xd8, 2]),
          },
        ],
        rawEvidence: new Uint8Array([1]),
      },
    });

    const second = await persistCollectedProduct(database, dataDir, {
      platform: "1688",
      submittedUrl: "https://detail.1688.com/offer/2002.html",
      parserVersion: "test-parser",
      now: new Date("2026-08-30T00:01:00.000Z"),
      captured: {
        productId: "2002",
        canonicalUrl: "https://detail.1688.com/offer/2002.html",
        title: { language: "zh-CN", text: "无图商品 2002" },
        attributes: [],
        variants: {
          axes: [{ code: "size", name: "尺码", values: [{ valueId: "s-37", label: "37" }] }],
          skus: [{ sourceSkuId: "2002-37", enabled: true, selections: [{ axisCode: "size", valueId: "s-37" }] }],
        },
        priceCandidates: [],
        mediaCandidates: [{
          url: "https://images.example/2002-main.jpg",
          role: "main",
          width: 800,
          height: 800,
          mimeType: "image/jpeg",
          body: new Uint8Array([0xff, 0xd8, 3]),
        }],
        rawEvidence: new Uint8Array([2]),
      },
    });
    await database.execute("DELETE FROM collected_resources WHERE source_product_id = $1", [second.sourceProductId]);

    expect(await listSharedProductSummaries(database, [])).toEqual([]);

    const response = await fetch(`${baseUrl}/v1/shared-products/summaries`, {
      method: "POST",
      headers: {
        authorization: "Bearer collection-secret",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        sourceProductIds: [second.sourceProductId, "missing-id", first.sourceProductId, second.sourceProductId],
      }),
    });

    expect(response.status).toBe(200);
    const body = await response.json() as { items: Array<{ sourceProductId: string; mainImageResourceRef: string | null; title: { text: string }; source: { platform: string; productId: string; canonicalUrl: string } }> };
    expect(body.items).toHaveLength(2);
    expect(body.items[0]).toMatchObject({
      sourceProductId: second.sourceProductId,
      source: {
        platform: "1688",
        productId: "2002",
        canonicalUrl: "https://detail.1688.com/offer/2002.html",
      },
      title: { text: "无图商品 2002" },
      mainImageResourceRef: null,
    });
    expect(body.items[1]).toMatchObject({
      sourceProductId: first.sourceProductId,
      source: {
        platform: "1688",
        productId: "2001",
        canonicalUrl: "https://detail.1688.com/offer/2001.html",
      },
      title: { text: "测试女鞋 2001" },
    });
    expect(body.items[1]?.mainImageResourceRef).toBeTruthy();

    const fullFirst = await fetch(`${baseUrl}/v1/shared-products/${encodeURIComponent(first.sourceProductId)}`, {
      headers: { authorization: "Bearer collection-secret" },
    }).then((res) => res.json()) as { resources: Array<{ role: string | null; resourceRef: string }> };
    const mainResource = fullFirst.resources.find((item) => item.role === "main");
    expect(body.items[1]?.mainImageResourceRef).toBe(mainResource?.resourceRef);
  });

  test("rejects invalid sourceProductIds payload", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "collection-summaries-invalid-"));
    const service = await createCollectionService({ dataDir, token: "collection-secret" });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await close(service.server);
        await service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const response = await fetch(`${baseUrl}/v1/shared-products/summaries`, {
      method: "POST",
      headers: {
        authorization: "Bearer collection-secret",
        "content-type": "application/json",
      },
      body: JSON.stringify({ sourceProductIds: "not-an-array" }),
    });

    expect(response.status).toBe(400);
  });

  test("returns lightweight poolView rows matching full product counts and primary media", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "collection-pool-view-test-"));
    const database = await openAsyncServiceDatabase(collectionServiceDefinition, { dataDir });
    const { migrateCollectionStore } = await import("../src/collection-store.js");
    await migrateCollectionStore(database);
    resources.push({
      close: async () => {
        await database.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    await persistCollectedProduct(database, dataDir, {
      platform: "1688",
      submittedUrl: "https://detail.1688.com/offer/3001.html",
      parserVersion: "test-parser",
      now: new Date("2026-08-30T00:00:00.000Z"),
      captured: {
        productId: "3001",
        canonicalUrl: "https://detail.1688.com/offer/3001.html",
        title: { language: "zh-CN", text: "商品池测试女鞋 3001" },
        standardCategoryId: "women-shoes.loafers",
        attributes: [
          { name: "鞋面材质", value: "PU" },
          { name: "产品类别", value: "乐福鞋" },
        ],
        variants: {
          axes: [{ code: "size", name: "尺码", values: [{ valueId: "s-36", label: "36" }, { valueId: "s-37", label: "37" }] }],
          skus: [
            { sourceSkuId: "3001-36", enabled: true, selections: [{ axisCode: "size", valueId: "s-36" }] },
            { sourceSkuId: "3001-37", enabled: true, selections: [{ axisCode: "size", valueId: "s-37" }] },
          ],
        },
        priceCandidates: [{ amount: "45.00", currency: "CNY", executable: true }],
        mediaCandidates: [
          {
            url: "https://images.example/3001-main.jpg",
            role: "main",
            width: 1000,
            height: 1000,
            mimeType: "image/jpeg",
            body: new Uint8Array([0xff, 0xd8, 10]),
          },
          {
            url: "https://images.example/3001-gallery.jpg",
            role: "gallery",
            width: 800,
            height: 800,
            mimeType: "image/jpeg",
            body: new Uint8Array([0xff, 0xd8, 11]),
          },
        ],
        rawEvidence: new Uint8Array([3]),
      },
    });

    const poolRows = await listSharedProducts(database, { poolView: true });
    const fullRows = await listSharedProducts(database, { poolView: false });

    expect(poolRows).toHaveLength(1);
    expect(poolRows[0]).toMatchObject({
      source: { platform: "1688", productId: "3001" },
      title: { text: "商品池测试女鞋 3001" },
      skuCount: 2,
      imageCount: 2,
      videoCount: 0,
      resources: [],
      qualityIssues: [],
      attributes: [{ name: "产品类别", value: "乐福鞋" }],
      standardCategoryLabel: "乐福鞋",
    });
    expect(poolRows[0]?.media).toEqual({
      resourceRef: fullRows[0]?.media?.resourceRef,
      width: 1000,
      height: 1000,
    });
  });
});
