import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAsyncServiceDatabase } from "@commerce/service-runtime";
import { afterEach, describe, expect, test } from "vitest";
import sharp from "sharp";
import type { CollectedProduct } from "../src/collection-service-import.js";
import { publishingServiceDefinition } from "../src/definition.js";
import {
  draftMediaClassificationJob,
  enqueueMissingMediaColorJobs,
  enqueueMissingMediaColorVisionJobs,
  processMediaColorVisionBackfill,
} from "../src/media-color-backfill.js";
import type { MediaColorClassificationResult } from "../src/media-color-classifier.js";
import { claimPlatformProducts, dispatchPlatformProduct, getPlatformProduct } from "../src/platform-products.js";
import { migratePublishingWorkflow } from "../src/publishing-migrations.js";
import { migrateTargetStores } from "../src/target-store.js";
import {
  VISION_CLASSIFIER_JOB_KIND,
  VisionClassifierError,
  VISION_MEDIA_COLOR_CLASSIFIER_VERSION,
} from "../src/vision-media-color-classifier.js";
import {
  readVisionClassifierConfig,
  visionClassifierConfigurationId,
} from "../src/vision-classifier-config.js";

const NOW = new Date("2026-09-09T00:00:00.000Z");

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  delete process.env.VISION_API_KEY;
  delete process.env.ZHIPU_API_KEY;
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

