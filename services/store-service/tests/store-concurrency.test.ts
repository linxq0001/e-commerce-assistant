import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import type { StoreAdapter, StorePlatformRuleSet } from "../src/store-browser.js";
import { createStoreService } from "../src/service.js";
import { StoreRequestError } from "../src/stores.js";

const resources: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("store service concurrency", () => {
  test("未授权的店铺读取 API 类目字段时不会启动浏览器", async () => {
    const { adapter, started } = controllableAdapter();
    const baseUrl = await startService(adapter);
    const { storeId } = await createStore(baseUrl, "GS10001");
    const response = await request(baseUrl, `/v1/stores/${storeId}/rules`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "4458", apiOnly: true }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "shein_openapi_authorization_required" });
    expect(started).toEqual([]);
  });

  test("serializes browser actions for one store", async () => {
    const { adapter, release, started } = controllableAdapter();
    const baseUrl = await startService(adapter);
    const { storeId } = await createStore(baseUrl, "GS10001");

    const first = request(baseUrl, `/v1/stores/${storeId}/rules`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "women-shoes" }),
    });
    await vi.waitFor(() => expect(started).toEqual(["GS10001"]));
    const second = request(baseUrl, `/v1/stores/${storeId}/category-catalog`, { method: "POST" });
    // 第一个动作还没结束，第二个动作不得开始。
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(started).toEqual(["GS10001"]);

    release();
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
    expect(started).toEqual(["GS10001", "GS10001"]);
  });

  test("runs two stores at the same time", async () => {
    const { adapter, release, started } = controllableAdapter();
    const baseUrl = await startService(adapter);
    const [first, second] = await Promise.all([
      createStore(baseUrl, "GS10001"),
      createStore(baseUrl, "GS10002"),
    ]);

    const inFlight = Promise.all([first, second].map(({ storeId }) =>
      request(baseUrl, `/v1/stores/${storeId}/rules`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ categoryId: "women-shoes" }),
      })));

    await vi.waitFor(() => expect(started.length).toBe(2));
    expect([...started].sort()).toEqual(["GS10001", "GS10002"]);
    release();
    expect((await inFlight).every((response) => response.status === 200)).toBe(true);
  });

  test("keeps one store's failure from cancelling another store's action", async () => {
    const { adapter } = controllableAdapter();
    adapter.readRules = vi.fn(async (input) => {
      if (input.platformStoreId === "GS10001") {
        throw new StoreRequestError("ziniao_cli_failed", "店铺一不可用", 409);
      }
      return rules();
    });
    const baseUrl = await startService(adapter);
    const [first, second] = await Promise.all([
      createStore(baseUrl, "GS10001"),
      createStore(baseUrl, "GS10002"),
    ]);

    const [failed, succeeded] = await Promise.all([
      request(baseUrl, `/v1/stores/${first.storeId}/rules`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ categoryId: "women-shoes" }),
      }),
      request(baseUrl, `/v1/stores/${second.storeId}/rules`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ categoryId: "women-shoes" }),
      }),
    ]);
    expect(failed.status).toBe(409);
    expect(await failed.json()).toMatchObject({ code: "ziniao_cli_failed" });
    expect(succeeded.status).toBe(200);
    expect(await succeeded.json()).toMatchObject({ parserVersion: "fixture-1" });
  });

  test("rejects a new browser action while the provider is switching", async () => {
    const { adapter, release } = controllableAdapter();
    const baseUrl = await startService(adapter);
    const { storeId } = await createStore(baseUrl, "GS10001");

    const running = request(baseUrl, `/v1/stores/${storeId}/rules`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "women-shoes" }),
    });
    await vi.waitFor(() => expect(adapter.readRules).toHaveBeenCalled());
    let switched = false;
    const switching = request(baseUrl, "/v1/browser-settings", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ activeProvider: "cloak" }),
    }).then((response) => { switched = true; return response; });

    let duringSwitch: Response | undefined;
    await vi.waitFor(async () => {
      duringSwitch = await request(baseUrl, `/v1/stores/${storeId}/category-catalog`, { method: "POST" });
      expect(duringSwitch.status).toBe(409);
    });
    expect(await duringSwitch!.json()).toMatchObject({ code: "browser_provider_busy" });
    expect(switched).toBe(false);

    release();
    await running;
    expect((await switching).status).toBe(200);
  });
});

function rules(): StorePlatformRuleSet {
  return {
    parserVersion: "fixture-1",
    categories: [{ id: "women-shoes", label: "女鞋" }],
    fields: [{ id: "material", required: true }],
  };
}

/** 第一个动作会一直挂起，直到测试显式放行，用来观察通道串行与 provider 屏障。 */
function controllableAdapter() {
  const started: string[] = [];
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  let first = true;
  const adapter: StoreAdapter = {
    connect: vi.fn(async () => "connected" as const),
    openPublishingPage: vi.fn(async () => ({ verified: true })),
    readRules: vi.fn(async (input) => {
      started.push(input.platformStoreId);
      if (first) { first = false; await hold; }
      return rules();
    }),
    readCategories: vi.fn(async (input) => {
      started.push(input.platformStoreId);
      return { parserVersion: "fixture-1", categories: [] };
    }),
  };
  return { adapter, started, release };
}

async function createStore(baseUrl: string, platformStoreId: string) {
  const response = await request(baseUrl, "/v1/stores", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": platformStoreId },
    body: JSON.stringify({ name: platformStoreId, platform: "shein-us-marketplace", platformStoreId }),
  });
  return await response.json() as { storeId: string };
}

async function startService(adapter: StoreAdapter): Promise<string> {
  const dataDir = await mkdtemp(join(tmpdir(), "store-concurrency-"));
  const service = await createStoreService({
    dataDir,
    token: "store-secret",
    adapters: { "shein-us-marketplace": adapter },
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
    headers: { authorization: "Bearer store-secret", ...init?.headers },
  });
}
