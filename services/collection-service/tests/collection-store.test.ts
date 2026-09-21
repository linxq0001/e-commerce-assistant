import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, test } from "vitest";
import { persistCollectedProduct, readCollectedResource } from "../src/collected-product-store.js";
import { createCollectionBatch, getCollectionBatch, migrateCollectionStore } from "../src/collection-store.js";
import { getSharedProduct } from "../src/shared-product-store.js";

const databases: DatabaseSync[] = [];
const dataDirectories: string[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  for (const directory of dataDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("collection store schema", () => {
  test("reads progress while another connection holds the write lock", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "collection-progress-lock-"));
    dataDirectories.push(dataDir);
    const path = join(dataDir, "collection-service.sqlite");
    const writer = new DatabaseSync(path);
    databases.push(writer);
    writer.exec("PRAGMA journal_mode=WAL");
    migrateCollectionStore(writer);
    const batch = createCollectionBatch(writer, { urls: ["https://detail.1688.com/offer/1001.html"] }, "read-test", new Date());
    writer.prepare("UPDATE collection_items SET status='failed' WHERE batch_id=?").run(batch.batchId);
    const reader = new DatabaseSync(path);
    databases.push(reader);
    reader.exec("PRAGMA busy_timeout=1");
    writer.exec("BEGIN IMMEDIATE");
    try {
      expect(getCollectionBatch(reader, batch.batchId)?.status).toBe("failed");
    } finally {
      writer.exec("ROLLBACK");
    }
  });
  test("creates one explicit collected-product schema", () => {
    const database = new DatabaseSync(":memory:");
    databases.push(database);

    migrateCollectionStore(database);

    const columns = (
      database.prepare("PRAGMA table_info(source_products)").all() as Array<{
        name: string;
      }>
    ).map(({ name }) => name);
    expect(columns).toEqual(expect.arrayContaining([
      "source_product_id",
      "platform",
      "platform_product_id",
      "canonical_url",
      "submitted_url",
      "parser_version",
      "source_category_json",
      "standard_category_id",
      "title_language",
      "title_text",
      "attributes_json",
      "variant_axes_json",
      "skus_json",
      "purchase_price_json",
      "quality_issues_json",
      "collected_at",
      "archived",
      "created_at",
      "updated_at",
    ]));
    expect(columns).not.toContain("product_json");
    expect(
      database.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%snapshot%'",
      ).all(),
    ).toEqual([]);
  });

  test("does not treat a main image as an SKU image when the source provides none", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "collection-store-"));
    dataDirectories.push(dataDir);
    const database = new DatabaseSync(join(dataDir, "collection-service.sqlite"));
    databases.push(database);
    migrateCollectionStore(database);

    const stored = persistCollectedProduct(database, dataDir, {
      platform: "1688",
      submittedUrl: "https://detail.1688.com/offer/1001.html",
      parserVersion: "test-parser",
      now: new Date("2026-08-30T00:00:00.000Z"),
      captured: {
        productId: "1001",
        canonicalUrl: "https://detail.1688.com/offer/1001.html",
        title: { language: "zh-CN", text: "无 SKU 图片的商品" },
        attributes: [],
        variants: {
          axes: [{ code: "source-450", name: "尺码", values: [{ valueId: "450-1", label: "36" }] }],
          skus: [{ sourceSkuId: "1001-36", enabled: true, selections: [{ axisCode: "source-450", valueId: "450-1" }] }],
        },
        priceCandidates: [],
        mediaCandidates: [{
          url: "https://images.example/main.jpg",
          role: "main",
          width: 1200,
          height: 1200,
          mimeType: "image/jpeg",
          body: new Uint8Array([0xff, 0xd8, 1]),
        }],
        rawEvidence: new Uint8Array([1]),
      },
    });

    const row = database.prepare("SELECT skus_json FROM source_products WHERE source_product_id = ?")
      .get(stored.sourceProductId) as { skus_json: string };
    expect(JSON.parse(row.skus_json)).toEqual([
      expect.objectContaining({ sourceSkuId: "1001-36", imageResourceIds: [] }),
    ]);
  });

  test("writes collected media under the configured media root", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "collection-store-"));
    const mediaRoot = mkdtempSync(join(tmpdir(), "collection-media-"));
    dataDirectories.push(dataDir, mediaRoot);
    const database = new DatabaseSync(join(dataDir, "collection-service.sqlite"));
    databases.push(database);
    migrateCollectionStore(database);

    const body = new Uint8Array([0xff, 0xd8, 1]);
    process.env.PRODUCT_MEDIA_DIR = mediaRoot;
    try {
      const stored = persistCollectedProduct(database, dataDir, {
        platform: "1688",
        submittedUrl: "https://detail.1688.com/offer/1002.html",
        parserVersion: "test-parser",
        now: new Date("2026-08-30T00:00:00.000Z"),
        captured: {
          productId: "1002",
          canonicalUrl: "https://detail.1688.com/offer/1002.html",
          title: { language: "zh-CN", text: "媒体根目录商品" },
          attributes: [],
          variants: {
            axes: [{ code: "source-450", name: "尺码", values: [{ valueId: "450-1", label: "36" }] }],
            skus: [{ sourceSkuId: "1002-36", enabled: true, selections: [{ axisCode: "source-450", valueId: "450-1" }] }],
          },
          priceCandidates: [],
          mediaCandidates: [{
            url: "https://images.example/main.jpg",
            role: "main",
            width: 1200,
            height: 1200,
            mimeType: "image/jpeg",
            body,
          }],
          rawEvidence: new Uint8Array([1]),
        },
      });

      const product = getSharedProduct(database, dataDir, stored.sourceProductId) as {
        resources: Array<{ storagePath: string; localPath: string; kind: string }>;
        evidence: Array<{ storagePath: string }>;
      };
      const image = product.resources.find((resource) => resource.kind === "image")!;
      expect(image.localPath).toBe(join(mediaRoot, image.storagePath));
      expect(existsSync(image.localPath)).toBe(true);
      expect(existsSync(join(mediaRoot, product.evidence[0]!.storagePath))).toBe(true);
      expect(Array.from(readCollectedResource(dataDir, image.storagePath))).toEqual([...body]);
      // 媒体根目录里只有商品媒体：服务数据目录不再出现 resources/ 子树。
      expect(existsSync(join(dataDir, "resources"))).toBe(false);
    } finally {
      delete process.env.PRODUCT_MEDIA_DIR;
    }
  });

  test("rejects an existing incompatible product schema instead of migrating it", () => {
    const database = new DatabaseSync(":memory:");
    databases.push(database);
    database.exec(`
      CREATE TABLE source_products (
        source_product_id TEXT PRIMARY KEY,
        platform TEXT NOT NULL,
        platform_product_id TEXT NOT NULL,
        product_json TEXT NOT NULL
      ) STRICT;
    `);

    expect(() => migrateCollectionStore(database)).toThrow(
      "Start collection-service with a new COLLECTION_DATA_DIR.",
    );
  });

  test("returns the source category to consumers at the top level", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "collection-source-category-"));
    dataDirectories.push(dataDir);
    const database = new DatabaseSync(join(dataDir, "collection-service.sqlite"));
    databases.push(database);
    migrateCollectionStore(database);

    const stored = persistCollectedProduct(database, dataDir, {
      platform: "1688",
      submittedUrl: "https://detail.1688.com/offer/1003.html",
      parserVersion: "test-parser",
      now: new Date("2026-08-30T00:00:00.000Z"),
      captured: {
        productId: "1003",
        canonicalUrl: "https://detail.1688.com/offer/1003.html",
        title: { language: "zh-CN", text: "女士半拖鞋" },
        sourceCategory: { name: "乐福鞋", path: ["女鞋", "乐福鞋"] },
        standardCategoryId: "women-shoes.loafers",
        attributes: [],
        variants: {
          axes: [],
          skus: [{ sourceSkuId: "1003-1", enabled: true, selections: [] }],
        },
        priceCandidates: [],
        mediaCandidates: [{
          url: "https://images.example/main.jpg",
          role: "main",
          width: 1200,
          height: 1200,
          mimeType: "image/jpeg",
          body: new Uint8Array([0xff, 0xd8, 1]),
        }],
        rawEvidence: new Uint8Array([1]),
      },
    });

    const product = getSharedProduct(database, dataDir, stored.sourceProductId);
    expect(product?.sourceCategory).toEqual({ name: "乐福鞋", path: ["女鞋", "乐福鞋"] });
    expect(product?.standardCategoryId).toBe("women-shoes.loafers");
  });

  test("stores collected package parameters and reads them back", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "collection-package-"));
    dataDirectories.push(dataDir);
    const database = new DatabaseSync(join(dataDir, "collection-service.sqlite"));
    databases.push(database);
    migrateCollectionStore(database);

    const stored = persistCollectedProduct(database, dataDir, {
      platform: "1688",
      submittedUrl: "https://detail.1688.com/offer/1002.html",
      parserVersion: "test-parser",
      now: new Date("2026-08-30T00:00:00.000Z"),
      captured: {
        productId: "1002",
        canonicalUrl: "https://detail.1688.com/offer/1002.html",
        title: { language: "zh-CN", text: "含包装参数的商品" },
        attributes: [{ name: "毛重", value: "0.5" }],
        package: { weightGrams: 500, dimensionsCm: { length: 30, width: 21, height: 12 } },
        variants: {
          axes: [],
          skus: [{
            sourceSkuId: "1002-1",
            enabled: true,
            selections: [],
            package: { weightGrams: 500, dimensionsCm: { length: 30, width: 21, height: 12 } },
          }],
        },
        priceCandidates: [],
        mediaCandidates: [{
          url: "https://images.example/main.jpg",
          role: "main",
          width: 1200,
          height: 1200,
          mimeType: "image/jpeg",
          body: new Uint8Array([0xff, 0xd8, 1]),
        }],
        rawEvidence: new Uint8Array([1]),
      },
    });

    const product = getSharedProduct(database, dataDir, stored.sourceProductId);
    expect(product?.package).toEqual({
      weightGrams: 500,
      dimensionsCm: { length: 30, width: 21, height: 12 },
    });
    expect(product?.variants.skus[0]?.package).toEqual({
      weightGrams: 500,
      dimensionsCm: { length: 30, width: 21, height: 12 },
    });
  });

  test("adds and backfills package parameters for a data directory created before them", () => {
    const database = new DatabaseSync(":memory:");
    databases.push(database);
    database.exec(`
      CREATE TABLE source_products (
        source_product_id TEXT PRIMARY KEY,
        platform TEXT NOT NULL,
        platform_product_id TEXT NOT NULL,
        canonical_url TEXT NOT NULL,
        submitted_url TEXT NOT NULL,
        parser_version TEXT NOT NULL,
        source_category_json TEXT,
        standard_category_id TEXT,
        title_language TEXT NOT NULL,
        title_text TEXT NOT NULL,
        attributes_json TEXT NOT NULL,
        variant_axes_json TEXT NOT NULL,
        skus_json TEXT NOT NULL,
        purchase_price_json TEXT,
        quality_issues_json TEXT NOT NULL,
        collected_at TEXT NOT NULL,
        archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(platform, platform_product_id)
      ) STRICT;
    `);
    database.prepare(`
      INSERT INTO source_products VALUES (
        'source-1', '1688', '1003', 'https://detail.1688.com/offer/1003.html',
        'https://detail.1688.com/offer/1003.html', 'test-parser', NULL, NULL,
        'zh-CN', '历史采集商品', ?, '[]', '[]', NULL, '[]',
        '2026-08-30T00:00:00.000Z', 0, '2026-08-30T00:00:00.000Z', '2026-08-30T00:00:00.000Z'
      )
    `).run(JSON.stringify([{ name: "毛重", value: "0.5" }, { name: "包装体积", value: "30*21*12" }]));

    migrateCollectionStore(database);

    const columns = (database.prepare("PRAGMA table_info(source_products)").all() as Array<{ name: string }>)
      .map(({ name }) => name);
    expect(columns).toContain("package_json");
    expect(
      (database.prepare("SELECT package_json AS packageJson FROM source_products").get() as {
        packageJson: string;
      }).packageJson,
    ).toBe(JSON.stringify({
      weightGrams: 500,
      dimensionsCm: { length: 30, width: 21, height: 12 },
    }));
  });
});
