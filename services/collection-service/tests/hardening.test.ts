import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAsyncServiceDatabase } from "@commerce/service-runtime";
import type { BrowserContext } from "playwright-core";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import { collectionServiceDefinition } from "../src/definition.js";
import type {
  BrowserSessionBoundary,
  CapturedProduct,
  CollectionSourceAdapter,
  SourcePlatform,
} from "../src/browser-session.js";
import { SourceLoginRequiredError } from "../src/browser-session.js";
import { collectionRoutes } from "../src/collection-route-directory.js";
import { createCollectionService } from "../src/service.js";
import { createCollectionWorker } from "../src/worker-runtime.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("collection service hardening", () => {
  test("publishes a complete authenticated OpenAPI operation for every collection route", async () => {
    const harness = await startHarness();
    const response = await request(harness.baseUrl, "/v1/openapi.json");
    const document = await response.json() as {
      openapi: string;
      paths: Record<string, Record<string, {
        operationId?: string;
        security?: unknown[];
        responses?: Record<string, { content?: Record<string, unknown> }>;
        parameters?: Array<{ name?: string; in?: string; required?: boolean }>;
      }>>;
    };
    const expectedPaths = [...new Set(collectionRoutes.map(([, , path]) => path))];
    const expectedPathSet = new Set<string>(expectedPaths);

    expect(document.openapi).toBe("3.1.0");
    expect(Object.keys(document.paths)).toEqual(expect.arrayContaining(expectedPaths));
    for (const [operationId, method, path] of collectionRoutes) {
      expect(document.paths[path]![method.toLowerCase()]?.operationId).toBe(
        operationId,
      );
    }
    for (const [path, methods] of Object.entries(document.paths)) {
      for (const operation of Object.values(methods)) {
        expect(operation.operationId, path).toEqual(expect.any(String));
        expect(operation.security, path).toEqual([{ bearerAuth: [] }]);
        expect(Object.keys(operation.responses ?? {}), path).toContain("401");
        expect(Object.keys(operation.responses ?? {}).some((status) => /^2\d\d$/.test(status)), path)
          .toBe(true);
        if (expectedPathSet.has(path)) {
          expect(Object.values(operation.responses ?? {}).every((entry) => entry.content), path)
            .toBe(true);
        }
        for (const parameterName of [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!)) {
          expect(operation.parameters, `${path} is missing ${parameterName}`).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                name: parameterName,
                in: "path",
                required: true,
              }),
            ]),
          );
        }
      }
    }
    expect(document.paths["/v1/shared-products"]!.get?.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "platform", in: "query" }),
        expect.objectContaining({ name: "standardCategoryId", in: "query" }),
        expect.objectContaining({ name: "qualityIssue", in: "query" }),
        expect.objectContaining({ name: "archived", in: "query" }),
        expect.objectContaining({ name: "limit", in: "query" }),
        expect.objectContaining({ name: "offset", in: "query" }),
      ]),
    );
  });

  test("filters and paginates a ten-thousand-product pool before applying the limit", async () => {
    const harness = await startHarness();
    const database = await openAsyncServiceDatabase(collectionServiceDefinition, { dataDir: harness.dataDir });
    const collectedAt = "2026-08-20T00:00:00.000Z";
    await database.execute(`
      INSERT INTO source_products (
        source_product_id, platform, platform_product_id, canonical_url,
        submitted_url, parser_version, source_category_json,
        standard_category_id, title_language, title_text, attributes_json,
        variant_axes_json, skus_json, purchase_price_json,
        quality_issues_json, collected_at, archived, created_at, updated_at
      )
      SELECT
        'product-' || g,
        CASE WHEN g = 0 THEN 'shein' ELSE '1688' END,
        g::text,
        'https://example.com/products/' || g,
        'https://example.com/products/' || g,
        'fixture-1.0.0',
        NULL,
        'adult-fashion-jewelry.necklace',
        'en',
        'Necklace ' || g,
        '[]',
        '[]',
        json_build_array(json_build_object('sourceSkuId', g::text || '-sku', 'enabled', true))::text,
        NULL,
        '[]',
        $1,
        0,
        $1,
        $1
      FROM generate_series(0, 9999) AS g
    `, [collectedAt]);
    await database.close();

    const response = await request(
      harness.baseUrl,
      "/v1/shared-products?platform=shein&limit=20",
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      items: [expect.objectContaining({ sourceProductId: "product-0" })],
    });
    const hints = await request(harness.baseUrl, "/v1/duplicate-hints?limit=9");
    expect(hints.status).toBe(200);
    expect(await hints.json()).toEqual({ items: [] });
  });

  test("uses one context and at most three pages per source while sources progress independently", async () => {
    const activePages = { "1688": 0, shein: 0, aliexpress: 0 };
    const maximumPages = { "1688": 0, shein: 0, aliexpress: 0 };
    const activeContexts = { "1688": 0, shein: 0, aliexpress: 0 };
    const maximumContexts = { "1688": 0, shein: 0, aliexpress: 0 };
    let activeSources = 0;
    let maximumSources = 0;
    const boundary: BrowserSessionBoundary = {
      openPersistentContext: vi.fn(async (
        { platform }: Parameters<BrowserSessionBoundary["openPersistentContext"]>[0],
      ) => {
        activeContexts[platform] += 1;
        maximumContexts[platform] = Math.max(
          maximumContexts[platform],
          activeContexts[platform],
        );
        return {
          close: vi.fn(async () => {
            activeContexts[platform] -= 1;
          }),
        } as unknown as BrowserContext;
      }),
    };
    const createAdapter = (platform: SourcePlatform): CollectionSourceAdapter => ({
      platform,
      connect: vi.fn(async () => "connected" as const),
      captureProduct: vi.fn(async (_context, url) => {
        activePages[platform] += 1;
        maximumPages[platform] = Math.max(maximumPages[platform], activePages[platform]);
        if (activePages[platform] === 1) {
          activeSources += 1;
          maximumSources = Math.max(maximumSources, activeSources);
        }
        await new Promise((resolve) => setTimeout(resolve, 8));
        activePages[platform] -= 1;
        if (activePages[platform] === 0) activeSources -= 1;
        return fixtureProduct(platform, url);
      }),
      discoverProducts: vi.fn(),
    });
    const adapters = {
      "1688": createAdapter("1688"),
      shein: createAdapter("shein"),
      aliexpress: createAdapter("aliexpress"),
    };
    const harness = await startHarness(boundary, adapters);
    await connect(harness.baseUrl, "1688");
    await connect(harness.baseUrl, "shein");
    maximumContexts["1688"] = 0;
    maximumContexts.shein = 0;
    const urls = [
      ...Array.from({ length: 8 }, (_, index) =>
        `https://detail.1688.com/offer/${1_000 + index}.html`,
      ),
      ...Array.from({ length: 8 }, (_, index) =>
        `https://us.shein.com/Necklace-p-${2_000 + index}.html`,
      ),
    ];
    const response = await request(harness.baseUrl, "/v1/collection-batches", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "parallel" },
      body: JSON.stringify({ urls }),
    });
    expect(response.status).toBe(201);
    await harness.worker.runUntilIdle();

    expect(maximumPages["1688"]).toBe(3);
    expect(maximumPages.shein).toBe(3);
    expect(maximumContexts["1688"]).toBe(1);
    expect(maximumContexts.shein).toBe(1);
    expect(maximumSources).toBeGreaterThanOrEqual(2);
    const operations = JSON.stringify(
      await (await request(harness.baseUrl, "/v1/operations")).json(),
    );
    expect(operations).toContain("product_collected");
    expect(operations).not.toContain("collection-secret");
    expect(operations).not.toMatch(/cookie|password/i);
  });

  test("returns without spinning when another worker owns the profile lease", async () => {
    const harness = await startHarness();
    await connect(harness.baseUrl, "1688");
    await request(harness.baseUrl, "/v1/collection-batches", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "lease-conflict" },
      body: JSON.stringify({ urls: ["https://detail.1688.com/offer/1001.html"] }),
    });
    const database = await openAsyncServiceDatabase(collectionServiceDefinition, { dataDir: harness.dataDir });
    await database.execute(`
      UPDATE collection_connections SET lease_owner = 'other-worker',
        lease_expires_at = '2999-01-01T00:00:00.000Z' WHERE platform = '1688'
    `);
    await database.close();

    const result = await Promise.race([
      harness.worker.runUntilIdle().then(() => "returned"),
      new Promise<string>((resolve) => setTimeout(() => resolve("timed-out"), 100)),
    ]);

    expect(result).toBe("returned");
    const batches = await (await request(harness.baseUrl, "/v1/collection-batches")).json() as {
      items: Array<{ counts: Record<string, number> }>;
    };
    expect(batches.items[0]?.counts.queued).toBe(1);
  });

  test("moves the whole claimed source group to login wait when one page detects login", async () => {
    const recoveryUrl = "https://detail.1688.com/offer/1.html";
    let captures = 0;
    let openCount = 0;
    const visibility: boolean[] = [];
    let stopOtherCaptures!: () => void;
    const contextClosed = new Promise<void>((resolve) => { stopOtherCaptures = resolve; });
    const workerContextClose = vi.fn(async () => stopOtherCaptures());
    const boundary: BrowserSessionBoundary = {
      openPersistentContext: vi.fn(async ({ visible }) => {
        openCount += 1;
        visibility.push(visible);
        return {
          close: openCount === 1 ? vi.fn(async () => undefined) : workerContextClose,
        } as unknown as BrowserContext;
      }),
    };
    const createAdapter = (platform: SourcePlatform): CollectionSourceAdapter => ({
      platform,
      connect: vi.fn(async (_context, options) =>
        options?.waitForLogin ? "needs_login" as const : "connected" as const,
      ),
      captureProduct: vi.fn(async (_context, url) => {
        captures += 1;
        if (platform === "1688" && captures === 1) {
          throw new SourceLoginRequiredError(platform, recoveryUrl);
        }
        await contextClosed;
        throw new Error(`capture aborted for ${url}`);
      }),
      discoverProducts: vi.fn(),
    });
    const adapters = {
      "1688": createAdapter("1688"),
      shein: createAdapter("shein"),
      aliexpress: createAdapter("aliexpress"),
    };
    const harness = await startHarness(boundary, adapters);
    await connect(harness.baseUrl, "1688");
    const created = await request(harness.baseUrl, "/v1/collection-batches", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "login-group" },
      body: JSON.stringify({
        urls: [1, 2, 3].map((id) => `https://detail.1688.com/offer/${id}.html`),
      }),
    });
    const { batchId } = await created.json() as { batchId: string };

    await harness.worker.runUntilIdle();

    const batch = await (await request(
      harness.baseUrl,
      `/v1/collection-batches/${batchId}`,
    )).json() as { counts: Record<string, number> };
    expect(batch.counts.needs_login).toBe(3);
    expect(visibility).toContain(true);
    expect(adapters["1688"].connect).toHaveBeenCalledWith(
      expect.anything(),
      { waitForLogin: true, recoveryUrl },
    );
    expect(workerContextClose).toHaveBeenCalled();
    expect((await (await request(harness.baseUrl, "/v1/shared-products")).json() as { items: unknown[] }).items)
      .toEqual([]);
  });

  test("opens the login page directly when a queued batch has no active source session", async () => {
    const visibility: boolean[] = [];
    const boundary: BrowserSessionBoundary = {
      openPersistentContext: vi.fn(async ({ visible }) => {
        visibility.push(visible);
        return { close: vi.fn() } as unknown as BrowserContext;
      }),
    };
    const adapters = defaultAdapters();
    adapters["1688"].connect = vi.fn(async (_context, options) => {
      expect(options).toEqual({
        waitForLogin: true,
        recoveryUrl: "https://detail.1688.com/offer/1001.html",
      });
      return "needs_login" as const;
    });
    const harness = await startHarness(boundary, adapters);
    const created = await request(harness.baseUrl, "/v1/collection-batches", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "open-login-page" },
      body: JSON.stringify({ urls: ["https://detail.1688.com/offer/1001.html"] }),
    });
    const { batchId } = await created.json() as { batchId: string };

    await harness.worker.runOnce();

    expect(visibility).toEqual([true]);
    const batch = await (await request(
      harness.baseUrl,
      `/v1/collection-batches/${batchId}`,
    )).json() as { counts: Record<string, number> };
    expect(batch.counts.needs_login).toBe(1);
  });

  test("opens one visible login page after a worker restart for persisted login-blocked work", async () => {
    const visibility: boolean[] = [];
    const boundary: BrowserSessionBoundary = {
      openPersistentContext: vi.fn(async ({ visible }) => {
        visibility.push(visible);
        return { close: vi.fn() } as unknown as BrowserContext;
      }),
    };
    const adapters = defaultAdapters();
    adapters["1688"].connect = vi.fn(async () => "needs_login" as const);
    const harness = await startHarness(boundary, adapters);
    const created = await request(harness.baseUrl, "/v1/collection-batches", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "recover-persisted-login" },
      body: JSON.stringify({ urls: ["https://detail.1688.com/offer/1001.html"] }),
    });
    expect(created.status).toBe(201);
    await harness.worker.runOnce();
    expect(visibility).toEqual([true]);

    await harness.worker.close();
    const restartedWorker = await createCollectionWorker({
      dataDir: harness.dataDir,
      browserSessions: boundary,
      adapters,
    });
    try {
      await restartedWorker.runOnce();
      expect(visibility).toEqual([true, true]);
    } finally {
      await restartedWorker.close();
    }
  });

  test("marks claimed items interrupted when the browser context cannot start", async () => {
    let openCount = 0;
    const boundary: BrowserSessionBoundary = {
      openPersistentContext: vi.fn(async () => {
        openCount += 1;
        if (openCount > 1) throw new Error("browser failed to start");
        return { close: vi.fn() } as unknown as BrowserContext;
      }),
    };
    const harness = await startHarness(boundary);
    await connect(harness.baseUrl, "1688");
    const created = await request(harness.baseUrl, "/v1/collection-batches", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "context-start" },
      body: JSON.stringify({ urls: ["https://detail.1688.com/offer/1001.html"] }),
    });
    const { batchId } = await created.json() as { batchId: string };

    await harness.worker.runUntilIdle();

    const batch = await (await request(
      harness.baseUrl,
      `/v1/collection-batches/${batchId}`,
    )).json() as { status: string; items: Array<{ status: string; errorCode: string }> };
    expect(batch).toMatchObject({
      status: "interrupted",
      items: [{ status: "interrupted", errorCode: "browser_context_start_failed" }],
    });
  });

  test("persists a stable list discovery error for the API and workspace", async () => {
    const adapters = defaultAdapters();
    adapters.shein.discoverProducts = vi.fn(async () => {
      throw new Error("sensitive source detail");
    });
    const harness = await startHarness(undefined, adapters);
    await connect(harness.baseUrl, "shein");
    const created = await request(harness.baseUrl, "/v1/collection-batches", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "list-error" },
      body: JSON.stringify({ listUrl: "https://us.shein.com/Women-Jewelry-c-3634.html" }),
    });
    const { batchId } = await created.json() as { batchId: string };

    await harness.worker.runUntilIdle();

    expect(await (await request(harness.baseUrl, `/v1/collection-batches/${batchId}`)).json())
      .toMatchObject({
        status: "failed",
        discoveryErrorCode: "list_discovery_failed",
        discoveryErrorDetail: "The authorized list could not be discovered.",
      });
  });

  test("rolls back discovered items when the cursor checkpoint fails", async () => {
    const adapters = defaultAdapters();
    adapters.shein.discoverProducts = vi.fn(async () => ({
      productUrls: [
        "https://us.shein.com/Necklace-p-1001.html",
        "https://us.shein.com/Necklace-p-1002.html",
      ],
      nextCursor: "page-2",
    }));
    const harness = await startHarness(undefined, adapters);
    await connect(harness.baseUrl, "shein");
    const created = await request(harness.baseUrl, "/v1/collection-batches", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "checkpoint-failure",
      },
      body: JSON.stringify({
        listUrl: "https://us.shein.com/Women-Jewelry-c-3634.html",
      }),
    });
    const { batchId } = (await created.json()) as { batchId: string };
    const database = await openAsyncServiceDatabase(collectionServiceDefinition, { dataDir: harness.dataDir });
    await database.exec(`
      CREATE OR REPLACE FUNCTION fail_collection_checkpoint_fn() RETURNS trigger AS $$
      BEGIN
        IF NEW.discovered_count > OLD.discovered_count THEN
          RAISE EXCEPTION 'checkpoint failed';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER fail_collection_checkpoint
      BEFORE UPDATE OF discovered_count ON collection_batches
      FOR EACH ROW
      EXECUTE FUNCTION fail_collection_checkpoint_fn();
    `);
    await database.close();

    await harness.worker.runOnce();

    expect(
      await (
        await request(
          harness.baseUrl,
          `/v1/collection-batches/${batchId}`,
        )
      ).json(),
    ).toMatchObject({
      discoveryStatus: "failed",
      discoveredCount: 0,
      items: [],
    });
  });
});