describe("vision media color backfill", () => {
  test("claims as pending and refines through the vision job", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vision-refine-"));
    const fixture = await startProductServer(collectedProduct(directory));
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
    cleanups.push(async () => {
      await database.close();
      await fixture.close();
      await rm(directory, { recursive: true, force: true });
    });
    await migrateTargetStores(database);
    await migratePublishingWorkflow(database);
    process.env.ZHIPU_API_KEY = "test-key";
    const config = readVisionClassifierConfig()!;

    const claimed = await claimPlatformProducts(database, {
      sourceProductIds: ["source-1"],
      platform: "shein-us-marketplace",
    }, "claim-vision-1", NOW, directory, fixture.connection) as {
      items: Array<{ platformProductId: string; existing: boolean; content: { mediaClassification: { status: string; version: number } } }>;
    };
    expect(claimed.items[0]?.existing).toBe(false);
    expect(claimed.items[0]?.content.mediaClassification).toMatchObject({ status: "pending", version: 0 });
    const queued = await database.queryOne<{ count: number }>(
      "SELECT COUNT(*) AS count FROM persisted_jobs WHERE kind = $1 AND status = 'queued'",
      [VISION_CLASSIFIER_JOB_KIND],
    );
    expect(Number(queued?.count)).toBe(1);

    const classify = async (): Promise<MediaColorClassificationResult> => ({
      assignments: new Map([["red-main", "red"]]),
      classification: {
        version: VISION_MEDIA_COLOR_CLASSIFIER_VERSION,
        status: "ready",
        colorAxisCode: "color",
        completedAt: new Date("2026-09-09T00:00:01.000Z").toISOString(),
        method: "vision",
        provider: config.provider,
        model: config.model,
        configurationId: visionClassifierConfigurationId(config),
      },
    });
    expect(await processMediaColorVisionBackfill(
      database, fixture.connection, directory, new Date("2026-09-09T00:00:02.000Z"), config, classify,
    )).toBe(true);

    const refined = (await getPlatformProduct(database, claimed.items[0]!.platformProductId)) as unknown as {
      content: { media: Array<{ sourceResourceId: string; colorValueId?: string }>; mediaClassification: { status: string; version: number; method?: string } };
    };
    expect(refined.content.mediaClassification).toMatchObject({
      version: VISION_MEDIA_COLOR_CLASSIFIER_VERSION,
      status: "ready",
      method: "vision",
    });
    expect(refined.content.media).toContainEqual(expect.objectContaining({
      sourceResourceId: "red-main",
      colorValueId: "red",
    }));
    const draftId = claimed.items[0]!.platformProductId;
    const rerunAt = new Date("2026-09-09T00:02:00.000Z");
    expect(await draftMediaClassificationJob(database, draftId, rerunAt)).toMatchObject({ status: "queued" });
    expect(await processMediaColorVisionBackfill(database, fixture.connection, directory, rerunAt, config, async () => {
      expect(await draftMediaClassificationJob(database, draftId, rerunAt)).toMatchObject({ status: "running" });
      return classify();
    })).toBe(true);
    expect(await draftMediaClassificationJob(database, draftId)).toEqual({ status: "completed", result: "ready" });
    expect(await processMediaColorVisionBackfill(database, fixture.connection, directory, rerunAt, config, classify)).toBe(false);
  });

  test("generates square and swatch media from the refined vision result", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vision-generated-"));
    await sharp({ create: { width: 64, height: 64, channels: 3, background: "#cc2020" } })
      .png().toFile(join(directory, "red-ref.png"));
    await sharp({ create: { width: 72, height: 96, channels: 3, background: "#c82020" } })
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
    process.env.ZHIPU_API_KEY = "test-key";
    const config = readVisionClassifierConfig()!;
    const claimed = await claimPlatformProducts(database, {
      sourceProductIds: ["source-1"],
      platform: "shein-us-marketplace",
    }, "claim-vision-generated", NOW, directory, fixture.connection) as {
      items: Array<{ platformProductId: string }>;
    };

    const classify = async (): Promise<MediaColorClassificationResult> => ({
      assignments: new Map([["red-main", "red"]]),
      scenes: new Map([["red-main", "worn"]]),
      classification: {
        version: VISION_MEDIA_COLOR_CLASSIFIER_VERSION,
        status: "ready",
        colorAxisCode: "color",
        completedAt: NOW.toISOString(),
        method: "vision",
        provider: config.provider,
        model: config.model,
        configurationId: visionClassifierConfigurationId(config),
      },
    });
    await processMediaColorVisionBackfill(database, fixture.connection, directory, NOW, config, classify);

    const refined = (await getPlatformProduct(database, claimed.items[0]!.platformProductId)) as unknown as {
      content: { generatedSkcMedia?: { colors: Array<Record<string, unknown>> } };
    };
    expect(refined.content.generatedSkcMedia?.colors).toEqual([
      expect.objectContaining({
        colorValueId: "red",
        // 视觉标注为穿戴场景的图进方块图，并且裁成 1:1。
        square: expect.objectContaining({ sourceResourceId: "red-main", width: 72, height: 72 }),
        swatch: expect.objectContaining({ sourceResourceId: "red-ref", width: 80, height: 80 }),
      }),
    ]);
  });

  test("queues a new durable job after switching provider configuration", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vision-switch-"));
    const fixture = await startProductServer(collectedProduct(directory));
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
    cleanups.push(async () => {
      await database.close();
      await fixture.close();
      await rm(directory, { recursive: true, force: true });
    });
    await migrateTargetStores(database);
    await migratePublishingWorkflow(database);
    process.env.ZHIPU_API_KEY = "test-key";
    const oldConfig = readVisionClassifierConfig()!;
    const claimed = await claimPlatformProducts(database, {
      sourceProductIds: ["source-1"],
      platform: "shein-us-marketplace",
    }, "claim-vision-switch", NOW, directory, fixture.connection) as { items: Array<{ platformProductId: string }> };
    const classify = async (): Promise<MediaColorClassificationResult> => ({
      assignments: new Map(),
      classification: {
        version: VISION_MEDIA_COLOR_CLASSIFIER_VERSION,
        status: "ready",
        completedAt: NOW.toISOString(),
        method: "vision",
        provider: oldConfig.provider,
        model: oldConfig.model,
        configurationId: visionClassifierConfigurationId(oldConfig),
      },
    });
    await processMediaColorVisionBackfill(database, fixture.connection, directory, NOW, oldConfig, classify);

    const newConfig = {
      ...oldConfig,
      provider: "modelscope",
      baseUrl: "https://api-inference.modelscope.cn/v1",
      model: "Qwen/Qwen3-VL-8B-Instruct",
      fallbackModels: [],
    };
    await enqueueMissingMediaColorVisionJobs(database, new Date("2026-09-09T00:01:00.000Z"), newConfig);

    const queued = await database.queryOne<{ count: number }>(
      "SELECT COUNT(*) AS count FROM persisted_jobs WHERE kind = $1 AND status = 'queued'",
      [VISION_CLASSIFIER_JOB_KIND],
    );
    expect(Number(queued?.count)).toBe(1);
    expect(await database.queryOne(
      "SELECT job_id AS \"jobId\" FROM persisted_jobs WHERE kind = $1 AND status = 'queued'",
      [VISION_CLASSIFIER_JOB_KIND],
    )).toMatchObject({
      jobId: expect.stringContaining(visionClassifierConfigurationId(newConfig)),
    });
    expect(claimed.items[0]!.platformProductId).toBeTruthy();
  });

  test("keeps pending claims out of the local heuristic backfill", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vision-guard-"));
    const fixture = await startProductServer(collectedProduct(directory));
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
    cleanups.push(async () => {
      await database.close();
      await fixture.close();
      await rm(directory, { recursive: true, force: true });
    });
    await migrateTargetStores(database);
    await migratePublishingWorkflow(database);
    process.env.ZHIPU_API_KEY = "test-key";
    await claimPlatformProducts(database, {
      sourceProductIds: ["source-1"],
      platform: "shein-us-marketplace",
    }, "claim-vision-2", NOW, directory, fixture.connection);
    await enqueueMissingMediaColorJobs(database, NOW);
    const heuristic = await database.queryOne<{ count: number }>(
      "SELECT COUNT(*) AS count FROM persisted_jobs WHERE kind = 'platform_product_media_color'",
    );
    expect(Number(heuristic?.count)).toBe(0);
  });

  test("retries a rate limited vision failure and gives up on an invalid key", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vision-retry-"));
    const fixture = await startProductServer(collectedProduct(directory));
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
    cleanups.push(async () => {
      await database.close();
      await fixture.close();
      await rm(directory, { recursive: true, force: true });
    });
    await migrateTargetStores(database);
    await migratePublishingWorkflow(database);
    process.env.ZHIPU_API_KEY = "test-key";
    const config = readVisionClassifierConfig()!;
    const claimed = await claimPlatformProducts(database, {
      sourceProductIds: ["source-1"],
      platform: "shein-us-marketplace",
    }, "claim-vision-3", NOW, directory, fixture.connection) as { items: Array<{ platformProductId: string }> };
    const platformProductId = claimed.items[0]!.platformProductId;

    // 旧版只结束作业，草稿继续标记 pending。
    await database.execute(`
      UPDATE persisted_jobs SET status = 'completed', payload_json = '{"result":"failed"}'
      WHERE kind = $1
    `, [VISION_CLASSIFIER_JOB_KIND]);
    await enqueueMissingMediaColorVisionJobs(database, NOW, config);

    const failing = async (): Promise<MediaColorClassificationResult> => {
      throw new VisionClassifierError("vision_rate_limited", "too many", true);
    };
    expect(await processMediaColorVisionBackfill(
      database, fixture.connection, directory, new Date("2026-09-09T00:00:02.000Z"), config, failing,
    )).toBe(true);
    const queued = await database.queryOne<{ payloadJson: string }>(
      "SELECT payload_json AS \"payloadJson\" FROM persisted_jobs WHERE kind = $1 AND status = 'queued'",
      [VISION_CLASSIFIER_JOB_KIND],
    );
    expect(JSON.parse(queued!.payloadJson)).toMatchObject({ attempts: 1 });

    const invalid = async (): Promise<MediaColorClassificationResult> => {
      throw new VisionClassifierError("vision_invalid_key", "bad key", false);
    };
    // 退避窗口过后再次触发，非重试错误结束作业，同时更新草稿状态。
    expect(await processMediaColorVisionBackfill(
      database, fixture.connection, directory, new Date("2026-09-09T00:01:00.000Z"), config, invalid,
    )).toBe(true);
    const completed = await database.queryOne<{ count: number }>(
      "SELECT COUNT(*) AS count FROM persisted_jobs WHERE kind = $1 AND status = 'completed'",
      [VISION_CLASSIFIER_JOB_KIND],
    );
    expect(Number(completed?.count)).toBe(1);
    const product = (await getPlatformProduct(database, platformProductId)) as unknown as {
      content: { mediaClassification: { status: string } };
    };
    expect(product.content.mediaClassification).toMatchObject({ status: "failed", reason: "vision_invalid_key" });
    await enqueueMissingMediaColorVisionJobs(database, new Date("2026-09-09T00:02:00.000Z"), config);
    expect(await processMediaColorVisionBackfill(
      database, fixture.connection, directory, new Date("2026-09-09T00:02:00.000Z"), config, invalid,
    )).toBe(false);
  });

  test("blocks dispatch while vision refinement is pending", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vision-dispatch-"));
    const fixture = await startProductServer(collectedProduct(directory));
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
    cleanups.push(async () => {
      await database.close();
      await fixture.close();
      await rm(directory, { recursive: true, force: true });
    });
    await migrateTargetStores(database);
    await migratePublishingWorkflow(database);
    process.env.ZHIPU_API_KEY = "test-key";
    const claimed = await claimPlatformProducts(database, {
      sourceProductIds: ["source-1"],
      platform: "shein-us-marketplace",
    }, "claim-vision-5", NOW, directory, fixture.connection) as { items: Array<{ platformProductId: string }> };
    await database.execute(`INSERT INTO target_stores (store_id, name, platform, created_at)
      VALUES ('store-1', 'SHEIN 店 1', 'shein-us-marketplace', $1)`, [NOW.toISOString()]);

    let error: unknown;
    try {
      await dispatchPlatformProduct(
        database,
        claimed.items[0]!.platformProductId,
        { storeId: "store-1" },
        "dispatch-vision-1",
        new Date("2026-09-09T00:00:02.000Z"),
        directory,
        fixture.connection,
      );
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({ code: "media_classification_pending" });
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
