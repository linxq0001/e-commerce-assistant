import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { openAsyncServiceDatabase } from "@commerce/service-runtime";
import { createPng } from "../../../tests/support/media-fixtures.js";
import { publishingServiceDefinition } from "../src/definition.js";
import { generatedSkcMediaDirectory } from "../src/generated-skc-media.js";
import { savePlatformProductMediaClassification } from "../src/platform-products.js";
import {
  closePublicationFixtures,
  recordingAdapter,
  request,
  startHarness,
} from "./support/publication-fixture.js";

afterEach(closePublicationFixtures);

describe("platform draft local detail media upload", () => {
  test("uploads, serves, reorders, preserves across classification, dispatches, and cleans up detail images", async () => {
    const adapter = { ...recordingAdapter(), platform: "shein-us-marketplace" as const };
    const harness = await startHarness(adapter);

    const claim = await request(harness.baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "detail-media-claim" },
      body: JSON.stringify({ sourceProductIds: ["collected-product-1"], platform: "shein-us-marketplace" }),
    });
    expect(claim.status).toBe(201);
    const claimed = (await claim.json() as {
      items: Array<{ draftId: string; content: { media: Array<{ sourceResourceId: string }> } }>;
    }).items[0]!;
    const draftId = claimed.draftId;
    const originalFirstId = claimed.content.media[0]!.sourceResourceId;

    const missingColor = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/media`, {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: createPng(1000, 1000),
    });
    expect(missingColor.status).toBe(400);

    const badImage = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/media?colorValueId=white`, {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: new Uint8Array([1, 2, 3, 4]),
    });
    expect(badImage.status).toBe(422);

    const pngBytes = createPng(1200, 1200);
    const uploaded = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/media?colorValueId=white`, {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: pngBytes,
    });
    expect(uploaded.status).toBe(201);
    const uploadedBody = await uploaded.json() as {
      draft: { version: number; content: { media: Array<{ sourceResourceId: string; sourceRole: string | null; colorValueId?: string; assetRef: string }> } };
      media: { sourceResourceId: string; sourceRole: string | null; colorValueId: string; assetRef: string; width: number; height: number };
    };
    expect(uploadedBody.media.sourceResourceId.startsWith("manual-detail:")).toBe(true);
    expect(uploadedBody.media.sourceRole).toBe("detail");
    expect(uploadedBody.media.colorValueId).toBe("white");
    expect(uploadedBody.media.width).toBe(1200);
    expect(uploadedBody.media.height).toBe(1200);
    expect(existsSync(uploadedBody.media.assetRef)).toBe(true);

    const fetched = await request(
      harness.baseUrl,
      `/v1/platform-drafts/${draftId}/media/${encodeURIComponent(uploadedBody.media.sourceResourceId)}`,
    );
    expect(fetched.status).toBe(200);
    expect(fetched.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await fetched.arrayBuffer())).toEqual(pngBytes);

    // 后台重新运行视觉分色覆盖系统图时，手工上传的详情图必须保留，同时验证生成图预览端点。
    const generatedDir = generatedSkcMediaDirectory(harness.dataDir, "collected-product-1");
    mkdirSync(generatedDir, { recursive: true });
    const generatedSquarePath = join(generatedDir, "white-square.png");
    const generatedSquareBytes = createPng(800, 800);
    writeFileSync(generatedSquarePath, generatedSquareBytes);
    const db = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: harness.dataDir });
    try {
      await savePlatformProductMediaClassification(
        db,
        draftId,
        {
          sourceProductId: "collected-product-1",
          archived: false,
          source: { platform: "1688", productId: "SPU-1", canonicalUrl: "https://detail.1688.com/offer/1.html" },
          title: { language: "zh", text: "商品" },
          attributes: [],
          resources: [{
            resourceId: originalFirstId,
            kind: "image",
            role: "main",
            skcId: "white",
            sourceUrl: "https://img.example/01.jpg",
            resourceRef: "main/01.jpg",
            localPath: "/tmp/01.jpg",
            mimeType: "image/jpeg",
            sha256: "abc",
            byteSize: 1024,
            width: 800,
            height: 800,
          }],
          variants: { axes: [], skus: [] },
        },
        {
          classification: { version: 1, status: "ready", colorAxisCode: "color", completedAt: new Date().toISOString() },
          assignments: new Map([[originalFirstId, "white"]]),
        },
        {
          version: 1,
          generatedAt: new Date().toISOString(),
          colors: [{
            colorValueId: "white",
            square: {
              assetRef: generatedSquarePath,
              width: 800,
              height: 800,
              sourceResourceId: originalFirstId,
            },
          }],
        },
        new Date(),
      );
    } finally {
      await db.close();
    }

    const generatedPreview = await request(
      harness.baseUrl,
      `/v1/platform-drafts/${draftId}/generated-media?colorValueId=white&slot=square`,
    );
    expect(generatedPreview.status).toBe(200);
    expect(generatedPreview.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await generatedPreview.arrayBuffer())).toEqual(generatedSquareBytes);

    const missingGeneratedSlot = await request(
      harness.baseUrl,
      `/v1/platform-drafts/${draftId}/generated-media?colorValueId=white&slot=swatch`,
    );
    expect(missingGeneratedSlot.status).toBe(404);

    const invalidGeneratedSlot = await request(
      harness.baseUrl,
      `/v1/platform-drafts/${draftId}/generated-media?colorValueId=white&slot=bad`,
    );
    expect(invalidGeneratedSlot.status).toBe(400);

    const manualSwatchRes = await request(
      harness.baseUrl,
      `/v1/platform-drafts/${draftId}/generated-media/swatch`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ colorValueId: "white", color: "#460809" }),
      },
    );
    expect(manualSwatchRes.status).toBe(200);
    expect(await manualSwatchRes.json()).toMatchObject({
      colorValueId: "white",
      swatch: { color: "#460809", width: 80, height: 80, sourceResourceId: "manual:swatch" },
    });
    const updatedSwatchPreview = await request(
      harness.baseUrl,
      `/v1/platform-drafts/${draftId}/generated-media?colorValueId=white&slot=swatch`,
    );
    expect(updatedSwatchPreview.status).toBe(200);
    expect(updatedSwatchPreview.headers.get("content-type")).toBe("image/png");

    const afterClassify = await (await request(harness.baseUrl, `/v1/platform-drafts/${draftId}`)).json() as {
      content: { media: Array<{ sourceResourceId: string }> };
    };
    expect(afterClassify.content.media.map((item) => item.sourceResourceId)).toContain(uploadedBody.media.sourceResourceId);

    // 表单保存可以把新上传的详情图排到前面，并分派到店铺草稿。
    const reordered = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        media: [
          { sourceResourceId: uploadedBody.media.sourceResourceId },
          { sourceResourceId: originalFirstId },
        ],
      }),
    });
    expect(reordered.status).toBe(201);
    const reorderedBody = await reordered.json() as { content: { media: Array<{ sourceResourceId: string }> } };
    expect(reorderedBody.content.media.map((item) => item.sourceResourceId)).toEqual([
      uploadedBody.media.sourceResourceId,
      originalFirstId,
    ]);

    const classificationPath = `/v1/platform-drafts/${draftId}/media-classification`;
    const started = await request(harness.baseUrl, classificationPath, { method: "POST" });
    expect(started.status).toBe(202);
    expect(await started.json()).toMatchObject({ status: "queued" });
    const progress = await request(harness.baseUrl, classificationPath);
    expect(await progress.json()).toMatchObject({ status: "queued" });

    const deleted = await request(harness.baseUrl, `/v1/platform-products/${draftId}`, { method: "DELETE" });
    expect(deleted.status).toBe(200);
    expect((await request(harness.baseUrl, classificationPath, { method: "POST" })).status).toBe(404);
    expect(existsSync(uploadedBody.media.assetRef)).toBe(false);
    vi.restoreAllMocks();
  });
});
