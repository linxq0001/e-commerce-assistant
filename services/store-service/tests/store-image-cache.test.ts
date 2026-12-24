import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import { createStoreService } from "../src/service.js";
import { createSheinOpenApiClient } from "../src/shein-openapi.js";
import type { StoreAdapter } from "../src/store-browser.js";

const resources: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("store image URL cache and concurrent media upload", () => {
  test("uploads images concurrently in batches of 4 and reuses persisted (storeId, imageHash) URLs on retry or republish", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "store-img-cache-"));
    const imagesDir = await mkdtemp(join(tmpdir(), "store-img-files-"));
    resources.push({
      close: async () => {
        await rm(imagesDir, { recursive: true, force: true });
      },
    });

    const files = await Promise.all(Array.from({ length: 6 }, async (_, idx) => {
      const file = join(imagesDir, `img-${idx}.png`);
      await sharp({
        create: { width: 900, height: 900, channels: 3, background: { r: idx * 35, g: 80, b: 140 } },
      }).png().toFile(file);
      return file;
    }));

    let activeUploads = 0;
    let maxConcurrency = 0;
    let uploadCalls = 0;

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.includes("/open-api/goods/upload-pic")) {
        uploadCalls += 1;
        activeUploads += 1;
        maxConcurrency = Math.max(maxConcurrency, activeUploads);
        await new Promise((resolve) => setTimeout(resolve, 25));
        activeUploads -= 1;
        return new Response(JSON.stringify({
          code: "0",
          msg: "OK",
          info: { image_url: `https://img.example.test/shein-${uploadCalls}.png` },
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ code: "0", info: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const sheinOpenApi = createSheinOpenApiClient({
      env: "prod",
      baseUrl: "https://openapi.sheincorp.com",
      authorizeBaseUrl: "https://openapi.sheincorp.com",
      appId: "app-1",
      appSecret: "secret-1",
      fetchImpl: fetchMock,
    });

    const adapter: StoreAdapter = {
      connect: vi.fn(async () => "connected" as const),
      openPublishingPage: vi.fn(async () => ({ verified: true })),
    };
    const service = await createStoreService({
      dataDir,
      token: "store-secret",
      adapters: { "shein-us-marketplace": adapter },
      sheinOpenApi,
      recoveryIntervalMs: 0,
      quotaSyncIntervalMs: 0,
    });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await close(service.server);
        await service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const createRes = await request(baseUrl, "/v1/stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "store-img-1" },
      body: JSON.stringify({ name: "图片缓存测试店", platform: "shein-us-marketplace", platformStoreId: "GS-IMG-1" }),
    });
    const { storeId } = await createRes.json() as { storeId: string };
    await request(baseUrl, `/v1/stores/${storeId}/openapi/credentials`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ openKeyId: "ok-img-1", secretKey: "sk-img-1", environment: "prod" }),
    });

    // 7 个媒体项（6 张不同图片 + 1 项复用第 0 张垫图）
    const media = [
      ...files.map((assetRef, idx) => ({
        colorValueId: "black",
        sourceResourceId: `res-${idx}`,
        assetRef,
        sourceRole: "detail",
      })),
      {
        colorValueId: "white",
        sourceResourceId: "res-dup",
        assetRef: files[0]!,
        sourceRole: "detail",
      },
    ];

    const stepBody = (attemptId: string, mediaReceipts: Record<string, string>) => JSON.stringify({
      attemptId,
      openApiTarget: "openapi:ok-img-1",
      mediaReceipts,
      categoryId: "8735",
      content: { media },
      submissionMode: "automatic",
      revisionId: "rev-1",
      productCode: "SKU-IMG-1",
    });

    // 第一批并发 4 路上传（含同批去重复用 files[0]）
    const firstRes = await request(baseUrl, `/v1/stores/${storeId}/publication-steps/media_upload`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: stepBody("att-1", {}),
    });
    expect(firstRes.status).toBe(200);
    const firstBody = await firstRes.json() as { state: string; mediaUpload: { completed: number; total: number; receipts: Record<string, string> } };
    expect(firstBody.state).toBe("progressed");
    expect(firstBody.mediaUpload.completed).toBe(5);
    expect(maxConcurrency).toBeGreaterThanOrEqual(2);
    expect(maxConcurrency).toBeLessThanOrEqual(4);

    // 完成剩余图片
    const secondRes = await request(baseUrl, `/v1/stores/${storeId}/publication-steps/media_upload`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: stepBody("att-1", firstBody.mediaUpload.receipts),
    });
    expect(secondRes.status).toBe(200);
    const secondBody = await secondRes.json() as { state: string; verified: boolean; mediaUpload: { completed: number } };
    expect(secondBody).toMatchObject({ state: "verified", verified: true, mediaUpload: { completed: 7 } });
    expect(uploadCalls).toBe(6);

    // 新建发布尝试（重发/重试）复用同店图片，0 次调用 upload-pic 直接命中持久化缓存
    const republishRes = await request(baseUrl, `/v1/stores/${storeId}/publication-steps/media_upload`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: stepBody("att-2", {}),
    });
    expect(republishRes.status).toBe(200);
    expect(await republishRes.json()).toMatchObject({
      state: "verified",
      verified: true,
      mediaUpload: { completed: 7, total: 7 },
    });
    expect(uploadCalls).toBe(6);
  });

  test("uploads inlineMedia when server cannot read client paths, hits cache with inlineImageHashes, handles partial cache hits, fails cleanly when missing, and supports imageBase64 category suggestions", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "store-img-inline-"));
    let uploadCalls = 0;
    const categorySuggestionUrls: string[] = [];

    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.includes("/open-api/goods/upload-pic")) {
        uploadCalls += 1;
        return new Response(JSON.stringify({
          code: "0",
          msg: "OK",
          info: { image_url: `https://img.example.test/inline-${uploadCalls}.png` },
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (urlStr.includes("/open-api/goods/image-category-suggestion")) {
        const body = typeof init?.body === "string" ? JSON.parse(init.body) as { url?: string } : {};
        if (body.url) categorySuggestionUrls.push(body.url);
        return new Response(JSON.stringify({
          code: "0",
          msg: "OK",
          info: { data: [{ category_id: "8735", order: 1 }] },
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ code: "0", info: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const sheinOpenApi = createSheinOpenApiClient({
      env: "prod",
      baseUrl: "https://openapi.sheincorp.com",
      authorizeBaseUrl: "https://openapi.sheincorp.com",
      appId: "app-1",
      appSecret: "secret-1",
      fetchImpl: fetchMock,
    });

    const service = await createStoreService({
      dataDir,
      token: "store-secret",
      adapters: {
        "shein-us-marketplace": {
          connect: vi.fn(async () => "connected" as const),
          openPublishingPage: vi.fn(async () => ({ verified: true })),
        },
      },
      sheinOpenApi,
      recoveryIntervalMs: 0,
      quotaSyncIntervalMs: 0,
    });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await close(service.server);
        await service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const createRes = await request(baseUrl, "/v1/stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "store-inline-1" },
      body: JSON.stringify({ name: "云端内联图片测试店", platform: "shein-us-marketplace", platformStoreId: "GS-INLINE-1" }),
    });
    const { storeId } = await createRes.json() as { storeId: string };
    await request(baseUrl, `/v1/stores/${storeId}/openapi/credentials`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ openKeyId: "ok-inline-1", secretKey: "sk-inline-1", environment: "prod" }),
    });

    const buffers = await Promise.all([0, 1].map((idx) =>
      sharp({ create: { width: 900, height: 900, channels: 3, background: { r: idx * 80, g: 100, b: 160 } } })
        .png().toBuffer(),
    ));
    const remotePaths = [
      "/nonexistent/mac-client/3216-1/img-0.png",
      "/nonexistent/mac-client/3216-1/img-1.png",
    ];
    const hashes = Object.fromEntries(
      remotePaths.map((path, idx) => [path, createHash("sha256").update(buffers[idx]!).digest("hex")]),
    );
    const media = remotePaths.map((assetRef, idx) => ({
      colorValueId: "3216-1",
      sourceResourceId: `res-inline-${idx}`,
      assetRef,
      sourceRole: "detail",
    }));

    // 1. 服务端文件不存在，通过 inlineMedia + inlineImageHashes 成功上传并缓存
    const firstRes = await request(baseUrl, `/v1/stores/${storeId}/publication-steps/media_upload`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        attemptId: "att-inline-1",
        openApiTarget: "openapi:ok-inline-1",
        mediaReceipts: {},
        mediaBatchSize: 1,
        inlineMedia: { [remotePaths[0]!]: buffers[0]!.toString("base64") },
        inlineImageHashes: hashes,
        categoryId: "8735",
        content: { media },
        submissionMode: "automatic",
        revisionId: "rev-1",
        productCode: "SKU-INLINE-1",
      }),
    });
    expect(firstRes.status).toBe(200);
    const firstBody = await firstRes.json() as { state: string; mediaUpload: { completed: number; total: number; receipts: Record<string, string> } };
    expect(firstBody).toMatchObject({ state: "progressed", mediaUpload: { completed: 1, total: 2 } });
    expect(uploadCalls).toBe(1);

    // 2. 部分命中缓存：仅 img-0 命中持久化缓存，img-1 未传 inlineMedia 时返回 progressed 而不是直接失败
    const partialCacheRes = await request(baseUrl, `/v1/stores/${storeId}/publication-steps/media_upload`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        attemptId: "att-inline-partial",
        openApiTarget: "openapi:ok-inline-1",
        mediaReceipts: {},
        inlineMedia: {},
        inlineImageHashes: hashes,
        categoryId: "8735",
        content: { media },
        submissionMode: "automatic",
        revisionId: "rev-1",
        productCode: "SKU-INLINE-1",
      }),
    });
    expect(partialCacheRes.status).toBe(200);
    const partialBody = await partialCacheRes.json() as { state: string; mediaUpload: { completed: number; total: number; receipts: Record<string, string> } };
    expect(partialBody).toMatchObject({ state: "progressed", mediaUpload: { completed: 1, total: 2 } });
    expect(uploadCalls).toBe(1);

    // 3. 缺失文件且无缓存进展：返回 mismatch 而非死循环
    const missingRes = await request(baseUrl, `/v1/stores/${storeId}/publication-steps/media_upload`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        attemptId: "att-inline-partial",
        openApiTarget: "openapi:ok-inline-1",
        mediaReceipts: partialBody.mediaUpload.receipts,
        inlineMedia: {},
        inlineImageHashes: hashes,
        categoryId: "8735",
        content: { media },
        submissionMode: "automatic",
        revisionId: "rev-1",
        productCode: "SKU-INLINE-1",
      }),
    });
    expect(missingRes.status).toBe(200);
    const missingBody = await missingRes.json() as { state: string; verified: boolean; mismatches: string[] };
    expect(missingBody.state).toBe("mismatch");
    expect(missingBody.verified).toBe(false);
    expect(missingBody.mismatches[0]).toContain("本地图片不可读或上传中断");

    // 4. 补传第 2 张后完成，并用纯 inlineImageHashes + 空 inlineMedia 命中全量缓存
    const completeRes = await request(baseUrl, `/v1/stores/${storeId}/publication-steps/media_upload`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        attemptId: "att-inline-1",
        openApiTarget: "openapi:ok-inline-1",
        mediaReceipts: firstBody.mediaUpload.receipts,
        inlineMedia: { [remotePaths[1]!]: buffers[1]!.toString("base64") },
        inlineImageHashes: hashes,
        categoryId: "8735",
        content: { media },
        submissionMode: "automatic",
        revisionId: "rev-1",
        productCode: "SKU-INLINE-1",
      }),
    });
    expect(completeRes.status).toBe(200);
    expect(await completeRes.json()).toMatchObject({ state: "verified", verified: true, mediaUpload: { completed: 2, total: 2 } });
    expect(uploadCalls).toBe(2);

    const cacheOnlyRes = await request(baseUrl, `/v1/stores/${storeId}/publication-steps/media_upload`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        attemptId: "att-inline-2",
        openApiTarget: "openapi:ok-inline-1",
        mediaReceipts: {},
        inlineMedia: {},
        inlineImageHashes: hashes,
        categoryId: "8735",
        content: { media },
        submissionMode: "automatic",
        revisionId: "rev-1",
        productCode: "SKU-INLINE-1",
      }),
    });
    expect(cacheOnlyRes.status).toBe(200);
    expect(await cacheOnlyRes.json()).toMatchObject({ state: "verified", verified: true, mediaUpload: { completed: 2, total: 2 } });
    expect(uploadCalls).toBe(2);

    // 5. category-suggestions 支持 imageBase64 绕过服务端本地读盘
    const suggestRes = await request(baseUrl, `/v1/stores/${storeId}/category-suggestions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        imagePath: remotePaths[0],
        imageBase64: buffers[0]!.toString("base64"),
        imageFileName: "img-0.png",
      }),
    });
    expect(suggestRes.status).toBe(200);
    expect(await suggestRes.json()).toEqual({ items: [{ categoryId: "8735", order: 1 }] });
    // 6. 服务端自身磁盘可读的文件（即使 inlineMedia 为 {}）也直接从服务器磁盘读取并成功上传
    const serverDiskDir = await mkdtemp(join(tmpdir(), "store-server-disk-"));
    resources.push({
      close: async () => {
        await rm(serverDiskDir, { recursive: true, force: true });
      },
    });
    const serverFile = join(serverDiskDir, "server-only.png");
    await sharp({ create: { width: 900, height: 900, channels: 3, background: { r: 40, g: 180, b: 90 } } })
      .png().toFile(serverFile);
    const serverDiskRes = await request(baseUrl, `/v1/stores/${storeId}/publication-steps/media_upload`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        attemptId: "att-server-disk",
        openApiTarget: "openapi:ok-inline-1",
        mediaReceipts: {},
        inlineMedia: {},
        categoryId: "8735",
        content: {
          media: [{ colorValueId: "3216-1", sourceResourceId: "res-srv-0", assetRef: serverFile, sourceRole: "detail" }],
        },
        submissionMode: "automatic",
        revisionId: "rev-1",
        productCode: "SKU-SRV-1",
      }),
    });
    expect(serverDiskRes.status).toBe(200);
    expect(await serverDiskRes.json()).toMatchObject({ state: "verified", verified: true, mediaUpload: { completed: 1, total: 1 } });
    expect(uploadCalls).toBe(4);
  });
});

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: "Bearer store-secret", ...init?.headers },
  });
}
