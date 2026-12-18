import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext } from "playwright-core";
import { afterEach, describe, expect, test, vi } from "vitest";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { close, listen } from "../../../tests/support/http-service.js";
import type {
  BrowserSessionBoundary,
  CapturedProduct,
  CollectionSourceAdapter,
  SourcePlatform,
} from "../src/browser-session.js";
import { createCollectionService } from "../src/service.js";
import { createCollectionWorker } from "../src/worker-runtime.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("collection service backup and restore", () => {
  test("restores collected products and local media without carrying browser or secret state", async () => {
    const source = await startHarness("source-secret");
    await connect(source.baseUrl, source.token);
    await collect(source);

    const backupResponse = await request(source.baseUrl, source.token, "/v1/backups");
    expect(backupResponse.status).toBe(200);
    const backup = new Uint8Array(await backupResponse.arrayBuffer());
    const files = unzipSync(backup);
    const paths = Object.keys(files);
    expect(paths).toContain("database.json");
    expect(paths).toContain("config/non-sensitive.json");
    expect(paths.some((path) => path.startsWith("resources/"))).toBe(true);
    expect(paths.some((path) => path.includes("/evidence/"))).toBe(true);
    expect(paths.some((path) => /profile|cookie|secret|staging/i.test(path))).toBe(false);
    const config = strFromU8(files["config/non-sensitive.json"]!);
    expect(config).not.toContain(source.token);

    const target = await startHarness("target-secret");
    const restore = await request(target.baseUrl, target.token, "/v1/restores", {
      method: "POST",
      headers: { "content-type": "application/zip" },
      body: backup,
    });
    expect(restore.status).toBe(200);
    const restoredProducts = await json(request(target.baseUrl, target.token, "/v1/shared-products"));
    expect(restoredProducts.items).toEqual([
      expect.objectContaining({
        title: expect.objectContaining({ text: "Backup necklace" }),
      }),
    ]);
    const restoredProduct = await json(
      request(target.baseUrl, target.token, `/v1/shared-products/${restoredProducts.items[0].sourceProductId}`),
    );
    expect(restoredProduct.evidence).toEqual([
      expect.objectContaining({ kind: "binary", byteSize: 27 }),
    ]);
    expect(
      (await json(request(target.baseUrl, target.token, "/v1/collection-connections"))).items,
    ).toEqual([
      expect.objectContaining({ platform: "1688", status: "needs_login" }),
      expect.objectContaining({ platform: "shein", status: "needs_login" }),
      expect.objectContaining({ platform: "aliexpress", status: "needs_login" }),
    ]);
  });

  test("rejects a corrupt package before changing the empty target", async () => {
    const source = await startHarness("source-secret");
    await connect(source.baseUrl, source.token);
    await collect(source);
    const valid = new Uint8Array(
      await (await request(source.baseUrl, source.token, "/v1/backups")).arrayBuffer(),
    );
    const files = unzipSync(valid);
    files["database.json"] = strToU8("corrupted");
    const corrupted = zipSync(files);
    const target = await startHarness("target-secret");

    const response = await request(target.baseUrl, target.token, "/v1/restores", {
      method: "POST",
      headers: { "content-type": "application/zip" },
      body: corrupted,
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "invalid_backup_package" });
    expect((await json(request(target.baseUrl, target.token, "/v1/shared-products"))).items)
      .toEqual([]);
  });
});

async function startHarness(token: string) {
  const dataDir = await mkdtemp(join(tmpdir(), "collection-backup-test-"));
  const boundary: BrowserSessionBoundary = {
    openPersistentContext: vi.fn(async () => ({ close: vi.fn() }) as unknown as BrowserContext),
  };
  const createAdapter = (platform: SourcePlatform): CollectionSourceAdapter => ({
    platform,
    connect: vi.fn(async () => "connected" as const),
    captureProduct: vi.fn(async () => fixtureProduct()),
    discoverProducts: vi.fn(),
  });
  const adapters = {
    "1688": createAdapter("1688"),
    shein: createAdapter("shein"),
    aliexpress: createAdapter("aliexpress"),
  };
  const service = await createCollectionService({ dataDir, token, browserSessions: boundary, adapters });
  const worker = await createCollectionWorker({ dataDir, browserSessions: boundary, adapters });
  const baseUrl = await listen(service.server);
  resources.push({
    close: async () => {
      await worker.close();
      await close(service.server);
      await service.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  });
  return { baseUrl, token, worker };
}

async function connect(baseUrl: string, token: string) {
  expect(
    (await request(baseUrl, token, "/v1/collection-connections/1688", { method: "POST" })).status,
  ).toBe(200);
}

async function collect(harness: { baseUrl: string; token: string; worker: { runUntilIdle(): Promise<void> } }) {
  const response = await request(harness.baseUrl, harness.token, "/v1/collection-batches", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "backup-product" },
    body: JSON.stringify({ urls: ["https://detail.1688.com/offer/1001.html"] }),
  });
  expect(response.status).toBe(201);
  await harness.worker.runUntilIdle();
}

function fixtureProduct(): CapturedProduct {
  return {
    productId: "1001",
    canonicalUrl: "https://detail.1688.com/offer/1001.html",
    title: { language: "en", text: "Backup necklace" },
    standardCategoryId: "adult-fashion-jewelry.necklace",
    attributes: [],
    variants: { axes: [], skus: [{ sourceSkuId: "sku-1", enabled: true, selections: [] }] },
    priceCandidates: [],
    mediaCandidates: [{
      url: "https://img.example/backup.jpg",
      role: "main",
      width: 1200,
      height: 1200,
      mimeType: "image/jpeg",
      body: new Uint8Array([0xff, 0xd8, 1, 2, 3]),
    }],
    rawEvidence: new TextEncoder().encode('{"source":"backup-fixture"}'),
  };
}

function request(baseUrl: string, token: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, ...init?.headers },
  });
}

async function json(response: Promise<Response>) {
  // Test helpers intentionally preserve arbitrary endpoint response shapes.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (await (await response).json()) as any;
}
