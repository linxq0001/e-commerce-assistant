import { afterEach, describe, expect, test, vi } from "vitest";
import type { StoreServiceClient } from "../src/store-service-client.js";
import {
  addPlatformStore,
  closePublicationFixtures,
  readyPlatformDrafts,
  recordingAdapter,
  request,
  startHarness,
} from "./support/publication-fixture.js";

afterEach(closePublicationFixtures);

describe("platform draft quota validation and concurrent multi-store publish", () => {
  test("blocks stores whose cached publish quota is exhausted and publishes eligible stores concurrently", async () => {
    const adapter = recordingAdapter();
    adapter.readRules = async () => ({
      parserVersion: "shein-openapi-rules-1",
      categories: [{ id: "necklaces", label: "Necklaces" }],
      fields: [],
    });

    const readPublishQuotas = vi.fn(async (ids: string[]) => ids.map((storeId, index) => ({
      storeId,
      status: "ok" as const,
      isControlled: true,
      totalQuota: 50,
      availableQuota: index === 0 ? 0 : 12,
      usedCount: index === 0 ? 50 : 38,
    })));
    const storeService: Pick<
      StoreServiceClient,
      "readPublishQuotas" | "readPublishQuota" | "readConnectionRecovery" | "startConnectionRecovery" | "createStore" | "deleteStore" | "setConnectionStatus"
    > = {
      createStore: async (_body, _key, storeId) => ({ storeId, idempotent: false }),
      deleteStore: async () => undefined,
      setConnectionStatus: async () => undefined,
      startConnectionRecovery: async (storeId) => ({
        recoveryId: `rec-${storeId}`,
        storeId,
        status: "connected",
        detailCode: null,
        attempts: 1,
        lastCheckedAt: null,
        nextCheckAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
      }),
      readConnectionRecovery: async () => ({ connectionStatus: "connected", openApiReady: true, recovery: null }),
      readPublishQuotas,
      readPublishQuota: vi.fn(async (storeId) => ({
        storeId,
        status: "ok" as const,
        isControlled: true,
        totalQuota: 50,
        availableQuota: storeId === storeIds[0] ? 0 : 12,
        usedCount: storeId === storeIds[0] ? 50 : 38,
      })),
    };

    const harness = await startHarness(adapter, { httpStoreService: storeService as unknown as StoreServiceClient });
    const storeIds = await Promise.all(["s1", "s2", "s3", "s4", "s5"].map((name) =>
      addPlatformStore(harness.baseUrl, name, "shein-us-marketplace"),
    ));
    const [draft] = await readyPlatformDrafts(harness.baseUrl, "shein-us-marketplace", ["multi-store-p1"], "multi");

    const preflightRes = await request(harness.baseUrl, `/v1/platform-drafts/${draft!.platformProductId}/preflight`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeIds }),
    });
    expect(preflightRes.status).toBe(200);
    const preflight = await preflightRes.json() as { items: Array<{ storeId: string; ok: boolean; code?: string }> };

    // 批量预检优先走一次批量缓存额度查询
    expect(readPublishQuotas).toHaveBeenCalledTimes(1);
    expect(preflight.items[0]).toMatchObject({
      storeId: storeIds[0],
      ok: false,
      code: "publish_quota_exceeded",
    });
    expect(preflight.items.slice(1).every((item) => item.ok)).toBe(true);

    const publishRes = await request(harness.baseUrl, `/v1/platform-drafts/${draft!.platformProductId}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "multi-store-publish-key" },
      body: JSON.stringify({ storeIds, confirmed: true, revisionId: draft!.revisionId }),
    });
    expect(publishRes.status).toBe(202);
    const published = await publishRes.json() as { items: Array<{ storeId: string; ok: boolean; code?: string; attemptId?: string }> };

    expect(published.items[0]).toMatchObject({
      storeId: storeIds[0],
      ok: false,
      code: "publish_quota_exceeded",
    });
    expect(published.items.slice(1).every((item) => item.ok && Boolean(item.attemptId))).toBe(true);
  });
});
