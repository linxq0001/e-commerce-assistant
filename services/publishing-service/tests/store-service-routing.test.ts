import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createStoreServiceClient } from "../src/store-service-client.js";
import { createStoreServicePublishingAdapter } from "../src/shein-publishing-adapter.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("publishing-service store routing split", () => {
  test("routes OpenAPI/metadata calls to openApiBaseUrl with X-Internal-Token and local calls to baseUrl", async () => {
    const calls: Array<{ url: string; internalToken: string | null }> = [];
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({ url: String(input), internalToken: headers.get("x-internal-token") });
      if (String(input).includes("/publish-quotas")) {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ recoveryId: "r-1" }), { status: 202 });
    }) as typeof fetch;

    const client = createStoreServiceClient({
      baseUrl: "http://local-store:4104",
      openApiBaseUrl: "http://cloud-store:4104",
      token: "svc-tok",
      internalToken: "int-tok",
    });

    await client.readPublishQuotas?.(["store-1"]);
    await client.startConnectionRecovery("store-1");

    expect(calls[0]?.url).toContain("http://cloud-store:4104/v1/stores/publish-quotas");
    expect(calls[0]?.internalToken).toBe("int-tok");
    expect(calls[1]?.url).toBe("http://local-store:4104/v1/stores/store-1/connection-recoveries");
    expect(calls[1]?.internalToken).toBe("int-tok");
  });

  test("falls back from openApiBaseUrl to local baseUrl on 501 for hybrid routes", async () => {
    const calls: Array<{ url: string; internalToken: string | null }> = [];
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const url = String(input);
      calls.push({ url, internalToken: headers.get("x-internal-token") });
      if (url.startsWith("http://cloud-store:4104")) {
        return new Response(JSON.stringify({ code: "local_execution_required" }), { status: 501 });
      }
      return new Response(JSON.stringify({ categoryId: "cat-1", attributes: [] }), { status: 200 });
    }) as typeof fetch;

    const adapter = createStoreServicePublishingAdapter({
      baseUrl: "http://local-store:4104",
      openApiBaseUrl: "http://cloud-store:4104",
      token: "svc-tok",
      internalToken: "int-tok",
    });

    const rules = await adapter.readRules({
      storeId: "store-1",
      platformStoreId: "GS1",
      profileDirectory: "/tmp/p",
      categoryId: "cat-1",
      maxPages: 2,
    });

    expect(rules).toEqual({ categoryId: "cat-1", attributes: [] });
    expect(calls).toEqual([
      { url: "http://cloud-store:4104/v1/stores/store-1/rules", internalToken: "int-tok" },
      { url: "http://local-store:4104/v1/stores/store-1/rules", internalToken: "int-tok" },
    ]);
  });

  test("attaches inlineMedia and inlineImageHashes for remote media_upload and imageBase64 for suggestCategories, omitting on loopback", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pub-inline-media-"));
    try {
      const files = await Promise.all([0, 1].map(async (idx) => {
        const file = join(dir, `shoe-${idx}.png`);
        await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: idx * 100, g: 40, b: 200 } } })
          .png().toFile(file);
        return file;
      }));
      const bodies: Array<{ url: string; body: Record<string, unknown> }> = [];
      globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : {};
        bodies.push({ url: String(input), body });
        if (String(input).includes("category-suggestions")) {
          return new Response(JSON.stringify({ items: [{ categoryId: "8735" }] }), { status: 200 });
        }
        return new Response(JSON.stringify({ state: "verified", verified: true }), { status: 200 });
      }) as typeof fetch;

      const receipt0 = createHash("sha256").update(`1:${files[0]!}`).digest("hex");
      const content = {
        media: [
          { colorValueId: "3216-1", sourceResourceId: "r-0", assetRef: files[0]!, sourceRole: "detail" },
          { colorValueId: "3216-1", sourceResourceId: "r-1", assetRef: files[1]!, sourceRole: "detail" },
        ],
      };

      const splitAdapter = createStoreServicePublishingAdapter({
        baseUrl: "http://127.0.0.1:4104",
        openApiBaseUrl: "https://cloud.example.test/internal/store",
        token: "svc-tok",
        internalToken: "int-tok",
      });
      await splitAdapter.runPublicationStep!({
        attemptId: "att-1",
        openApiTarget: "openapi:ok-1",
        mediaReceipts: { [receipt0]: "https://img.example.test/0.png" },
        step: "media_upload",
        storeId: "store-1",
        platformStoreId: "GS1",
        profileDirectory: "/tmp/p",
        categoryId: "8735",
        content,
        revisionId: "rev-1",
        productCode: "P-1",
        maxPages: 2,
        submissionMode: "automatic",
      });
      await splitAdapter.suggestCategories!({
        storeId: "store-1",
        imagePath: files[0]!,
      });

      const localAdapter = createStoreServicePublishingAdapter({
        baseUrl: "http://127.0.0.1:4104",
        token: "svc-tok",
      });
      await localAdapter.runPublicationStep!({
        attemptId: "att-2",
        openApiTarget: "openapi:ok-1",
        mediaReceipts: {},
        step: "media_upload",
        storeId: "store-1",
        platformStoreId: "GS1",
        profileDirectory: "/tmp/p",
        categoryId: "8735",
        content,
        revisionId: "rev-1",
        productCode: "P-1",
        maxPages: 2,
        submissionMode: "automatic",
      });
      await localAdapter.suggestCategories!({
        storeId: "store-1",
        imagePath: files[0]!,
      });

      expect(bodies[0]?.url).toContain("https://cloud.example.test/internal/store/v1/stores/store-1/publication-steps/media_upload");
      expect(Object.keys((bodies[0]?.body.inlineMedia as Record<string, string>) ?? {})).toEqual([files[1]]);
      expect(Object.keys((bodies[0]?.body.inlineImageHashes as Record<string, string>) ?? {}).sort()).toEqual([files[0]!, files[1]!].sort());

      expect(bodies[1]?.url).toContain("https://cloud.example.test/internal/store/v1/stores/store-1/category-suggestions");
      expect(typeof bodies[1]?.body.imageBase64).toBe("string");
      expect(bodies[1]?.body.imageFileName).toBe("shoe-0.png");

      expect(bodies[2]?.url).toBe("http://127.0.0.1:4104/v1/stores/store-1/publication-steps/media_upload");
      expect(bodies[2]?.body.inlineMedia).toBeUndefined();
      expect(bodies[2]?.body.inlineImageHashes).toBeUndefined();

      expect(bodies[3]?.url).toBe("http://127.0.0.1:4104/v1/stores/store-1/category-suggestions");
      expect(bodies[3]?.body.imageBase64).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("retries transient failures on media_upload and returns resource_timeout when unreachable, without retrying automatic_submission", async () => {
    let fetchCalls = 0;
    globalThis.fetch = vi.fn(async () => {
      fetchCalls += 1;
      throw new TypeError("fetch failed");
    }) as typeof fetch;

    const adapter = createStoreServicePublishingAdapter({
      baseUrl: "http://127.0.0.1:4104",
      openApiBaseUrl: "https://cloud.example.test/internal/store",
      token: "svc-tok",
      internalToken: "int-tok",
    });

    const mediaResult = await adapter.runPublicationStep!({
      attemptId: "att-retry-1",
      openApiTarget: "openapi:ok-1",
      mediaReceipts: {},
      step: "media_upload",
      storeId: "store-1",
      platformStoreId: "GS1",
      profileDirectory: "/tmp/p",
      categoryId: "8735",
      content: { media: [] },
      revisionId: "rev-1",
      productCode: "P-1",
      maxPages: 2,
      submissionMode: "automatic",
    });

    expect(mediaResult).toEqual({
      state: "resource_timeout",
      verified: false,
      reason: "The store service could not be reached.",
    });
    expect(fetchCalls).toBe(3);

    fetchCalls = 0;
    await expect(adapter.runPublicationStep!({
      attemptId: "att-retry-2",
      openApiTarget: "openapi:ok-1",
      mediaReceipts: {},
      step: "automatic_submission",
      storeId: "store-1",
      platformStoreId: "GS1",
      profileDirectory: "/tmp/p",
      categoryId: "8735",
      content: { media: [] },
      revisionId: "rev-1",
      productCode: "P-1",
      maxPages: 2,
      submissionMode: "automatic",
    })).rejects.toThrow("The store service could not be reached.");
    expect(fetchCalls).toBe(1);
  });
});
