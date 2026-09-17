import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import type { PublishingPlatformAdapter } from "../src/publishing-browser.js";
import { createPublishingService } from "../src/service.js";
import type {
  StoreConnectionRecoveryView,
  StoreConnectionStateView,
} from "../src/store-service-client.js";

const resources: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

/**
 * SHEIN 的连接由店铺服务拥有：发布服务的连接入口只启动或复用恢复流程，
 * 不再自己等人工登录，也不再写第二份连接事实。
 */
describe("target store connection recovery entry", () => {
  test("starts the store-owned recovery instead of mirroring a second connection status", async () => {
    const setConnectionStatus = vi.fn(async () => undefined);
    const startConnectionRecovery = vi.fn(async (storeId: string): Promise<StoreConnectionRecoveryView> =>
      recoveryView(storeId, "waiting_login"));
    const baseUrl = await startService({ setConnectionStatus, startConnectionRecovery });
    const storeId = await createSheinStore(baseUrl);

    const started = await request(baseUrl, `/v1/target-stores/${storeId}/connect`, { method: "POST" });
    expect(started.status).toBe(202);
    expect(await started.json()).toMatchObject({
      storeId,
      status: "waiting_login",
      recovery: { status: "waiting_login" },
    });
    expect(startConnectionRecovery).toHaveBeenCalledWith(storeId);
    expect(setConnectionStatus).not.toHaveBeenCalled();
  });

  test("returns a stable error code when a reused recovery needs human attention", async () => {
    const startConnectionRecovery = vi.fn(async (storeId: string): Promise<StoreConnectionRecoveryView> => ({
      ...recoveryView(storeId, "waiting_login"),
      status: "identity_mismatch",
      detailCode: "store_identity_mismatch",
      reused: true,
    }));
    const baseUrl = await startService({ startConnectionRecovery });
    const storeId = await createSheinStore(baseUrl);

    const mismatch = await request(baseUrl, `/v1/target-stores/${storeId}/connect`, { method: "POST" });
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toMatchObject({ code: "store_identity_mismatch" });
  });
});

function recoveryView(
  storeId: string,
  status: StoreConnectionRecoveryView["status"],
): StoreConnectionRecoveryView {
  return {
    recoveryId: "recovery-1",
    storeId,
    status,
    detailCode: "store_connection_needs_login",
    attempts: 0,
    lastCheckedAt: null,
    nextCheckAt: null,
    createdAt: "2026-09-18T00:00:00.000Z",
    updatedAt: "2026-09-18T00:00:00.000Z",
    endedAt: null,
    reused: false,
  };
}

async function startService(overrides: {
  setConnectionStatus?: (storeId: string, status: string) => Promise<void>;
  startConnectionRecovery: (storeId: string) => Promise<StoreConnectionRecoveryView>;
}): Promise<string> {
  const dataDir = await mkdtemp(join(tmpdir(), "publishing-store-connect-"));
  const service = createPublishingService({
    dataDir,
    token: "publishing-secret",
    adapters: {
      "aliexpress-global": stubAdapter("aliexpress-global"),
      "shein-us-marketplace": stubAdapter("shein-us-marketplace"),
    },
    storeService: {
      createStore: async () => ({ storeId: "unused", idempotent: false }),
      deleteStore: async () => undefined,
      setConnectionStatus: overrides.setConnectionStatus ?? (async () => undefined),
      startConnectionRecovery: overrides.startConnectionRecovery,
      readConnectionRecovery: async (): Promise<StoreConnectionStateView | undefined> => undefined,
    },
  });
  const baseUrl = await listen(service.server);
  resources.push({
    close: async () => {
      await close(service.server);
      service.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  });
  return baseUrl;
}

function stubAdapter(platform: "aliexpress-global" | "shein-us-marketplace"): PublishingPlatformAdapter {
  return {
    platform,
    connect: vi.fn(async () => "connected" as const),
    readRules: vi.fn(async () => ({ parserVersion: "fixture-1", categories: [], fields: [] })),
    fillAndVerify: vi.fn(async () => ({ verified: true as const })),
    submit: vi.fn(async () => ({ state: "platform_processing" as const })),
    syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
  };
}

async function createSheinStore(baseUrl: string): Promise<string> {
  const created = await request(baseUrl, "/v1/target-stores", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "store-recovery-entry" },
    body: JSON.stringify({
      name: "女鞋-001",
      platform: "shein-us-marketplace",
      platformStoreId: "GS2871826",
    }),
  });
  expect(created.status).toBe(201);
  return (await created.json() as { storeId: string }).storeId;
}

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: "Bearer publishing-secret", ...init?.headers },
  });
}
