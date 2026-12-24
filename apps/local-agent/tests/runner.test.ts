import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApiApp } from "../../api/src/app.js";
import { createIsolatedTestDatabase } from "../../api/tests/helpers/test-db.js";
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
});
