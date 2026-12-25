import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createApiApp } from "../../apps/api/src/app.js";
import { createSchemaDatabase } from "../../apps/api/src/db/schema-db.js";
import { createIsolatedTestDatabase } from "../../apps/api/tests/helpers/test-db.js";
import { ALL_SUPPORTED_JOB_TYPES, createDefaultJobRegistry } from "../../apps/local-agent/src/registry.js";
import { LocalAgentRunner } from "../../apps/local-agent/src/runner.js";
import type { BrowserSessionProvider, ZiniaoBridge } from "../../apps/local-agent/src/types.js";
import { HttpWorkerClient } from "../../apps/local-agent/src/worker-client.js";

const INTERNAL_TOKEN = "e2e-internal-token";
const CP_TOKEN = "e2e-cp-token";

const silentLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

function createFixtureBrowsers(): BrowserSessionProvider {
  return {
    acquireSession: vi.fn(async (opts) => ({
      profileDir: `/tmp/fixture-${opts.profileKey}`,
      context: {
        pages: () => [],
        newPage: async () => ({
          goto: async () => null,
          url: () => "https://www.1688.com/",
          title: async () => "1688 Fixture",
          close: async () => undefined,
        }),
      } as never,
      close: async () => undefined,
    })),
    closeAll: vi.fn(async () => undefined),
  };
}

function createFixtureZiniao(): ZiniaoBridge {
  return {
    openStore: vi.fn(async () => ({ connected: true, cdpUrl: "ws://127.0.0.1:9222/fixture" })),
    verifyStoreConnection: vi.fn(async () => ({ connected: true })),
    openPublishingPage: vi.fn(async () => ({ opened: true, url: "https://seller.shein.com/publish" })),
    confirmAuthorization: vi.fn(async () => ({ confirmed: true })),
    runMarketAnalysis: vi.fn(async () => ({ rows: [{ keyword: "women boots", score: 98 }] })),
  };
}

