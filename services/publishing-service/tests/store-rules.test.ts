import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { openAsyncServiceDatabase } from "@commerce/service-runtime";
import { close, listen } from "../../../tests/support/http-service.js";
import { publishingServiceDefinition } from "../src/definition.js";
import type { PublishingPlatformAdapter } from "../src/publishing-browser.js";
import { createPublishingService } from "../src/service.js";
import type {
  StoreConnectionRecoveryView,
  StoreConnectionStateView,
} from "../src/store-service-client.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("target store rules", () => {
  test("creates an isolated store connection and versions rules read from its page", async () => {
    const adapter: PublishingPlatformAdapter = {
      platform: "aliexpress-global",
      connect: vi.fn(async () => "connected" as const),
      readRules: vi.fn(async () => ({
        parserVersion: "aliexpress-fixture-1",
        categories: [{ id: "200000109", label: "Necklaces" }],
        fields: [
          { id: "brand", label: "Brand", control: "select" as const, required: true, options: ["no-brand"], optionLabels: { "no-brand": "No brand" } },
          { id: "material", label: "Material", control: "select" as const, required: true, conditions: [], constraints: { maxLength: 40 } },
        ],
        media: { minimumWidth: 1000, minimumHeight: 1000 },
      })),
      fillAndVerify: vi.fn(async () => ({ verified: true })),
      submit: vi.fn(async () => ({ state: "platform_processing" as const })),
      syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
    };
    const baseUrl = await startService(adapter);

    const created = await request(baseUrl, "/v1/target-stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "store-1" },
      body: JSON.stringify({
        name: "AliExpress US",
        platform: "aliexpress-global",
      }),
    });
    expect(created.status).toBe(201);
    const { storeId } = await created.json() as { storeId: string };

    expect((await request(baseUrl, `/v1/target-stores/${storeId}/connect`, {
      method: "POST",
    })).status).toBe(200);
    const rules = await request(baseUrl, `/v1/target-stores/${storeId}/rules`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "200000109" }),
    });

    expect(rules.status).toBe(201);
    const firstRules = await rules.json() as { ruleVersionId: string };
    expect(firstRules).toMatchObject({
      storeId,
      categoryId: "200000109",
      parserVersion: "aliexpress-fixture-1",
      contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      fields: [
        expect.objectContaining({ id: "brand", required: true }),
        expect.objectContaining({ id: "material", required: true }),
      ],
      media: { minimumWidth: 1000, minimumHeight: 1000 },
    });
    const repeated = await request(baseUrl, `/v1/target-stores/${storeId}/rules`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "200000109" }),
    });
    expect(repeated.status).toBe(201);
    expect(await repeated.json()).toMatchObject({ ruleVersionId: firstRules.ruleVersionId });
    expect(adapter.connect).toHaveBeenCalledWith(expect.objectContaining({
      storeId,
      visible: true,
      profileDirectory: expect.stringContaining(`/profiles/${storeId}`),
    }));
  });

  test("starts the store-owned recovery instead of mirroring a second connection status", async () => {
    const adapter: PublishingPlatformAdapter = {
      platform: "shein-us-marketplace",
      connect: vi.fn(async () => "needs_login" as const),
      readRules: vi.fn(async () => ({ parserVersion: "shein-fixture-1", categories: [], fields: [] })),
      fillAndVerify: vi.fn(async () => ({ verified: true })),
      submit: vi.fn(async () => ({ state: "platform_processing" as const })),
      syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
    };
    const setConnectionStatus = vi.fn(async () => undefined);
    const startConnectionRecovery = vi.fn(async (storeId: string): Promise<StoreConnectionRecoveryView> => ({
      recoveryId: "recovery-1",
      storeId,
      status: "waiting_login",
      detailCode: "store_connection_needs_login",
      attempts: 0,
      lastCheckedAt: null,
      nextCheckAt: null,
      createdAt: "2026-09-17T00:00:00.000Z",
      updatedAt: "2026-09-17T00:00:00.000Z",
      endedAt: null,
      reused: false,
    }));
    const baseUrl = await startService(adapter, {
      createStore: vi.fn(async () => ({ storeId: "unused", idempotent: false })),
      deleteStore: vi.fn(async () => undefined),
      setConnectionStatus,
      startConnectionRecovery,
      readConnectionRecovery: vi.fn(async () => undefined),
    });
    const created = await request(baseUrl, "/v1/target-stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "mirror-store" },
      body: JSON.stringify({
        name: "女鞋-002",
        platform: "shein-us-marketplace",
        platformStoreId: "GS2871826",
      }),
    });
    expect(created.status).toBe(201);
    const { storeId } = await created.json() as { storeId: string };

    expect((await request(baseUrl, `/v1/target-stores/${storeId}/connect`, {
      method: "POST",
    })).status).toBe(202);
    // 店铺服务是连接状态的唯一所有者：发布服务只启动恢复流程，不再写第二份连接事实。
    expect(startConnectionRecovery).toHaveBeenCalledWith(storeId);
    expect(setConnectionStatus).not.toHaveBeenCalled();

    // 复用的恢复已经发现打开了别的店铺：按稳定错误码返回，页面不会显示成“正在等待登录”。
    startConnectionRecovery.mockResolvedValueOnce({
      recoveryId: "recovery-1",
      storeId,
      status: "identity_mismatch",
      detailCode: "store_identity_mismatch",
      attempts: 2,
      lastCheckedAt: "2026-09-17T00:00:10.000Z",
      nextCheckAt: "2026-09-17T00:00:20.000Z",
      createdAt: "2026-09-17T00:00:00.000Z",
      updatedAt: "2026-09-17T00:00:10.000Z",
      endedAt: null,
      reused: true,
    });
    const mismatch = await request(baseUrl, `/v1/target-stores/${storeId}/connect`, { method: "POST" });
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toMatchObject({ code: "store_identity_mismatch" });
  });

  test("uses separate browser profiles for two SHEIN stores", async () => {
    const adapter: PublishingPlatformAdapter = {
      platform: "shein-us-marketplace",
      connect: vi.fn(async () => "connected" as const),
      readRules: vi.fn(async () => ({
        parserVersion: "shein-fixture-1",
        categories: [{ id: "women-shoes", label: "Women Shoes" }],
        fields: [],
      })),
      fillAndVerify: vi.fn(async () => ({ verified: true })),
      submit: vi.fn(async () => ({ state: "platform_processing" as const })),
      syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
    };
    const baseUrl = await startService(adapter);
    const stores = await Promise.all(["GS10001", "GS10002"].map(async (platformStoreId, index) => {
      const response = await request(baseUrl, "/v1/target-stores", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": `shein-store-${index}` },
        body: JSON.stringify({
          name: `SHEIN Store ${index + 1}`,
          platform: "shein-us-marketplace",
          platformStoreId,
        }),
      });
      expect(response.status).toBe(201);
      return { ...(await response.json() as { storeId: string }), platformStoreId };
    }));

    const connectResponses = await Promise.all(stores.map(({ storeId }) =>
      request(baseUrl, `/v1/target-stores/${storeId}/connect`, { method: "POST" }),
    ));
    expect(connectResponses).toHaveLength(2);
    expect(connectResponses.every((response) => response.status === 200)).toBe(true);

    expect(adapter.connect).toHaveBeenCalledTimes(2);
    expect(adapter.connect).toHaveBeenCalledWith(expect.objectContaining({
      storeId: stores[0]!.storeId,
      platformStoreId: "GS10001",
      profileDirectory: expect.stringContaining("/profiles/shein-GS10001"),
    }));
    expect(adapter.connect).toHaveBeenCalledWith(expect.objectContaining({
      storeId: stores[1]!.storeId,
      platformStoreId: "GS10002",
      profileDirectory: expect.stringContaining("/profiles/shein-GS10002"),
    }));
  });

  test("rejects duplicate SHEIN platform store IDs", async () => {
    const adapter: PublishingPlatformAdapter = {
      platform: "shein-us-marketplace",
      connect: vi.fn(async () => "connected" as const),
      readRules: vi.fn(async () => ({ parserVersion: "fixture", categories: [], fields: [] })),
      fillAndVerify: vi.fn(async () => ({ verified: true })),
      submit: vi.fn(async () => ({ state: "platform_processing" as const })),
      syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
    };
    const baseUrl = await startService(adapter);
    const body = { name: "SHEIN A", platform: "shein-us-marketplace", platformStoreId: "GS10001" };
    expect((await request(baseUrl, "/v1/target-stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "first" },
      body: JSON.stringify(body),
    })).status).toBe(201);

    const duplicate = await request(baseUrl, "/v1/target-stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "second" },
      body: JSON.stringify({ ...body, name: "SHEIN B" }),
    });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ code: "platform_store_id_exists" });
  });

  test("serializes browser work for one store profile", async () => {
    let releaseConnect!: () => void;
    const connectBlocked = new Promise<void>((resolve) => { releaseConnect = resolve; });
    const adapter: PublishingPlatformAdapter = {
      platform: "aliexpress-global",
      connect: vi.fn(async () => {
        await connectBlocked;
        return "connected" as const;
      }),
      readRules: vi.fn(async () => ({
        parserVersion: "fixture", categories: [{ id: "necklaces", label: "Necklaces" }],
        fields: [],
      })),
      fillAndVerify: vi.fn(async () => ({ verified: true })),
      submit: vi.fn(async () => ({ state: "platform_processing" as const })),
      syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
    };
    const baseUrl = await startService(adapter);
    const created = await request(baseUrl, "/v1/target-stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "store-lease" },
      body: JSON.stringify({ name: "Ali", platform: "aliexpress-global" }),
    });
    const { storeId } = await created.json() as { storeId: string };

    const first = request(baseUrl, `/v1/target-stores/${storeId}/connect`, { method: "POST" });
    await vi.waitFor(() => expect(adapter.connect).toHaveBeenCalledOnce());
    const overlapping = await request(baseUrl, `/v1/target-stores/${storeId}/connect`, {
      method: "POST",
    });
    expect(overlapping.status).toBe(409);
    expect(await overlapping.json()).toMatchObject({ code: "store_profile_busy", retryable: true });
    releaseConnect();
    expect((await first).status).toBe(200);
  });

  test("bypasses browser profile lease when reading rules for OpenAPI-ready stores", async () => {
    const adapter: PublishingPlatformAdapter = {
      platform: "shein-us-marketplace",
      connect: vi.fn(async () => "connected" as const),
      readRules: vi.fn(async () => ({
        parserVersion: "shein-openapi-rules-1",
        categories: [{ id: "2853", label: "Boots" }],
        fields: [],
      })),
      fillAndVerify: vi.fn(async () => ({ verified: true })),
      submit: vi.fn(async () => ({ state: "platform_processing" as const })),
      syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
    };
    const dataDir = await mkdtemp(join(tmpdir(), "publishing-store-rules-openapi-"));
    const service = await createPublishingService({
      dataDir,
      token: "publishing-secret",
      adapters: {
        "aliexpress-global": { ...adapter, platform: "aliexpress-global" },
        "shein-us-marketplace": adapter,
      },
      storeService: {
        createStore: vi.fn(async (_body, _key, storeId) => ({ storeId, idempotent: false })),
        deleteStore: vi.fn(async () => undefined),
        setConnectionStatus: vi.fn(async () => undefined),
        startConnectionRecovery: vi.fn(async (storeId) => ({
          recoveryId: "r-1", storeId, status: "connected" as const, detailCode: null,
          attempts: 0, lastCheckedAt: null, nextCheckAt: null,
          createdAt: "2026-09-17T00:00:00.000Z", updatedAt: "2026-09-17T00:00:00.000Z", endedAt: null,
        })),
        readConnectionRecovery: vi.fn(async () => ({
          connectionStatus: "connected",
          openApiReady: true,
          recovery: null,
        })),
      },
    });
    const baseUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await close(service.server);
        await service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const created = await request(baseUrl, "/v1/target-stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "openapi-store-lease" },
      body: JSON.stringify({ name: "女鞋-004", platform: "shein-us-marketplace", platformStoreId: "GS5225090" }),
    });
    expect(created.status).toBe(201);
    const { storeId } = await created.json() as { storeId: string };

    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir });
    try {
      await database.execute(
        "UPDATE target_stores SET connection_status = 'connected', lease_owner = 'bg-worker', lease_expires_at = $1 WHERE store_id = $2",
        [new Date(Date.now() + 5 * 60_000).toISOString(), storeId],
      );
    } finally {
      await database.close();
    }

    const rulesResponse = await request(baseUrl, `/v1/target-stores/${storeId}/rules`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "2853" }),
    });
    expect(rulesResponse.status).toBe(201);
    expect(await rulesResponse.json()).toMatchObject({
      storeId,
      categoryId: "2853",
      parserVersion: "shein-openapi-rules-1",
    });
  });
});

async function startService(
  adapter: PublishingPlatformAdapter,
  storeService?: {
    createStore(body: unknown, idempotencyKey: string, storeId: string): Promise<{ storeId: string; idempotent: boolean }>;
    deleteStore(storeId: string): Promise<void>;
    setConnectionStatus(storeId: string, status: string): Promise<void>;
    startConnectionRecovery(storeId: string): Promise<StoreConnectionRecoveryView>;
    readConnectionRecovery(storeId: string): Promise<StoreConnectionStateView | undefined>;
  },
): Promise<string> {
  const dataDir = await mkdtemp(join(tmpdir(), "publishing-store-rules-"));
  const service = await createPublishingService({
    dataDir,
    token: "publishing-secret",
    adapters: {
      "aliexpress-global": adapter,
      "shein-us-marketplace": { ...adapter, platform: "shein-us-marketplace" },
    },
    ...(storeService ? { storeService } : {}),
  });
  const baseUrl = await listen(service.server);
  resources.push({
    close: async () => {
      await close(service.server);
      await service.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  });
  return baseUrl;
}

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: "Bearer publishing-secret", ...init?.headers },
  });
}
