import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AsyncServiceDatabase, openAsyncServiceDatabase } from "@commerce/service-runtime";
import { afterEach, describe, expect, test } from "vitest";
import sharp from "sharp";
import type { CollectedProduct } from "../src/collection-service-import.js";
import { publishingServiceDefinition } from "../src/definition.js";
import { enqueueMissingMediaColorJobs, processMediaColorBackfill } from "../src/media-color-backfill.js";
import {
  claimPlatformProducts,
  dispatchPlatformProduct,
  getPlatformProduct,
  savePlatformProductRevision,
} from "../src/platform-products.js";
import { migratePublishingWorkflow } from "../src/publishing-migrations.js";
import { getDraft } from "../src/publishing-drafts.js";
import { migratePublicationLifecycle } from "../src/publication-lifecycle.js";
import { migrateTargetStores } from "../src/target-store.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => Promise.all(cleanups.splice(0).map((cleanup) => cleanup())));

describe("media color backfill", () => {
  test("classifies new claims and preserves grouping through manual revisions", async () => {
    const directory = await mkdtemp(join(tmpdir(), "media-claim-color-"));
    await sharp({ create: { width: 64, height: 64, channels: 3, background: "#cc2020" } })
      .png().toFile(join(directory, "red-ref.png"));
    await sharp({ create: { width: 64, height: 64, channels: 3, background: "#c82020" } })
      .png().toFile(join(directory, "red-main.png"));
    const fixture = await startProductServer(collectedProduct(directory));
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
    cleanups.push(async () => {
      await database.close();
      await fixture.close();
      await rm(directory, { recursive: true, force: true });
    });
    await migrateTargetStores(database);
    await migratePublishingWorkflow(database);

    const claimed = await claimPlatformProducts(database, {
      sourceProductIds: ["source-1"],
      platform: "shein-us-marketplace",
    }, "claim-color", new Date("2026-09-08T00:00:00.000Z"), directory, fixture.connection) as {
      items: Array<{
        platformProductId: string;
        content: {
          media: Array<{ colorValueId?: string }>;
          mediaClassification: { status: string };
          generatedSkcMedia?: { colors: Array<Record<string, unknown>> };
        };
      }>;
    };
    expect(claimed.items[0]?.content.mediaClassification.status).toBe("ready");
    expect(claimed.items[0]?.content.media).toContainEqual(expect.objectContaining({ colorValueId: "red" }));
    // 分类完成时同时生成方块图和色块图：方块图取商品主图，色块图取主规格图的主体颜色。
    expect(claimed.items[0]?.content.generatedSkcMedia?.colors).toEqual([
      expect.objectContaining({
        colorValueId: "red",
        square: expect.objectContaining({ sourceResourceId: "red-main", width: 64, height: 64 }),
        swatch: expect.objectContaining({ sourceResourceId: "red-ref", width: 80, height: 80 }),
      }),
    ]);

    const edited = (await savePlatformProductRevision(database, claimed.items[0]!.platformProductId, {
      title: { value: "人工编辑标题" },
    }, new Date("2026-09-08T00:00:01.000Z"))) as unknown as {
      content: { title: { value: string }; mediaClassification: { status: string } };
    };
    expect(edited.content).toMatchObject({
      title: { value: "人工编辑标题" },
      mediaClassification: { status: "ready" },
    });
    // 人工保存不丢生成图，否则派发到店铺后色块图又会变回商品照片。
    expect((edited.content as { generatedSkcMedia?: unknown }).generatedSkcMedia).toBeDefined();
  });

  test("carries generated SKC media into the store draft snapshot", async () => {
    const directory = await mkdtemp(join(tmpdir(), "media-store-snapshot-"));
    await sharp({ create: { width: 64, height: 64, channels: 3, background: "#cc2020" } })
      .png().toFile(join(directory, "red-ref.png"));
    await sharp({ create: { width: 64, height: 64, channels: 3, background: "#c82020" } })
      .png().toFile(join(directory, "red-main.png"));
    const fixture = await startProductServer(collectedProduct(directory));
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
    cleanups.push(async () => {
      await database.close();
      await fixture.close();
      await rm(directory, { recursive: true, force: true });
    });
    await migrateTargetStores(database);
    await migratePublishingWorkflow(database);
    await migratePublicationLifecycle(database);
    const now = new Date("2026-09-08T00:00:00.000Z");
    await database.execute(`INSERT INTO target_stores (
      store_id, name, platform, connection_status, created_at
    ) VALUES ('store-1', 'SHEIN 女鞋一店', 'shein-us-marketplace', 'connected', $1)`, [now.toISOString()]);
    await database.execute(`INSERT INTO platform_rule_versions (
      rule_version_id, store_id, category_id, parser_version, content_hash, rules_json, fetched_at
    ) VALUES ('rule-1', 'store-1', 'necklaces', 'fixture-1', 'hash-1', '{"fields":[],"variantAxes":[]}', $1)`,
      [now.toISOString()]);

    const claimed = await claimPlatformProducts(database, {
      sourceProductIds: ["source-1"],
      platform: "shein-us-marketplace",
    }, "claim-store-snapshot", now, directory, fixture.connection) as {
      items: Array<{ platformProductId: string }>;
    };
    const dispatched = await dispatchPlatformProduct(
      database,
      claimed.items[0]!.platformProductId,
      { storeId: "store-1", categoryId: "necklaces" },
      "dispatch-store-snapshot",
      now,
      directory,
      fixture.connection,
    ) as { items: Array<{ draftId?: string }> };

    const storeDraft = (await getDraft(database, dispatched.items[0]!.draftId!)) as unknown as {
      revision: { content: { generatedSkcMedia?: { colors: Array<{ colorValueId: string; swatch?: { assetRef: string } }> } } };
    };
    const swatchPath = storeDraft.revision.content.generatedSkcMedia?.colors
      .find((color) => color.colorValueId === "red")?.swatch?.assetRef;
    expect(swatchPath).toBe(join(directory, "generated-media", "source-1", "red-swatch.png"));
    await expect(sharp(swatchPath!).metadata()).resolves.toMatchObject({ width: 80, height: 80 });
  });

  test("adds a classified revision without overwriting the latest manual content", async () => {
    const directory = await mkdtemp(join(tmpdir(), "media-backfill-"));
    await sharp({ create: { width: 64, height: 64, channels: 3, background: "#cc2020" } })
      .png().toFile(join(directory, "red-ref.png"));
    await sharp({ create: { width: 64, height: 64, channels: 3, background: "#c82020" } })
      .png().toFile(join(directory, "red-main.png"));
    const product = collectedProduct(directory);
    const fixture = await startProductServer(product);
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
    cleanups.push(async () => {
      await database.close();
      await fixture.close();
      await rm(directory, { recursive: true, force: true });
    });
    await migrateTargetStores(database);
    await migratePublishingWorkflow(database);
    await insertLegacyProduct(database);
    await enqueueMissingMediaColorJobs(database, new Date("2026-09-08T00:00:00.000Z"));
    await insertManualRevision(database);

    expect(await processMediaColorBackfill(
      database, fixture.connection, directory, new Date("2026-09-08T00:00:01.000Z"),
    )).toBe(true);

    const platformProduct = (await getPlatformProduct(database, "platform-1")) as unknown as {
      version: number;
      content: { title: { value: string }; media: Array<{ sourceResourceId: string; colorValueId?: string }>; mediaClassification: { status: string } };
    };
    expect(platformProduct.version).toBe(3);
    expect(platformProduct.content.title.value).toBe("人工编辑标题");
    expect(platformProduct.content.mediaClassification.status).toBe("ready");
    expect(platformProduct.content.media).toContainEqual(expect.objectContaining({
      sourceResourceId: "red-main",
      colorValueId: "red",
    }));
  });
});

