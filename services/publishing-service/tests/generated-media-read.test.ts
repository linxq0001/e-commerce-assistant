import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, test } from "vitest";
import { openAsyncServiceDatabase } from "@commerce/service-runtime";
import { close, listen } from "../../../tests/support/http-service.js";
import { createPng } from "../../../tests/support/media-fixtures.js";
import { publishingServiceDefinition } from "../src/definition.js";
import { generatedSkcMediaDirectory } from "../src/generated-skc-media.js";
import { savePlatformProductMediaClassification } from "../src/platform-products.js";
import { readPlatformDraftGeneratedMediaFile } from "../src/publishing-draft-media.js";
import {
  closePublicationFixtures,
  recordingAdapter,
  request,
  startHarness,
} from "./support/publication-fixture.js";

const extraServers: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(extraServers.splice(0).map((item) => item.close()));
  await closePublicationFixtures();
});

describe("readPlatformDraftGeneratedMediaFile", () => {
  test("relocates cross-host paths and lazy-generates missing swatch and square images", async () => {
    const adapter = { ...recordingAdapter(), platform: "shein-us-marketplace" as const };
    const harness = await startHarness(adapter);

    const claim = await request(harness.baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "gen-media-read-claim" },
      body: JSON.stringify({ sourceProductIds: ["collected-product-1"], platform: "shein-us-marketplace" }),
    });
    expect(claim.status).toBe(201);
    const claimed = (await claim.json() as {
      items: Array<{
        draftId: string;
        sourceProductId: string;
        content: { media: Array<{ sourceResourceId: string; sourceAssetRef: string }> };
      }>;
    }).items[0]!;
    const draftId = claimed.draftId;
    const sourceResourceId = claimed.content.media[0]!.sourceResourceId;
    const sourceAssetRef = claimed.content.media[0]!.sourceAssetRef;

    const db = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: harness.dataDir });
    const generatedDir = generatedSkcMediaDirectory(harness.dataDir, claimed.sourceProductId);
    mkdirSync(generatedDir, { recursive: true });

    // 1. Existing file on local/cloud disk with a different host's absolute path in assetRef
    const relocatedSwatchBytes = createPng(80, 80);
    writeFileSync(join(generatedDir, "red-swatch.png"), relocatedSwatchBytes);

    await savePlatformProductMediaClassification(
      db,
      draftId,
      {
        sourceProductId: claimed.sourceProductId,
        archived: false,
        source: { platform: "1688", productId: "SPU-1", canonicalUrl: "https://detail.1688.com/offer/1.html" },
        title: { language: "zh", text: "商品" },
        attributes: [],
        resources: [{
          resourceId: sourceResourceId,
          kind: "image",
          role: "main",
          skcId: "black",
          sourceUrl: "https://img.example/01.jpg",
          resourceRef: sourceAssetRef,
          localPath: "/tmp/01.jpg",
          mimeType: "image/jpeg",
          sha256: "abc",
          byteSize: 1024,
          width: 900,
          height: 600,
        }],
        variants: { axes: [], skus: [] },
      },
      {
        classification: { version: 1, status: "ready", colorAxisCode: "color", completedAt: "2026-12-24T00:00:00.000Z" },
        assignments: new Map([[sourceResourceId, "black"]]),
      },
      {
        version: 2,
        generatedAt: "2026-12-24T00:00:00.000Z",
        colors: [
          {
            colorValueId: "red",
            swatch: {
              assetRef: `/Users/other-host/product/1688/publishing/generated-media/${claimed.sourceProductId}/red-swatch.png`,
              width: 80,
              height: 80,
              sourceResourceId: "manual:swatch",
              color: "#c81d25",
            },
          },
          {
            colorValueId: "black",
            swatch: {
              assetRef: `/Users/other-host/product/1688/publishing/generated-media/${claimed.sourceProductId}/black-swatch.png`,
              width: 80,
              height: 80,
              sourceResourceId: "manual:swatch",
              color: "#1b1b1b",
            },
            square: {
              assetRef: `/Users/other-host/product/1688/publishing/generated-media/${claimed.sourceProductId}/black-square.jpg`,
              width: 800,
              height: 800,
              sourceResourceId,
            },
          },
        ],
      },
      new Date("2026-12-24T00:00:00.000Z"),
    );

    const relocated = await readPlatformDraftGeneratedMediaFile(
      db,
      harness.dataDir,
      draftId,
      "red",
      "swatch",
    );
    expect(relocated.contentType).toBe("image/png");
    expect(new Uint8Array(relocated.bytes)).toEqual(relocatedSwatchBytes);

    // 2. Missing swatch on disk -> lazy-generated from target.color and cached on disk
    const swatchPath = join(generatedDir, "black-swatch.png");
    expect(existsSync(swatchPath)).toBe(false);
    const lazySwatch = await readPlatformDraftGeneratedMediaFile(
      db,
      harness.dataDir,
      draftId,
      "black",
      "swatch",
    );
    expect(lazySwatch.contentType).toBe("image/png");
    expect(lazySwatch.bytes.byteLength).toBeGreaterThan(0);
    expect(existsSync(swatchPath)).toBe(true);
    const swatchMeta = await sharp(lazySwatch.bytes).metadata();
    expect(swatchMeta.width).toBe(80);
    expect(swatchMeta.height).toBe(80);

    // 3. Missing square on disk -> fetched via collectionService and cropped + cached on disk
    const sourceImageBytes = await sharp({
      create: { width: 900, height: 600, channels: 3, background: { r: 20, g: 30, b: 40 } },
    }).jpeg().toBuffer();
    const assetServer = createServer((req, res) => {
      const parsed = new URL(req.url ?? "/", "http://127.0.0.1");
      if (
        req.method === "GET"
        && parsed.pathname === `/v1/shared-products/${encodeURIComponent(claimed.sourceProductId)}/assets`
        && parsed.searchParams.get("ref") === sourceAssetRef
      ) {
        res.writeHead(200, { "content-type": "image/jpeg" });
        res.end(sourceImageBytes);
        return;
      }
      res.writeHead(404).end();
    });
    const assetBaseUrl = await listen(assetServer);
    extraServers.push({ close: () => close(assetServer) });

    const squarePath = join(generatedDir, "black-square.jpg");
    expect(existsSync(squarePath)).toBe(false);
    const lazySquare = await readPlatformDraftGeneratedMediaFile(
      db,
      harness.dataDir,
      draftId,
      "black",
      "square",
      { baseUrl: assetBaseUrl, token: "collection-secret" },
    );
    expect(lazySquare.contentType).toBe("image/jpeg");
    expect(lazySquare.bytes.byteLength).toBeGreaterThan(0);
    expect(existsSync(squarePath)).toBe(true);
    const squareMeta = await sharp(lazySquare.bytes).metadata();
    expect(squareMeta.width).toBe(600);
    expect(squareMeta.height).toBe(600);

    await db.close();
  });
});
