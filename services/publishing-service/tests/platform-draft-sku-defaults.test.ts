import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAsyncServiceDatabase } from "@commerce/service-runtime";
import { afterEach, describe, expect, test } from "vitest";
import { publishingServiceDefinition } from "../src/definition.js";
import { getPlatformProduct } from "../src/platform-products.js";
import { migratePublishingWorkflow } from "../src/publishing-migrations.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => Promise.all(cleanups.splice(0).map((cleanup) => cleanup())));

describe("platform draft SKU defaults", () => {
  test("normalizes legacy per-SKU prices and inventory to the unified defaults", async () => {
    const { content } = await storedPlatformDraft([
      { sourceSkuId: "sku-35", enabled: true, inventory: 133, price: null },
      { sourceSkuId: "sku-36", enabled: true, inventory: 237, price: null },
    ]);

    expect(content.skus).toEqual([
      expect.objectContaining({ inventory: 0, price: { amount: "99", confirmed: true } }),
      expect.objectContaining({ inventory: 0, price: { amount: "99", confirmed: true } }),
    ]);
  });

  test("keeps one stored price and inventory when every SKU already agrees", async () => {
    const { content } = await storedPlatformDraft([
      { sourceSkuId: "sku-35", enabled: true, inventory: 12, price: { amount: "88.50", confirmed: true } },
      { sourceSkuId: "sku-36", enabled: true, inventory: 12, price: { amount: "88.50", confirmed: true } },
    ]);

    expect(content.skus).toEqual([
      expect.objectContaining({ inventory: 12, price: { amount: "88.50", confirmed: true } }),
      expect.objectContaining({ inventory: 12, price: { amount: "88.50", confirmed: true } }),
    ]);
  });
});

async function storedPlatformDraft(
  skus: Array<{
    sourceSkuId: string;
    enabled: boolean;
    inventory: number;
    price: { amount: string; confirmed: boolean } | null;
  }>,
) {
  const directory = await mkdtemp(join(tmpdir(), "platform-draft-sku-"));
  const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
  cleanups.push(async () => {
    await database.close();
    await rm(directory, { recursive: true, force: true });
  });
  await migratePublishingWorkflow(database);

  const platformProductId = randomUUID();
  const revisionId = randomUUID();
  const now = new Date("2026-09-10T00:00:00.000Z").toISOString();
  await database.execute(`INSERT INTO platform_products (
    platform_product_id, source_product_id, platform, current_revision_id, created_at
  ) VALUES ($1, $2, $3, $4, $5)`, [platformProductId, "source-1", "shein-us-marketplace", revisionId, now]);
  await database.execute(`INSERT INTO platform_product_revisions (
    revision_id, platform_product_id, version, content_hash, content_json, created_at
  ) VALUES ($1, $2, 1, $3, $4, $5)`, [revisionId, platformProductId, "hash-1", JSON.stringify({
    productCode: { value: "M59-82", source: "collected_product" },
    title: { value: "Women Mary Jane Shoes", source: "collected_product" },
    description: { value: "Description", source: "manual" },
    sourceTitle: "女鞋",
    categoryId: "2859",
    dynamicFields: {},
    defaults: {
      shipFrom: "US", warehouse: "warehouse-1", currency: "USD",
      logisticsTemplate: "logistics-1", serviceTemplate: "service-1",
    },
    skus: skus.map((sku) => ({ ...sku, nameSource: "collected_product" })),
    media: [],
  }), now]);

  const product = (await getPlatformProduct(database, platformProductId)) as unknown as {
    content: { skus: Array<Record<string, unknown>> };
  };
  return { content: product.content };
}
