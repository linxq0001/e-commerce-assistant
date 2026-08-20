import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import type { PublishingPlatformAdapter } from "../src/publishing-browser.js";
import { createPublishingService } from "../src/service.js";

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
          { id: "brand", required: true, options: ["no-brand"] },
          { id: "material", required: true, conditions: [] },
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
    expect(await rules.json()).toMatchObject({
      storeId,
      categoryId: "200000109",
      parserVersion: "aliexpress-fixture-1",
      contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      fields: [
        expect.objectContaining({ id: "brand", required: true }),
        expect.objectContaining({ id: "material", required: true }),
      ],
    });
    expect(adapter.connect).toHaveBeenCalledWith(expect.objectContaining({
      storeId,
      visible: true,
      profileDirectory: expect.stringContaining(`/profiles/${storeId}`),
    }));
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
});

async function startService(adapter: PublishingPlatformAdapter): Promise<string> {
  const dataDir = await mkdtemp(join(tmpdir(), "publishing-store-rules-"));
  const service = createPublishingService({
    dataDir,
    token: "publishing-secret",
    adapters: {
      "aliexpress-global": adapter,
      "shein-us-marketplace": { ...adapter, platform: "shein-us-marketplace" },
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

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: "Bearer publishing-secret", ...init?.headers },
  });
}
