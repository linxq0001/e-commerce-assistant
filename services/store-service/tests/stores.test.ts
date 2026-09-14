import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import type { StoreAdapter } from "../src/store-browser.js";
import { createStoreService } from "../src/service.js";

const resources: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("store service", () => {
  test("owns two SHEIN stores and opens each with its own persistent profile", async () => {
    const adapter: StoreAdapter = {
      connect: vi.fn(async () => "connected" as const),
      openPublishingPage: vi.fn(async () => ({ verified: true })),
    };
    const baseUrl = await startService(adapter);
    const stores = await Promise.all(["GS10001", "GS10002"].map(async (platformStoreId) => {
      const response = await request(baseUrl, "/v1/stores", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": platformStoreId },
        body: JSON.stringify({ name: `女鞋-${platformStoreId}`, platform: "shein-us-marketplace", platformStoreId }),
      });
      expect(response.status).toBe(201);
      return await response.json() as { storeId: string };
    }));

    const connected = await Promise.all(stores.map(({ storeId }) =>
      request(baseUrl, `/v1/stores/${storeId}/connect`, { method: "POST" }),
    ));

    expect(connected.every((response) => response.status === 200)).toBe(true);
    expect(adapter.connect).toHaveBeenCalledWith(expect.objectContaining({
      storeId: stores[0]!.storeId,
      platformStoreId: "GS10001",
      profileDirectory: expect.stringContaining("/profiles/shein-us-marketplace-GS10001"),
    }));
    expect(adapter.connect).toHaveBeenCalledWith(expect.objectContaining({
      storeId: stores[1]!.storeId,
      platformStoreId: "GS10002",
      profileDirectory: expect.stringContaining("/profiles/shein-us-marketplace-GS10002"),
    }));
  });

  test("keeps CloakBrowser as the default and switches globally after every store is bound", async () => {
    const cloak = adapter();
    const ziniao = adapter({ externalStores: [
      { externalStoreId: "zn-1", name: "紫鸟女鞋一店" },
      { externalStoreId: "zn-2", name: "紫鸟女鞋二店" },
    ] });
    const baseUrl = await startService(cloak, ziniao);
    const stores = await Promise.all(([
      ["GS10001", "女鞋一店"],
      ["GS10002", "女鞋二店"],
    ] as const).map(async ([platformStoreId, name]) => {
      const response = await request(baseUrl, "/v1/stores", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": platformStoreId },
        body: JSON.stringify({ name, platform: "shein-us-marketplace", platformStoreId }),
      });
      return await response.json() as { storeId: string };
    }));

    expect(await (await request(baseUrl, "/v1/browser-settings")).json()).toMatchObject({
      activeProvider: "cloak",
      availableProviders: ["cloak", "ziniao"],
    });
    expect(await (await request(baseUrl, "/v1/browser-providers/ziniao/stores")).json()).toEqual({
      items: [
        { externalStoreId: "zn-1", name: "紫鸟女鞋一店" },
        { externalStoreId: "zn-2", name: "紫鸟女鞋二店" },
      ],
    });

    const premature = await request(baseUrl, "/v1/browser-settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ activeProvider: "ziniao" }),
    });
    expect(premature.status).toBe(409);
    expect(await premature.json()).toMatchObject({ code: "browser_binding_required" });

    for (let index = 0; index < stores.length; index += 1) {
      const response = await request(
        baseUrl,
        `/v1/stores/${stores[index]!.storeId}/browser-bindings/ziniao`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ externalStoreId: `zn-${index + 1}` }),
        },
      );
      expect(response.status).toBe(200);
    }
    const switched = await request(baseUrl, "/v1/browser-settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ activeProvider: "ziniao" }),
    });
    expect(await switched.json()).toMatchObject({ activeProvider: "ziniao" });

    await request(baseUrl, `/v1/stores/${stores[0]!.storeId}/connect`, { method: "POST" });
    expect(ziniao.connect).toHaveBeenCalledWith(expect.objectContaining({
      externalStoreId: "zn-1",
      externalStoreName: "紫鸟女鞋一店",
    }));
    expect(cloak.connect).not.toHaveBeenCalled();

    const listed = await request(baseUrl, "/v1/stores");
    expect(await listed.json()).toMatchObject({ items: [
      expect.objectContaining({ browserBindings: {
        ziniao: expect.objectContaining({ externalStoreId: "zn-2", externalStoreName: "紫鸟女鞋二店" }),
      } }),
      expect.objectContaining({ browserBindings: {
        ziniao: expect.objectContaining({ externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店" }),
      } }),
    ] });

    const switchedBack = await request(baseUrl, "/v1/browser-settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ activeProvider: "cloak" }),
    });
    expect(await switchedBack.json()).toMatchObject({ activeProvider: "cloak" });
    await request(baseUrl, `/v1/stores/${stores[0]!.storeId}/connect`, { method: "POST" });
    expect(cloak.connect).toHaveBeenCalledOnce();
    expect((await (await request(baseUrl, "/v1/stores")).json() as {
      items: Array<{ browserBindings: Record<string, unknown> }>;
    }).items.every((item) => Boolean(item.browserBindings.ziniao))).toBe(true);
  });

  test("does not allow one Ziniao store to be bound to two target stores", async () => {
    const baseUrl = await startService(adapter(), adapter({
      externalStores: [{ externalStoreId: "zn-1", name: "紫鸟女鞋店" }],
    }));
    const storeIds: string[] = [];
    for (const platformStoreId of ["GS10001", "GS10002"]) {
      const response = await request(baseUrl, "/v1/stores", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": platformStoreId },
        body: JSON.stringify({ name: platformStoreId, platform: "shein-us-marketplace", platformStoreId }),
      });
      storeIds.push((await response.json() as { storeId: string }).storeId);
    }
    expect((await request(baseUrl, `/v1/stores/${storeIds[0]}/browser-bindings/ziniao`, {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ externalStoreId: "zn-1" }),
    })).status).toBe(200);
    const duplicate = await request(baseUrl, `/v1/stores/${storeIds[1]}/browser-bindings/ziniao`, {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ externalStoreId: "zn-1" }),
    });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ code: "browser_store_already_bound" });
  });

  test("waits for an active browser action before changing provider settings", async () => {
    let release!: () => void;
    const active = new Promise<void>((resolve) => { release = resolve; });
    const cloak = adapter();
    cloak.connect = vi.fn(async () => { await active; return "connected" as const; });
    const baseUrl = await startService(cloak);
    const created = await request(baseUrl, "/v1/stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "wait-store" },
      body: JSON.stringify({ name: "女鞋店", platform: "shein-us-marketplace", platformStoreId: "GS10001" }),
    });
    const { storeId } = await created.json() as { storeId: string };
    const connecting = request(baseUrl, `/v1/stores/${storeId}/connect`, { method: "POST" });
    await vi.waitFor(() => expect(cloak.connect).toHaveBeenCalled());
    let switched = false;
    const switching = request(baseUrl, "/v1/browser-settings", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ activeProvider: "cloak" }),
    }).then((response) => { switched = true; return response; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(switched).toBe(false);
    release();
    await expect(switching).resolves.toMatchObject({ status: 200 });
    await connecting;
  });

  test("reports another store's session as an identity mismatch, not a login problem", async () => {
    const cloak = adapter();
    cloak.connect = vi.fn(async () => "store_mismatch" as const);
    const baseUrl = await startService(cloak);
    const created = await request(baseUrl, "/v1/stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "GS10999" },
      body: JSON.stringify({ name: "女鞋-999", platform: "shein-us-marketplace", platformStoreId: "GS10999" }),
    });
    const { storeId } = await created.json() as { storeId: string };

    const connected = await request(baseUrl, `/v1/stores/${storeId}/connect`, { method: "POST" });
    expect(connected.status).toBe(409);
    expect(await connected.json()).toMatchObject({ code: "store_identity_mismatch", retryable: false });
    expect((await (await request(baseUrl, "/v1/stores")).json() as {
      items: Array<{ storeId: string; connectionStatus: string }>;
    }).items.find((store) => store.storeId === storeId)?.connectionStatus).toBe("needs_login");
  });

  test("mirrors a connection result reported by the publishing service", async () => {
    const baseUrl = await startService(adapter());
    const created = await request(baseUrl, "/v1/stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "GS10005" },
      body: JSON.stringify({
        name: "女鞋-005",
        platform: "shein-us-marketplace",
        platformStoreId: "GS10005",
      }),
    });
    expect(created.status).toBe(201);
    const { storeId } = await created.json() as { storeId: string };

    const updated = await request(baseUrl, `/v1/stores/${storeId}/connection-status`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "connected" }),
    });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toEqual({ storeId, status: "connected" });

    const listed = await request(baseUrl, "/v1/stores");
    const { items } = await listed.json() as {
      items: Array<{ storeId: string; connectionStatus: string }>;
    };
    expect(items.find((store) => store.storeId === storeId)?.connectionStatus).toBe("connected");
  });

  test("rejects an unsupported connection status and an unknown store", async () => {
    const baseUrl = await startService(adapter());
    const created = await request(baseUrl, "/v1/stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "GS10006" },
      body: JSON.stringify({
        name: "女鞋-006",
        platform: "shein-us-marketplace",
        platformStoreId: "GS10006",
      }),
    });
    const { storeId } = await created.json() as { storeId: string };

    const unsupported = await request(baseUrl, `/v1/stores/${storeId}/connection-status`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "publishing" }),
    });
    expect(unsupported.status).toBe(422);

    const unknown = await request(baseUrl, "/v1/stores/missing-store/connection-status", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "connected" }),
    });
    expect(unknown.status).toBe(404);
  });
});

function adapter(options: { externalStores?: Array<{ externalStoreId: string; name: string }> } = {}): StoreAdapter {
  return {
    connect: vi.fn(async () => "connected" as const),
    openPublishingPage: vi.fn(async () => ({ verified: true })),
    ...(options.externalStores
      ? { listExternalStores: vi.fn(async () => options.externalStores!) }
      : {}),
  };
}

async function startService(adapter: StoreAdapter, ziniao?: StoreAdapter): Promise<string> {
  const dataDir = await mkdtemp(join(tmpdir(), "store-service-"));
  const service = createStoreService({
    dataDir,
    token: "store-secret",
    adapters: { "shein-us-marketplace": adapter },
    ...(ziniao ? { providerAdapters: {
      ziniao: { "shein-us-marketplace": ziniao },
    } } : {}),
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
    headers: { authorization: "Bearer store-secret", ...init?.headers },
  });
}