async function startHarness(
  boundary: BrowserSessionBoundary = {
    openPersistentContext: vi.fn(async () => ({ close: vi.fn() }) as unknown as BrowserContext),
  },
  adapters?: Record<SourcePlatform, CollectionSourceAdapter>,
) {
  const dataDir = await mkdtemp(join(tmpdir(), "collection-hardening-test-"));
  const actualAdapters = adapters ?? defaultAdapters();
  const service = await createCollectionService({
    dataDir,
    token: "collection-secret",
    browserSessions: boundary,
    adapters: actualAdapters,
  });
  const worker = await createCollectionWorker({
    dataDir,
    browserSessions: boundary,
    adapters: actualAdapters,
  });
  const baseUrl = await listen(service.server);
  resources.push({
    close: async () => {
      await worker.close();
      await close(service.server);
      await service.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  });
  return { baseUrl, dataDir, worker };
}

function defaultAdapters() {
  const create = (platform: SourcePlatform): CollectionSourceAdapter => ({
    platform,
    connect: vi.fn(async () => "connected" as const),
    captureProduct: vi.fn(async (_context, url) => fixtureProduct(platform, url)),
    discoverProducts: vi.fn(),
  });
  return { "1688": create("1688"), shein: create("shein"), aliexpress: create("aliexpress") };
}

function fixtureProduct(platform: SourcePlatform, url: string): CapturedProduct {
  const id = /(?:offer\/|p-)(\d+)/.exec(url)![1]!;
  return {
    productId: id,
    canonicalUrl: url,
    title: { language: "en", text: `Necklace ${id}` },
    standardCategoryId: "adult-fashion-jewelry.necklace",
    attributes: [],
    variants: { axes: [], skus: [{ sourceSkuId: `${id}-sku`, enabled: true, selections: [] }] },
    priceCandidates: [],
    mediaCandidates: [{
      url: `https://img.example/${id}.jpg`, role: "main", width: 1200, height: 1200,
      mimeType: "image/jpeg", body: new Uint8Array([0xff, 0xd8, Number(id) % 255]),
    }],
    rawEvidence: new TextEncoder().encode(`{"id":"${id}"}`),
  };
}

async function connect(baseUrl: string, platform: SourcePlatform) {
  expect(
    (await request(baseUrl, `/v1/collection-connections/${platform}`, { method: "POST" })).status,
  ).toBe(200);
}

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: "Bearer collection-secret", ...init?.headers },
  });
}
