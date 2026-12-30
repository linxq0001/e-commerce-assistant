import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApiApp } from "../../api/src/app.js";
import { createSchemaDatabase } from "../../api/src/db/schema-db.js";
import { persistCollectedProduct } from "../../api/src/modules/collection/collected-product-store.js";
import { savePlatformProductRevision } from "../../api/src/modules/publishing/platform-products.js";
import { saveTargetStoreRuleVersion } from "../../api/src/modules/publishing/target-store.js";
import { createIsolatedTestDatabase } from "../../api/tests/helpers/test-db.js";
import { createRealPublishingStepExecutor } from "../src/capabilities/publishing-executor.js";
import { PausedAuthError } from "../src/errors.js";
import { createDefaultJobRegistry } from "../src/registry.js";
import { LocalAgentRunner } from "../src/runner.js";
import type { BrowserSessionProvider, ZiniaoBridge } from "../src/types.js";
import { HttpWorkerClient, type FetchLike } from "../src/worker-client.js";

function createHonoFetchAdapter(app: ReturnType<typeof createApiApp>): FetchLike {
  return async (input, init) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const parsed = new URL(rawUrl);
    return await app.request(`${parsed.pathname}${parsed.search}`, init);
  };
}

describe("LocalAgentRunner E2E against real apps/api", () => {
  let mediaDir = "";
  let dbHandle: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;

  beforeAll(async () => {
    mediaDir = await mkdtemp(join(tmpdir(), "eca-local-agent-e2e-"));
    dbHandle = await createIsolatedTestDatabase("eca_local_agent_e2e_test");
  });

  afterAll(async () => {
    await dbHandle?.cleanup();
    if (mediaDir) {
      await rm(mediaDir, { recursive: true, force: true });
    }
  });

  test("executes collection.connect with paused_auth screenshot upload, control-plane resume, and domain connection sync", async () => {
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      controlPlaneToken: "cp-e2e-token",
      internalApiToken: "worker-e2e-token",
    });

    const cpHeaders = {
      "content-type": "application/json",
      Authorization: "Bearer cp-e2e-token",
    };

    const config = {
      apiBaseUrl: "https://api.local.test",
      internalApiToken: "worker-e2e-token",
      workerId: "mac-e2e-agent",
      capabilities: ["1688", "ziniao", "shopmell"] as const,
      profileDir: join(mediaDir, "profiles"),
      ziniaoBin: "ziniao",
      pollIntervalMs: 100,
      heartbeatIntervalMs: 10_000,
      leaseSeconds: 60,
      leaseRenewIntervalMs: 20_000,
      maxConcurrency: 2,
      headless: true,
    };

    let connectAttempt = 0;
    const registry = createDefaultJobRegistry({
      collectionHooks: {
        async onConnect(_ctx, payload) {
          connectAttempt += 1;
          if (connectAttempt === 1) {
            throw new PausedAuthError({
              reason: "1688 login QR code required",
              code: "1688_qr_login",
              screenshotBytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
              screenshotFilename: "1688-qr.png",
              metadata: { platform: payload.platform },
            });
          }
          return {
            platform: payload.platform,
            status: "connected",
            verifiedAt: new Date().toISOString(),
          };
        },
      },
    });

    const noopBrowsers: BrowserSessionProvider = {
      async acquireSession(options) {
        return {
          profileKey: options.profileKey,
          profileDir: join(config.profileDir, options.profileKey),
          provider: options.provider,
          openUrl: async (url) => ({ finalUrl: url, title: "Connected" }),
          screenshot: async () => new Uint8Array([137, 80, 78, 71]),
          close: async () => undefined,
        };
      },
      closeAll: async () => undefined,
    };

    const noopZiniao: ZiniaoBridge = {
      openStore: async ({ externalStoreId }) => ({ externalStoreId, connected: true }),
      verifyStoreConnection: async ({ externalStoreId }) => ({ externalStoreId, connected: true }),
      openPublishingPage: async () => ({ opened: true }),
      confirmAuthorization: async () => ({ confirmed: true }),
      runMarketAnalysis: async ({ mode }) => ({ mode, items: [] }),
    };

    const workerApi = new HttpWorkerClient({
      config: { ...config, capabilities: [...config.capabilities] },
      fetchImpl: createHonoFetchAdapter(app),
    });

    const silentLogger = {
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    };

    const runner = new LocalAgentRunner({
      config: { ...config, capabilities: [...config.capabilities] },
      workerApi,
      registry,
      browsers: noopBrowsers,
      ziniao: noopZiniao,
      logger: silentLogger,
    });

    // 1. Register heartbeat
    await runner.sendHeartbeat("idle");

    // 2. Enqueue collection.connect via collection API
    const connectReq = await app.request("/api/collection/connections/1688", {
      method: "POST",
      headers: cpHeaders,
      body: JSON.stringify({ forceVisible: true }),
    });
    expect(connectReq.status).toBe(202);
    const { jobId } = (await connectReq.json()) as { jobId: string };

    // 3. First runOnce hits PausedAuthError -> uploads screenshot -> sets job paused_auth
    const firstOutcome = await runner.runOnce();
    expect(firstOutcome).toEqual({
      claimed: true,
      jobId,
      status: "paused_auth",
    });

    const jobsAfterPauseRes = await app.request("/api/control-plane/jobs?status=paused_auth", {
      headers: { Authorization: "Bearer cp-e2e-token" },
    });
    expect(jobsAfterPauseRes.status).toBe(200);
    const { jobs: pausedJobs } = (await jobsAfterPauseRes.json()) as {
      jobs: Array<{ id: string; checkpoint: { screenshotMediaId?: string; code?: string } | null }>;
    };
    const pausedJob = pausedJobs.find((item) => item.id === jobId);
    expect(pausedJob?.checkpoint?.code).toBe("1688_qr_login");
    expect(pausedJob?.checkpoint?.screenshotMediaId).toBeTruthy();

    // 4. Control plane resumes job
    const resumeRes = await app.request(`/api/control-plane/jobs/${jobId}/resume`, {
      method: "POST",
      headers: cpHeaders,
      body: JSON.stringify({ note: "Scanned QR code on Mac" }),
    });
    expect(resumeRes.status).toBe(200);

    // 5. Second runOnce completes job and triggers cloud domain sync
    const secondOutcome = await runner.runOnce();
    expect(secondOutcome).toEqual({
      claimed: true,
      jobId,
      status: "succeeded",
    });

    // 6. Verify collection.collection_connections is now 'connected'
    const connectionsRes = await app.request("/api/collection/connections", {
      headers: { Authorization: "Bearer cp-e2e-token" },
    });
    expect(connectionsRes.status).toBe(200);
    const { items: connections } = (await connectionsRes.json()) as {
      items: Array<{ platform: string; status: string; lastVerifiedAt: string | null }>;
    };
    const conn1688 = connections.find((item) => item.platform === "1688");
    expect(conn1688?.status).toBe("connected");
    expect(conn1688?.lastVerifiedAt).toBeTruthy();

    // 7. Also verify logistics.connect_system syncs logistics_connections
    const logConnectRes = await app.request("/api/logistics/connections/shopmell", {
      method: "POST",
      headers: cpHeaders,
    });
    expect(logConnectRes.status).toBe(202);
    const logOutcome = await runner.runOnce();
    expect(logOutcome.claimed).toBe(true);
    if (logOutcome.claimed) {
      expect(logOutcome.status).toBe("succeeded");
    }

    const logConnsRes = await app.request("/api/logistics/connections", {
      headers: { Authorization: "Bearer cp-e2e-token" },
    });
    expect(logConnsRes.status).toBe(200);
    const { items: logConns } = (await logConnsRes.json()) as {
      items: Array<{ system: string; status: string }>;
    };
    expect(logConns.find((item) => item.system === "shopmell")?.status).toBe("connected");
  });

  test("executes collection.batch.run with checkpoint pause/resume and submits product via worker API", async () => {
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      controlPlaneToken: "cp-e2e-token",
      internalApiToken: "worker-e2e-token",
    });
    const cpHeaders = {
      "content-type": "application/json",
      Authorization: "Bearer cp-e2e-token",
    };
    const config = {
      apiBaseUrl: "https://api.local.test",
      internalApiToken: "worker-e2e-token",
      workerId: "mac-e2e-batch-agent",
      capabilities: ["1688"] as const,
      profileDir: join(mediaDir, "profiles-batch"),
      ziniaoBin: "ziniao",
      pollIntervalMs: 100,
      heartbeatIntervalMs: 10_000,
      leaseSeconds: 60,
      leaseRenewIntervalMs: 20_000,
      maxConcurrency: 1,
      headless: true,
    };

    const validPng = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x04, 0x00, 0x00, 0x00, 0x04, 0x00,
      0x08, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
      0xae, 0x42, 0x60, 0x82,
    ]);

    let secondItemAttempt = 0;
    const executedItemIds: string[] = [];

    const registry = createDefaultJobRegistry({
      collectionHooks: {
        async onBatchItem(ctx, item) {
          executedItemIds.push(item.itemId);
          if (item.canonicalUrl.includes("222222") && secondItemAttempt === 0) {
            secondItemAttempt += 1;
            throw new PausedAuthError({
              reason: "1688 slider captcha",
              code: "1688_slider",
              recoveryUrl: item.canonicalUrl,
            });
          }
          const img = await ctx.workerApi.uploadMedia({
            bytes: validPng,
            mimeType: "image/png",
            filename: "main.png",
            scope: "collection-media",
          });
          const ev = await ctx.workerApi.uploadMedia({
            bytes: new TextEncoder().encode("<html><body>ok</body></html>"),
            mimeType: "text/html",
            filename: "evidence.html",
            scope: "collection-evidence",
          });
          const productId = item.canonicalUrl.includes("111111") ? "111111" : "222222";
          const res = await ctx.workerApi.submitCollectedProduct({
            itemId: item.itemId,
            platform: "1688",
            submittedUrl: item.submittedUrl,
            parserVersion: "1688-product-page-1.6.0",
            product: {
              productId,
              canonicalUrl: item.canonicalUrl,
              title: { language: "zh-CN", text: `女鞋单鞋-${productId}` },
              attributes: [],
              variants: {
                axes: [],
                skus: [{ sourceSkuId: `sku-${productId}`, enabled: true, selections: [] }],
              },
              priceCandidates: [{ amount: "38.00", currency: "CNY", executable: true }],
              mediaCandidates: [
                {
                  url: `https://cbu01.alicdn.com/${productId}.png`,
                  role: "main",
                  width: 1024,
                  height: 1024,
                  mimeType: "image/png",
                  mediaId: img.mediaId,
                },
              ],
              rawEvidenceMediaId: ev.mediaId,
              rawEvidenceKind: "html",
              rawEvidenceMimeType: "text/html",
              rawEvidenceExtension: "html",
            },
          });
          return {
            status: res.duplicate ? "duplicate" : "succeeded",
            sourceProductId: res.sourceProductId,
          };
        },
      },
    });

    const runner = new LocalAgentRunner({
      config: { ...config, capabilities: [...config.capabilities] },
      workerApi: new HttpWorkerClient({
        config: { ...config, capabilities: [...config.capabilities] },
        fetchImpl: createHonoFetchAdapter(app),
      }),
      registry,
      browsers: {
        acquireSession: async (opts) => ({
          profileKey: opts.profileKey,
          profileDir: opts.profileKey,
          provider: opts.provider,
          openUrl: async (url) => ({ finalUrl: url, title: "OK" }),
          screenshot: async () => validPng,
          close: async () => undefined,
        }),
        closeAll: async () => undefined,
      },
      ziniao: {
        openStore: async ({ externalStoreId }) => ({ externalStoreId, connected: true }),
        verifyStoreConnection: async ({ externalStoreId }) => ({ externalStoreId, connected: true }),
        openPublishingPage: async () => ({ opened: true }),
        confirmAuthorization: async () => ({ confirmed: true }),
        runMarketAnalysis: async ({ mode }) => ({ mode }),
      },
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    });

    const batchRes = await app.request("/api/collection/batches", {
      method: "POST",
      headers: { ...cpHeaders, "idempotency-key": "e2e-batch-resume-1" },
      body: JSON.stringify({
        urls: [
          "https://detail.1688.com/offer/111111.html",
          "https://detail.1688.com/offer/222222.html",
        ],
      }),
    });
    expect(batchRes.status).toBe(201);
    const { batchId, jobs } = (await batchRes.json()) as {
      batchId: string;
      jobs: Array<{ id: string }>;
    };
    const batchJobId = jobs[0]!.id;

    // First run completes item 1 and pauses on item 2
    const pauseRun = await runner.runOnce();
    expect(pauseRun).toEqual({ claimed: true, jobId: batchJobId, status: "paused_auth" });

    // Resume job and verify item 1 is skipped via checkpoint.completedItemIds
    const resumeRes = await app.request(`/api/control-plane/jobs/${batchJobId}/resume`, {
      method: "POST",
      headers: cpHeaders,
      body: JSON.stringify({ note: "captcha cleared" }),
    });
    expect(resumeRes.status).toBe(200);

    const completeRun = await runner.runOnce();
    expect(completeRun).toEqual({ claimed: true, jobId: batchJobId, status: "succeeded" });
    expect(executedItemIds).toHaveLength(3); // item1, item2(paused), item2(succeeded)

    const batchCheck = await app.request(`/api/collection/batches/${batchId}`, {
      headers: { Authorization: "Bearer cp-e2e-token" },
    });
    expect(batchCheck.status).toBe(200);
    const batchData = (await batchCheck.json()) as {
      status: string;
      items: Array<{ status: string; sourceProductId: string | null }>;
    };
    expect(batchData.status).toBe("succeeded");
    expect(batchData.items.every((item) => item.status === "succeeded" && item.sourceProductId)).toBe(true);
  });

  test("executes publishing.batch.publish with real step executor, paused_auth recovery, and step evidence writeback", async () => {
    const now = new Date("2026-12-25T10:30:00.000Z");
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      publishingDataDir: join(mediaDir, "publishing-data-e2e"),
      controlPlaneToken: "cp-e2e-token",
      internalApiToken: "worker-e2e-token",
      now: () => now,
    });
    const cpHeaders = {
      "content-type": "application/json",
      Authorization: "Bearer cp-e2e-token",
    };

    const storeRes = await app.request("/api/publishing/target-stores", {
      method: "POST",
      headers: { ...cpHeaders, "idempotency-key": "e2e-pub-store-1" },
      body: JSON.stringify({
        name: "E2E Ziniao Store",
        platform: "shein-us-marketplace",
        platformStoreId: "shein-e2e-pub-01",
      }),
    });
    expect(storeRes.status).toBe(201);
    const { storeId } = (await storeRes.json()) as { storeId: string };

    await app.request(`/api/publishing/target-stores/${storeId}/defaults`, {
      method: "PUT",
      headers: cpHeaders,
      body: JSON.stringify({ currency: "USD", warehouse: "JFK", shipFrom: "CN" }),
    });

    const publishingDb = createSchemaDatabase(dbHandle.ctx.pool, "publishing");
    const collectionDb = createSchemaDatabase(dbHandle.ctx.pool, "collection");
    const storeDb = createSchemaDatabase(dbHandle.ctx.pool, "store");
    await publishingDb.execute(
      `UPDATE target_stores SET connection_status = 'connected' WHERE store_id = $1`,
      [storeId],
    );
    await storeDb.execute(
      `
        INSERT INTO store_browser_bindings (
          store_id, provider, external_store_id, external_store_name, verified_at
        ) VALUES ($1, 'ziniao', 'zn-e2e-01', 'Ziniao E2E Store', $2)
      `,
      [storeId, now.toISOString()],
    );
    await saveTargetStoreRuleVersion(
      publishingDb,
      storeId,
      "2001",
      {
        parserVersion: "shein-test-v1",
        categories: [{ id: "2001", label: "Pumps" }],
        fields: [],
      },
      now,
    );

    const validPng = Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x04, 0x00, 0x00, 0x00, 0x04, 0x00,
      0x08, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
      0xae, 0x42, 0x60, 0x82,
    ]);
    const collected = await persistCollectedProduct(collectionDb, mediaDir, {
      platform: "1688",
      submittedUrl: "https://detail.1688.com/offer/66665555.html",
      parserVersion: "1688-v1",
      now,
      captured: {
        productId: "66665555",
        canonicalUrl: "https://detail.1688.com/offer/66665555.html",
        title: { language: "zh-CN", text: "E2E女鞋发布款" },
        standardCategoryId: "women-shoes.pumps",
        attributes: [{ name: "重量", value: "500g" }],
        variants: {
          axes: [],
          skus: [{ sourceSkuId: "sku-e2e-pub-1", enabled: true, selections: [] }],
        },
        priceCandidates: [{ amount: "40", currency: "CNY", executable: true }],
        mediaCandidates: [
          {
            url: "https://cbu01.alicdn.com/e2e-pub-main.png",
            role: "main",
            width: 1024,
            height: 1024,
            mimeType: "image/png",
            body: validPng,
          },
        ],
        rawEvidence: new TextEncoder().encode("<html></html>"),
      },
    });

    const claimRes = await app.request("/api/publishing/platform-drafts/claims", {
      method: "POST",
      headers: { ...cpHeaders, "idempotency-key": "e2e-pub-claim-1" },
      body: JSON.stringify({
        sourceProductIds: [collected.sourceProductId],
        platform: "shein-us-marketplace",
      }),
    });
    expect(claimRes.status).toBe(201);
    const { items: claimedItems } = (await claimRes.json()) as {
      items: Array<{ platformProductId: string }>;
    };
    const draftId = claimedItems[0]!.platformProductId;
    const revRes = await app.request(`/api/publishing/platform-drafts/${draftId}`, {
      headers: { Authorization: "Bearer cp-e2e-token" },
    });
    const draftDetail = (await revRes.json()) as {
      content: Record<string, unknown> & { skus: Array<Record<string, unknown>> };
    };
    const updatedRev = (await savePlatformProductRevision(
      publishingDb,
      draftId,
      {
        ...draftDetail.content,
        categoryId: "2001",
        productCode: { value: "E2E-PUB-001", source: "manual" },
        title: { value: "Women Comfort Classic Pumps", source: "manual" },
        description: { value: "Stylish classic women pumps", source: "manual" },
        categoryResolution: {
          selectedCategoryId: "2001",
          selectedCategoryLabel: "Pumps",
          confidence: "high",
          source: "manual",
        },
        copyGeneration: {
          status: "manual_confirmed",
          qualityPassed: true,
        },
        skus: draftDetail.content.skus.map((sku) => ({
          ...sku,
          price: { amount: "29.99", currency: "USD", confirmed: true },
          inventory: 10,
          package: {
            weightGrams: 500,
            dimensionsCm: { length: 28, width: 16, height: 10 },
            volumeCubicCm: 4480,
          },
        })),
      },
      now,
    )) as { revisionId: string };

    let ziniaoLoggedIn = false;
    const scriptSteps: string[] = [];

    const config = {
      apiBaseUrl: "https://api.local.test",
      internalApiToken: "worker-e2e-token",
      workerId: "mac-e2e-pub-agent",
      capabilities: ["ziniao"] as const,
      profileDir: join(mediaDir, "profiles-pub"),
      ziniaoBin: "ziniao-cli",
      pollIntervalMs: 100,
      heartbeatIntervalMs: 10_000,
      leaseSeconds: 60,
      leaseRenewIntervalMs: 20_000,
      maxConcurrency: 1,
      headless: true,
    };

    const runner = new LocalAgentRunner({
      config: { ...config, capabilities: [...config.capabilities] },
      workerApi: new HttpWorkerClient({
        config: { ...config, capabilities: [...config.capabilities] },
        fetchImpl: createHonoFetchAdapter(app),
      }),
      registry: createDefaultJobRegistry({
        publishingExecutor: createRealPublishingStepExecutor(),
      }),
      browsers: {
        acquireSession: async (opts) => ({
          profileKey: opts.profileKey,
          profileDir: opts.profileKey,
          provider: opts.provider,
          openUrl: async (url) => ({ finalUrl: url, title: "OK" }),
          screenshot: async () => validPng,
          close: async () => undefined,
        }),
        closeAll: async () => undefined,
      },
      ziniao: {
        openStore: async ({ externalStoreId }) => ({
          externalStoreId,
          connected: ziniaoLoggedIn,
          cdpUrl: "http://127.0.0.1:9222",
          ...(ziniaoLoggedIn ? {} : { detailCode: "ziniao_login_required" }),
        }),
        verifyStoreConnection: async ({ externalStoreId }) => ({
          externalStoreId,
          connected: ziniaoLoggedIn,
          cdpUrl: "http://127.0.0.1:9222",
        }),
        openPublishingPage: async () => ({
          opened: true,
          url: "https://sellerhub.shein.com/#/product/add",
        }),
        confirmAuthorization: async () => ({ confirmed: true }),
        runMarketAnalysis: async ({ mode }) => ({ mode }),
        execPageScript: async ({ script }) => {
          const match = /"step":"([^"]+)"/.exec(script);
          if (match?.[1]) scriptSteps.push(match[1]);
          return { authRequired: false, observedRevisionId: updatedRev.revisionId };
        },
      },
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    });

    const batchPubRes = await app.request("/api/publishing/platform-drafts/batch-publish", {
      method: "POST",
      headers: { ...cpHeaders, "idempotency-key": "e2e-pub-batch-1" },
      body: JSON.stringify({
        platform: "shein-us-marketplace",
        confirmed: true,
        drafts: [{ draftId, revisionId: updatedRev.revisionId }],
        storeIds: [storeId],
      }),
    });
    expect(batchPubRes.status).toBe(202);
    const { jobId } = (await batchPubRes.json()) as { jobId: string };

    // 1. First run prepares batch and pauses on editor_binding because Ziniao is not logged in
    const pausedRun = await runner.runOnce();
    expect(pausedRun).toEqual({ claimed: true, jobId, status: "paused_auth" });

    // 2. User logs in via Ziniao & resumes job on control-plane
    ziniaoLoggedIn = true;
    const resumeRes = await app.request(`/api/control-plane/jobs/${jobId}/resume`, {
      method: "POST",
      headers: cpHeaders,
      body: JSON.stringify({ note: "Logged into Ziniao" }),
    });
    expect(resumeRes.status).toBe(200);

    // 3. Second run finishes all manual publishing steps cleanly without repeating completed steps
    const completedRun = await runner.runOnce();
    expect(completedRun).toEqual({ claimed: true, jobId, status: "succeeded" });
    expect(scriptSteps).toEqual([
      "basic_information",
      "attributes",
      "variants",
      "sales_package_data",
      "media_upload",
      "sku_verification",
      "manual_review",
    ]);

    const opsRes = await app.request("/api/publishing/operations", {
      headers: { Authorization: "Bearer cp-e2e-token" },
    });
    expect(opsRes.status).toBe(200);
    const { items: ops } = (await opsRes.json()) as { items: Array<{ action: string }> };
    expect(ops.some((op) => op.action === "publishing_batch_job_completed")).toBe(true);
    expect(ops.some((op) => op.action === "publication_worker_step_reported")).toBe(true);
  });

  test("filters out Cloak-dependent capabilities when browser:cloak lock is held so ziniao jobs proceed", async () => {
    const claimedWithCapabilities: string[][] = [];
    const { KeyedMutex } = await import("../src/locks.js");
    const locks = new KeyedMutex();
    const runner = new LocalAgentRunner({
      config: {
        apiBaseUrl: "https://api.local.test",
        internalApiToken: "token",
        workerId: "lock-aware-worker",
        capabilities: ["1688", "shein", "ziniao"],
        profileDir: join(mediaDir, "profiles-lock-test"),
        ziniaoBin: "ziniao",
        pollIntervalMs: 100,
        heartbeatIntervalMs: 10_000,
        leaseSeconds: 60,
        leaseRenewIntervalMs: 20_000,
        maxConcurrency: 2,
        headless: true,
      },
      locks,
      workerApi: {
        heartbeat: async () => undefined,
        claimNextJob: async (options) => {
          claimedWithCapabilities.push([...(options?.capabilities ?? [])]);
          return null;
        },
        reportProgress: async () => {
          throw new Error("unused");
        },
        completeJob: async () => {
          throw new Error("unused");
        },
        failJob: async () => {
          throw new Error("unused");
        },
        uploadMedia: async () => {
          throw new Error("unused");
        },
        downloadMedia: async () => {
          throw new Error("unused");
        },
        getCollectionBatch: async () => {
          throw new Error("unused");
        },
        submitCollectedProduct: async () => {
          throw new Error("unused");
        },
        getLogisticsInboundExport: async () => {
          throw new Error("unused");
        },
      },
      registry: createDefaultJobRegistry(),
      browsers: {
        acquireSession: async () => {
          throw new Error("unused");
        },
        closeAll: async () => undefined,
      },
      ziniao: {
        openStore: async () => ({ externalStoreId: "s", connected: true }),
        verifyStoreConnection: async () => ({ externalStoreId: "s", connected: true }),
        openPublishingPage: async () => ({ opened: true }),
        confirmAuthorization: async () => ({ confirmed: true }),
        runMarketAnalysis: async () => ({}),
      },
    });

    await runner.runOnce();
    expect(claimedWithCapabilities[0]).toEqual(["1688", "shein", "ziniao"]);

    await locks.runExclusive("browser:cloak", async () => {
      await runner.runOnce();
    });
    expect(claimedWithCapabilities[1]).toEqual(["ziniao"]);
  });
});