describe("API <-> platform.jobs <-> local-agent E2E integration", () => {
  let mediaDir = "";
  let dbHandle: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
  let app: ReturnType<typeof createApiApp>;
  let workerClient: HttpWorkerClient;
  let cpHeaders: Record<string, string>;

  beforeAll(async () => {
    mediaDir = await mkdtemp(join(tmpdir(), "eca-e2e-media-"));
    dbHandle = await createIsolatedTestDatabase("eca_api_local_agent_e2e");
    app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      internalApiToken: INTERNAL_TOKEN,
      controlPlaneToken: CP_TOKEN,
    });

    cpHeaders = {
      "content-type": "application/json",
      authorization: `Bearer ${CP_TOKEN}`,
    };

    const fetchViaApp: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      return app.request(url, init);
    };

    workerClient = new HttpWorkerClient({
      config: {
        apiBaseUrl: "http://local-e2e.test",
        internalApiToken: INTERNAL_TOKEN,
        workerId: "e2e-mac-agent",
        capabilities: ["1688", "aliexpress", "shein", "ziniao", "cloak", "shopmell"],
        leaseSeconds: 60,
      },
      fetchImpl: fetchViaApp,
    });
  });

  afterAll(async () => {
    await dbHandle?.cleanup();
    if (mediaDir) {
      await rm(mediaDir, { recursive: true, force: true });
    }
  });

  function makeRunner(overrides?: {
    collectionHooks?: Parameters<typeof createDefaultJobRegistry>[0]["collectionHooks"];
    logisticsHooks?: Parameters<typeof createDefaultJobRegistry>[0]["logisticsHooks"];
    publishingExecutor?: Parameters<typeof createDefaultJobRegistry>[0]["publishingExecutor"];
    radarExecutor?: Parameters<typeof createDefaultJobRegistry>[0]["radarExecutor"];
    ziniao?: ZiniaoBridge;
  }) {
    return new LocalAgentRunner({
      config: {
        apiBaseUrl: "http://local-e2e.test",
        internalApiToken: INTERNAL_TOKEN,
        workerId: "e2e-mac-agent",
        capabilities: ["1688", "aliexpress", "shein", "ziniao", "cloak", "shopmell"],
        leaseSeconds: 60,
        pollIntervalMs: 100,
        heartbeatIntervalMs: 60_000,
        maxConcurrency: 1,
        headless: true,
        profileRootDir: mediaDir,
      },
      workerApi: workerClient,
      registry: createDefaultJobRegistry({
        collectionHooks: overrides?.collectionHooks ?? {
          onConnect: async () => ({ status: "connected" }),
          onBatchItem: async (_ctx, item) => ({ status: "succeeded", sourceProductId: `sp-${item.itemId}` }),
          onSheinSearch: async () => ({ items: [{ goodsId: "123", title: "Boot" }] }),
          on1688ImageSearch: async () => ({ offers: [{ offerId: "999" }] }),
          on1688EnrichDetails: async () => ({ offers: [{ offerId: "999", weightGrams: 500 }] }),
        },
        logisticsHooks: overrides?.logisticsHooks ?? {
          onConnectSystem: async () => ({ status: "connected" }),
          onSyncRun: async () => ({ status: "completed", sourceCount: 1, linkedCount: 1 }),
          onImportInbound: async () => ({ importStatus: "imported" }),
          onBindRun: async () => ({ items: [] }),
          onRefreshRun: async () => ({ status: "completed", matchedCount: 1 }),
        },
        publishingExecutor: overrides?.publishingExecutor ?? {
          runStep: async () => ({
            publishedCount: 1,
            status: "completed",
          }),
        },
        radarExecutor: overrides?.radarExecutor ?? {
          executeCommand: async () => ({
            ok: true,
            status: 200,
            body: { updated: true },
          }),
        },
      }),
      browsers: createFixtureBrowsers(),
      ziniao: overrides?.ziniao ?? createFixtureZiniao(),
      logger: silentLogger,
    });
  }

  test("registry covers all 17 supported job types", () => {
    const registry = createDefaultJobRegistry();
    expect(registry.listTypes().sort()).toEqual([...ALL_SUPPORTED_JOB_TYPES].sort());
  });

  test("heartbeat registers online worker with all capabilities in control-plane health", async () => {
    const runner = makeRunner();
    await runner.sendHeartbeat("idle");

    const res = await app.request("/api/control-plane/health", { headers: cpHeaders });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { workers: Array<{ workerId: string; capabilities: string[] }> };
    const worker = body.workers.find((w) => w.workerId === "e2e-mac-agent");
    expect(worker).toBeDefined();
    expect(worker?.capabilities).toEqual(
      expect.arrayContaining(["1688", "aliexpress", "shein", "ziniao", "cloak", "shopmell"]),
    );
  });

  test("collection.connect enqueued via API route updates collection connection status in PG", async () => {
    const enq = await app.request("/api/collection/connections/1688", {
      method: "POST",
      headers: cpHeaders,
      body: JSON.stringify({}),
    });
    expect(enq.status).toBe(202);
    const { jobId } = (await enq.json()) as { jobId: string };

    const runner = makeRunner();
    const outcome = await runner.runOnce();
    expect(outcome).toEqual({ claimed: true, jobId, status: "succeeded" });

    const collectionDb = createSchemaDatabase(dbHandle.ctx.pool, "collection");
    const row = await collectionDb.queryOne<{ status: string }>(
      `SELECT status FROM collection_connections WHERE platform = $1`,
      ["1688"],
    );
    expect(row?.status).toBe("connected");
  });

  test("store.connect enqueued via API route executes on Ziniao capability and syncs store status", async () => {
    const createRes = await app.request("/api/stores", {
      method: "POST",
      headers: {
        ...cpHeaders,
        "idempotency-key": "e2e-store-key-1",
      },
      body: JSON.stringify({
        platform: "shein-us-marketplace",
        name: "E2E Store",
        platformStoreId: "GS-E2E-1",
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { storeId?: string; store?: { storeId: string } };
    const storeId = created.storeId ?? created.store?.storeId;
    expect(storeId).toBeTruthy();

    const connectRes = await app.request(`/api/stores/${storeId}/connect`, {
      method: "POST",
      headers: cpHeaders,
      body: JSON.stringify({}),
    });
    expect(connectRes.status).toBe(202);
    const { jobId } = (await connectRes.json()) as { jobId: string };

    const runner = makeRunner();
    const outcome = await runner.runOnce();
    expect(outcome).toEqual({ claimed: true, jobId, status: "succeeded" });

    const storeDb = createSchemaDatabase(dbHandle.ctx.pool, "store");
    const row = await storeDb.queryOne<{ connectionStatus: string }>(
      `SELECT connection_status AS "connectionStatus" FROM stores WHERE store_id = $1`,
      [storeId],
    );
    expect(row?.connectionStatus).toBe("connected");
  });

  test("publishing.batch.publish supports paused_auth -> control-plane resume -> succeeded", async () => {
    const enq = await app.request("/api/publishing/platform-drafts/batch-publish", {
      method: "POST",
      headers: {
        ...cpHeaders,
        "idempotency-key": "e2e-batch-publish-1",
      },
      body: JSON.stringify({ draftIds: [], storeIds: [] }),
    });
    expect(enq.status).toBe(202);
    const { jobId } = (await enq.json()) as { jobId: string };

    let attempt = 0;
    const { PausedAuthError } = await import("../../apps/local-agent/src/errors.js");
    const runner = makeRunner({
      publishingExecutor: {
        runStep: async () => {
          attempt += 1;
          if (attempt === 1) {
            throw new PausedAuthError({
              reason: "Captcha required",
              code: "captcha_required",
            });
          }
          return { publishedCount: 1, status: "completed" };
        },
      },
    });

    const first = await runner.runOnce();
    expect(first).toEqual({ claimed: true, jobId, status: "paused_auth" });

    const resumeRes = await app.request(`/api/control-plane/jobs/${jobId}/resume`, {
      method: "POST",
      headers: cpHeaders,
      body: JSON.stringify({}),
    });
    expect(resumeRes.status).toBe(200);

    const second = await runner.runOnce();
    expect(second).toEqual({ claimed: true, jobId, status: "succeeded" });
  });

  test("all remaining job types validate payload, execute via Worker API, and persist terminal state", async () => {
    const createStoreRes = await app.request("/api/stores", {
      method: "POST",
      headers: {
        ...cpHeaders,
        "idempotency-key": "e2e-store-key-remaining",
      },
      body: JSON.stringify({
        platform: "shein-us-marketplace",
        name: "E2E Remaining Store",
        platformStoreId: "GS-E2E-2",
      }),
    });
    expect(createStoreRes.status).toBe(201);
    const createdStore = (await createStoreRes.json()) as { storeId?: string; store?: { storeId: string } };
    const storeId = createdStore.storeId ?? createdStore.store?.storeId;
    expect(storeId).toBeTruthy();

    const createBatchRes = await app.request("/api/collection/batches", {
      method: "POST",
      headers: {
        ...cpHeaders,
        "idempotency-key": "e2e-batch-key-remaining",
      },
      body: JSON.stringify({
        urls: ["https://detail.1688.com/offer/1234567890.html"],
      }),
    });
    expect(createBatchRes.status).toBe(201);
    const createdBatch = (await createBatchRes.json()) as {
      batchId: string;
      jobs: Array<{ id: string }>;
    };

    const jobsToRun: Array<{ type: string; capability: string; payload: Record<string, unknown> }> = [
      { type: "collection.discovery.shein_search", capability: "shein", payload: { channel: "keyword", keyword: "boots" } },
      { type: "collection.discovery.1688_image_search", capability: "1688", payload: { imageUrl: "https://example.com/a.jpg" } },
      { type: "collection.discovery.1688_enrich_details", capability: "1688", payload: { candidates: [{ offerId: "999" }] } },
      { type: "store.connection.recovery", capability: "ziniao", payload: { storeId } },
      { type: "store.open_publishing_page", capability: "ziniao", payload: { storeId, title: "Publish" } },
      { type: "store.confirm_authorization", capability: "ziniao", payload: { storeId, challengeId: "ch-1" } },
      { type: "store.market_analysis", capability: "ziniao", payload: { storeId, mode: "keywords", query: {} } },
      { type: "logistics.connect_system", capability: "shopmell", payload: { system: "shopmell" } },
      { type: "logistics.sync_run", capability: "shopmell", payload: { runId: "sync-1" } },
      { type: "logistics.import_inbound", capability: "shopmell", payload: { exportId: "exp-1" } },
      { type: "logistics.bind_run", capability: "shopmell", payload: { bindId: "bind-1" } },
      { type: "logistics.refresh_run", capability: "shopmell", payload: { refreshId: "ref-1" } },
      {
        type: "selection.radar.command",
        capability: "ziniao",
        payload: {
          method: "POST",
          path: "/v2/radar/signals/refresh",
          body: {},
          requiredCapabilities: ["ziniao"],
        },
      },
    ];

    const runner = makeRunner();
    const enqueuedIds: Array<{ type: string; jobId: string }> = createdBatch.jobs.map((job) => ({
      type: "collection.batch.run",
      jobId: job.id,
    }));

    for (const j of jobsToRun) {
      const res = await app.request("/api/control-plane/jobs", {
        method: "POST",
        headers: cpHeaders,
        body: JSON.stringify(j),
      });
      expect(res.status, `enqueue ${j.type}`).toBe(201);
      const body = (await res.json()) as { job: { id: string } };
      enqueuedIds.push({ type: j.type, jobId: body.job.id });
    }

    const failures: string[] = [];
    for (let i = 0; i < enqueuedIds.length; i++) {
      const outcome = await runner.runOnce();
      if (!outcome.claimed || outcome.status !== "succeeded") {
        failures.push(`run #${i}: ${JSON.stringify(outcome)}`);
      }
    }

    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("PUT /api/browser-settings headless toggle propagates to running local-agent without restart", async () => {
    const initialRes = await app.request("/api/browser-settings", { headers: cpHeaders });
    expect(initialRes.status).toBe(200);
    const initial = (await initialRes.json()) as { headless: boolean };
    expect(initial.headless).toBe(true);

    const runner = makeRunner();
    const updateFalseRes = await app.request("/api/browser-settings", {
      method: "PUT",
      headers: cpHeaders,
      body: JSON.stringify({ headless: false }),
    });
    expect(updateFalseRes.status).toBe(200);
    expect(((await updateFalseRes.json()) as { headless: boolean }).headless).toBe(false);

    await runner.sendHeartbeat("idle");
    expect(workerClient.getLatestRuntimeConfig()).toEqual({ headless: false });

    const updateTrueRes = await app.request("/api/browser-settings", {
      method: "PUT",
      headers: cpHeaders,
      body: JSON.stringify({ headless: true }),
    });
    expect(updateTrueRes.status).toBe(200);
    expect(((await updateTrueRes.json()) as { headless: boolean }).headless).toBe(true);

    await runner.runOnce();
    expect(workerClient.getLatestRuntimeConfig()).toEqual({ headless: true });
  });
});