function collectedProduct(directory: string): CollectedProduct {
  const resource = (resourceId: string, role: string, skcId: string | null): CollectedProduct["resources"][number] => ({
    resourceId,
    kind: "image",
    role,
    skcId,
    sourceUrl: "https://example.test/image.png",
    resourceRef: `${resourceId}.png`,
    localPath: join(directory, `${resourceId}.png`),
    mimeType: "image/png",
    sha256: resourceId,
    byteSize: 1,
    width: 64,
    height: 64,
  });
  return {
    sourceProductId: "source-1",
    archived: false,
    source: { platform: "1688", productId: "1688-1", canonicalUrl: "https://example.test/item" },
    title: { language: "zh-CN", text: "测试商品" },
    variants: {
      axes: [{ code: "color", name: "颜色", values: [{ valueId: "red", label: "红色" }] }],
      skus: [{
        sourceSkuId: "red-sku",
        enabled: true,
        selections: [{ axisCode: "color", valueId: "red" }],
        imageResourceIds: ["red-ref"],
      }],
    },
    resources: [resource("red-ref", "sku", "red"), resource("red-main", "main", null)],
  };
}

async function insertLegacyProduct(database: AsyncServiceDatabase) {
  await database.execute(`INSERT INTO platform_products (
    platform_product_id, source_product_id, platform, current_revision_id, created_at
  ) VALUES ('platform-1', 'source-1', 'shein-us-marketplace', 'revision-1', '2026-09-08T00:00:00.000Z')`);
  await database.execute(`INSERT INTO platform_product_revisions (
    revision_id, platform_product_id, version, content_hash, content_json, created_at
  ) VALUES ('revision-1', 'platform-1', 1, 'hash-1', $1, '2026-09-08T00:00:00.000Z')`, [JSON.stringify({
    title: { value: "来源标题", source: "collected_product" },
    description: { value: "", source: "collected_product" },
    sourceTitle: "来源标题",
    skus: [{ sourceSkuId: "red-sku", name: "", nameSource: "collected_product", enabled: true }],
    media: [],
  })]);
}

async function insertManualRevision(database: AsyncServiceDatabase) {
  const content = {
    title: { value: "人工编辑标题", source: "manual" },
    description: { value: "", source: "collected_product" },
    sourceTitle: "来源标题",
    skus: [{ sourceSkuId: "red-sku", name: "", nameSource: "collected_product", enabled: true }],
    media: [],
  };
  await database.execute(`INSERT INTO platform_product_revisions (
    revision_id, platform_product_id, version, content_hash, content_json, created_at
  ) VALUES ('revision-2', 'platform-1', 2, 'hash-2', $1, '2026-09-08T00:00:00.500Z')`, [JSON.stringify(content)]);
  await database.execute("UPDATE platform_products SET current_revision_id = 'revision-2' WHERE platform_product_id = 'platform-1'");
}

async function startProductServer(product: CollectedProduct): Promise<{
  connection: { baseUrl: string; token: string };
  close: () => Promise<void>;
}> {
  const server: Server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(product));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fixture server did not bind.");
  return {
    connection: { baseUrl: `http://127.0.0.1:${address.port}`, token: "fixture-token" },
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}
