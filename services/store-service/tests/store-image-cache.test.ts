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
});

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: "Bearer store-secret", ...init?.headers },
  });
}
