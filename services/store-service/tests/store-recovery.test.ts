import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import type { StoreAdapter, StoreConnectionCheck } from "../src/store-browser.js";
import { createStoreService } from "../src/service.js";
import { StoreRequestError } from "../src/stores.js";
import { createZiniaoStoreAdapter } from "../src/ziniao-browser.js";

const resources: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("store connection recovery", () => {
  test("keeps checking after the request returns and connects without a second click", async () => {
    const adapter = checkingAdapter(["needs_login", "needs_login", "connected"]);
    const harness = await startRecoveryHarness(adapter);
    const storeId = await createStore(harness.baseUrl, "GS20001");

    const started = await request(harness.baseUrl, `/v1/stores/${storeId}/connection-recoveries`, {
      method: "POST",
    });
    expect(started.status).toBe(202);
    expect(await started.json()).toMatchObject({ storeId, status: "waiting_login", reused: false });

    expect(await harness.tick()).toBe(true);
    expect(await readRecovery(harness.baseUrl, storeId)).toMatchObject({
      status: "waiting_login",
      detailCode: "store_connection_needs_login",
      attempts: 1,
    });
    expect(await harness.tick()).toBe(true);
    expect(await readRecovery(harness.baseUrl, storeId)).toMatchObject({
      status: "waiting_login",
      attempts: 2,
    });
    expect(await harness.tick()).toBe(true);
    expect(await readRecovery(harness.baseUrl, storeId)).toMatchObject({
      status: "connected",
      endedAt: expect.any(String),
    });
    expect(adapter.checkConnection).toHaveBeenCalledTimes(3);
    expect(await managedStores(harness.baseUrl)).toMatchObject([
      { storeId, connectionStatus: "connected", connectionRecovery: null },
    ]);
  });

  test("reuses the same recovery when the operator clicks relogin again", async () => {
    const adapter = checkingAdapter(["needs_login", "needs_login", "connected"]);
    const harness = await startRecoveryHarness(adapter);
    const storeId = await createStore(harness.baseUrl, "GS20002");

    const first = await (await request(
      harness.baseUrl, `/v1/stores/${storeId}/connection-recoveries`, { method: "POST" },
    )).json() as { recoveryId: string };
    await harness.tick();
    const again = await (await request(
      harness.baseUrl, `/v1/stores/${storeId}/connection-recoveries`, { method: "POST" },
    )).json() as { recoveryId: string; reused: boolean };

    expect(again.reused).toBe(true);
    expect(again.recoveryId).toBe(first.recoveryId);
    expect(adapter.checkConnection).toHaveBeenCalledTimes(1);
  });

  test("backs off instead of busy-looping while the operator is still logging in", async () => {
    const adapter = checkingAdapter(["needs_login"]);
    const harness = await startRecoveryHarness(adapter, { baseBackoffMs: 60_000, maxBackoffMs: 60_000 });
    const storeId = await createStore(harness.baseUrl, "GS20003");
    await request(harness.baseUrl, `/v1/stores/${storeId}/connection-recoveries`, { method: "POST" });

    const checkedAt = harness.now().toISOString();
    expect(await harness.tick()).toBe(true);
    const recovery = await readRecovery(harness.baseUrl, storeId);
    expect(recovery).toMatchObject({ status: "waiting_login", lastCheckedAt: checkedAt });
    expect(recovery.nextCheckAt).toBe(new Date(harness.now().getTime() + 60_000).toISOString());

    expect(await harness.tick()).toBe(false);
    expect(adapter.checkConnection).toHaveBeenCalledTimes(1);
    harness.advance(60_000);
    expect(await harness.tick()).toBe(true);
    expect(adapter.checkConnection).toHaveBeenCalledTimes(2);
  });

  test("reports a hung check as needing attention instead of blocking the lane", async () => {
    const adapter = checkingAdapter(["pending", "connected"]);
    const harness = await startRecoveryHarness(adapter, { checkTimeoutMs: 50 });
    const storeId = await createStore(harness.baseUrl, "GS20004");
    await request(harness.baseUrl, `/v1/stores/${storeId}/connection-recoveries`, { method: "POST" });

    const tick = harness.tick();
    await vi.waitFor(() => expect(adapter.checkConnection).toHaveBeenCalledTimes(1));
    // 底层检查最终结束时店铺通道才能释放；这里用同一个信号驱动它。
    adapter.releasePending();
    expect(await tick).toBe(true);
    expect(await readRecovery(harness.baseUrl, storeId)).toMatchObject({
      status: "needs_attention",
      detailCode: "connection_check_timeout",
    });

    expect(await harness.tick()).toBe(true);
    expect(await readRecovery(harness.baseUrl, storeId)).toMatchObject({ status: "connected" });
  }, 10_000);

  test("separates proxy failures and identity mismatches from a login failure", async () => {
    const proxy = checkingAdapter([new StoreRequestError("store_proxy_unavailable", "Proxy down.", 409)]);
    const proxyHarness = await startRecoveryHarness(proxy);
    const proxyStoreId = await createStore(proxyHarness.baseUrl, "GS20005");
    await request(
      proxyHarness.baseUrl, `/v1/stores/${proxyStoreId}/connection-recoveries`, { method: "POST" },
    );
    await proxyHarness.tick();
    expect(await readRecovery(proxyHarness.baseUrl, proxyStoreId)).toMatchObject({
      status: "proxy_unavailable",
      detailCode: "store_proxy_unavailable",
    });

    const mismatched = checkingAdapter(["store_mismatch"]);
    const mismatchHarness = await startRecoveryHarness(mismatched);
    const mismatchStoreId = await createStore(mismatchHarness.baseUrl, "GS20006");
    await request(
      mismatchHarness.baseUrl, `/v1/stores/${mismatchStoreId}/connection-recoveries`, { method: "POST" },
    );
    await mismatchHarness.tick();
    expect(await readRecovery(mismatchHarness.baseUrl, mismatchStoreId)).toMatchObject({
      status: "identity_mismatch",
      detailCode: "store_identity_mismatch",
    });
    expect(await managedStores(mismatchHarness.baseUrl)).toMatchObject([
      { connectionStatus: "needs_login" },
    ]);
    expect(await managedStores(proxyHarness.baseUrl)).toMatchObject([
      { connectionStatus: "not_connected" },
    ]);
  });

  test("an unexpected adapter failure stays queryable instead of losing the recovery", async () => {
    const adapter = checkingAdapter([new Error("boom")]);
    const harness = await startRecoveryHarness(adapter);
    const storeId = await createStore(harness.baseUrl, "GS20007");
    await request(harness.baseUrl, `/v1/stores/${storeId}/connection-recoveries`, { method: "POST" });
    await harness.tick();
    expect(await readRecovery(harness.baseUrl, storeId)).toMatchObject({
      status: "needs_attention",
      detailCode: "connection_check_failed",
    });
  });

  test("an explicit cancel ends recovery and a late check result cannot revive it", async () => {
    const adapter = checkingAdapter(["needs_login", "connected"]);
    const harness = await startRecoveryHarness(adapter);
    const storeId = await createStore(harness.baseUrl, "GS20008");
    await request(harness.baseUrl, `/v1/stores/${storeId}/connection-recoveries`, { method: "POST" });
    await harness.tick();

    const cancelled = await request(
      harness.baseUrl, `/v1/stores/${storeId}/connection-recovery`, { method: "DELETE" },
    );
    expect(await cancelled.json()).toMatchObject({ cancelled: true, recovery: { status: "cancelled" } });

    expect(await harness.tick()).toBe(false);
    expect(adapter.checkConnection).toHaveBeenCalledTimes(1);
    expect(await readRecovery(harness.baseUrl, storeId)).toMatchObject({ status: "cancelled" });
  });

  test("replacing the Ziniao binding stops the old recovery", async () => {
    const cloak = checkingAdapter(["needs_login"]);
    const ziniao = checkingAdapter(["connected"]);
    Object.assign(ziniao, {
      listExternalStores: vi.fn(async () => [{ externalStoreId: "zn-1", name: "紫鸟一店" }]),
    });
    const harness = await startRecoveryHarness(cloak, { ziniao: ziniao as StoreAdapter });
    const storeId = await createStore(harness.baseUrl, "GS20009");
    await request(harness.baseUrl, `/v1/stores/${storeId}/connection-recoveries`, { method: "POST" });

    const bound = await request(harness.baseUrl, `/v1/stores/${storeId}/browser-bindings/ziniao`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ externalStoreId: "zn-1" }),
    });
    expect(bound.status).toBe(200);
    expect(await readRecovery(harness.baseUrl, storeId)).toMatchObject({
      status: "needs_attention",
      detailCode: "browser_binding_replaced",
    });
    expect(await harness.tick()).toBe(false);
  });

  test("deleting the store removes its recovery", async () => {
    const harness = await startRecoveryHarness(checkingAdapter(["needs_login"]));
    const storeId = await createStore(harness.baseUrl, "GS20010");
    await request(harness.baseUrl, `/v1/stores/${storeId}/connection-recoveries`, { method: "POST" });
    const deleted = await request(harness.baseUrl, `/v1/stores/${storeId}`, { method: "DELETE" });
    expect(deleted.status).toBe(200);
    expect((await request(harness.baseUrl, `/v1/stores/${storeId}/connection-recovery`)).status).toBe(404);
    expect(await harness.tick()).toBe(false);
  });

  test("unknown stores are rejected instead of receiving a permanent recovery", async () => {
    const harness = await startRecoveryHarness(checkingAdapter(["needs_login"]));
    const started = await request(harness.baseUrl, "/v1/stores/does-not-exist/connection-recoveries", {
      method: "POST",
    });
    expect(started.status).toBe(404);
    expect(await started.json()).toMatchObject({ code: "not_found" });
  });

  test("keeps checking an already-open Ziniao window and connects without re-navigating", async () => {
    const loginPage = ziniaoPage({
      url: "https://sso.geiwohuo.com/#/login",
      bodyText: "请登录 账号登录 忘记密码",
    });
    const sellerPage = ziniaoPage({
      url: "https://www.geiwohuo.com/#/oversea-home",
      bodyText: "卖家中心 GS10001",
    });
    const run = vi.fn()
      // 第一次读不到任何浏览器目标：说明店铺窗口还没打开。
      .mockResolvedValueOnce({ ok: true, data: { result: JSON.stringify({ url: "about:blank" }) } })
      .mockResolvedValueOnce({ ok: true, data: { reused: false } })
      .mockResolvedValueOnce(loginPage)
      .mockResolvedValueOnce(loginPage)
      // 运营人员完成登录后，同一个窗口自己跳到了卖家中心。
      .mockResolvedValueOnce(sellerPage);
    const adapter = createZiniaoStoreAdapter({ run }, { identityWaitMs: 0 });
    const input = ziniaoInput();

    expect(await adapter.checkConnection!(input)).toBe("needs_login");
    expect(await adapter.checkConnection!(input)).toBe("needs_login");
    expect(await adapter.checkConnection!(input)).toBe("connected");

    const openCalls = run.mock.calls.filter(([args]) => args[0] === "store" && args[1] === "open");
    expect(openCalls).toHaveLength(1);
    expect(openCalls[0]?.[0]).toEqual([
      "store", "open", "--id", "zn-1", "--expected-name", "紫鸟女鞋一店",
      "--url", "https://sso.geiwohuo.com/#/login",
    ]);
    // 后续检查只读当前页面，不会把运营人员正在填写的登录页导航走。
    expect(run.mock.calls.some(([args]) => args[1] === "visit")).toBe(false);
  });

  test("maps captcha, still-loading, other-store and unreachable pages to stable check results", async () => {
    const cases: Array<[string, { url: string; bodyText?: string }, StoreConnectionCheck]> = [
      ["验证码或风控页", { url: "https://www.geiwohuo.com/#/oversea-home", bodyText: "安全验证 请完成验证码" }, "needs_login"],
      ["卖家域还没渲染出店铺号", { url: "https://www.geiwohuo.com/#/oversea-home", bodyText: "卖家中心 商品管理" }, "needs_login"],
      ["读到另一家店铺", { url: "https://www.geiwohuo.com/#/oversea-home", bodyText: "卖家中心 GA12345" }, "store_mismatch"],
      [
        "代理不可用",
        { url: "chrome-error://chromewebdata/", bodyText: "This site can’t be reached ERR_SOCKS_CONNECTION_FAILED" },
        "unavailable",
      ],
    ];
    for (const [label, page, expected] of cases) {
      const run = vi.fn().mockResolvedValueOnce(ziniaoPage(page));
      const adapter = createZiniaoStoreAdapter({ run }, { identityWaitMs: 0 });
      expect(await adapter.checkConnection!(ziniaoInput()), label).toBe(expected);
    }
  });

  test("opens the bound store window right after the recovery is started", async () => {
    const adapter = checkingAdapter(["needs_login"]);
    const harness = await startRecoveryHarness(adapter, { kickRecoveryOnStart: true });
    const storeId = await createStore(harness.baseUrl, "GS20011");
    const started = await request(harness.baseUrl, `/v1/stores/${storeId}/connection-recoveries`, {
      method: "POST",
    });
    // 响应本身不等人工登录，但后台检查立刻开始，可见窗口不需要等下一个调度周期。
    expect(started.status).toBe(202);
    await vi.waitFor(() => expect(adapter.checkConnection).toHaveBeenCalledTimes(1));
    expect(await readRecovery(harness.baseUrl, storeId)).toMatchObject({ attempts: 1 });
  });

  test("keeps the authoritative status and the recovery when a step reports a lost login", async () => {
    for (const path of ["returned", "thrown"] as const) {
      const adapter = stepAdapter(path);
      const harness = await startRecoveryHarness(adapter);
      const storeId = await createStore(harness.baseUrl, `GS2100${path === "returned" ? "1" : "2"}`);
      await request(harness.baseUrl, `/v1/stores/${storeId}/connection-recoveries`, { method: "POST" });

      const step = await request(
        harness.baseUrl, `/v1/stores/${storeId}/publication-steps/editor_binding`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            attemptId: "attempt-1", categoryId: "women-shoes", content: {},
            submissionMode: "manual", revisionId: "revision-1", productCode: "PRODUCT-1",
          }),
        },
      );
      if (path === "returned") {
        expect(await step.json()).toMatchObject({ state: "connection_required" });
      } else {
        expect(step.status).toBe(409);
        expect(await step.json()).toMatchObject({ code: "store_connection_required" });
      }
      // 两条路径都要更新权威连接状态，并且恢复记录仍然可查询。
      expect(await managedStores(harness.baseUrl)).toMatchObject([
        { storeId, connectionStatus: "needs_login", connectionRecovery: { status: "waiting_login" } },
      ]);
      expect(await readRecovery(harness.baseUrl, storeId)).toMatchObject({ status: "waiting_login" });
    }
  });
});

/** 适配器用返回或抛错两种方式表达登录失效，店铺服务必须给出同样的权威结果。 */
function stepAdapter(path: "returned" | "thrown"): StoreAdapter {
  return {
    checkConnection: vi.fn(async () => "needs_login" as const),
    connect: vi.fn(async () => "needs_login" as const),
    openPublishingPage: vi.fn(async () => ({ verified: true })),
    runPublicationStep: vi.fn(async () => {
      if (path === "thrown") {
        throw new StoreRequestError("store_connection_required", "The store needs login.", 409);
      }
      return {
        state: "connection_required" as const,
        verified: false as const,
        reason: "The SHEIN store session needs login.",
      };
    }),
  };
}

function ziniaoPage(value: { url: string; bodyText?: string }): unknown {
  return {
    ok: true,
    data: {
      result: JSON.stringify({ revisionId: "", productCode: "", ...value }),
      targetId: "target-1",
    },
  };
}

function checkingAdapter(
  results: Array<StoreConnectionCheck | Error | "pending">,
): StoreAdapter & { checkConnection: ReturnType<typeof vi.fn>; releasePending: () => void } {
  let index = 0;
  let release: (() => void) | undefined;
  const checkConnection = vi.fn(async (): Promise<StoreConnectionCheck> => {
    const next = results[Math.min(index, results.length - 1)];
    index += 1;
    if (next instanceof Error) throw next;
    if (next === "pending") {
      await new Promise<void>((resolve) => { release = resolve; });
      // 真实实现里挂起的命令最终会超时并释放店铺通道，替身也照这个语义收尾。
      throw new StoreRequestError("connection_check_timeout", "The check timed out.", 409);
    }
    return next ?? "needs_login";
  });
  return Object.assign({
    checkConnection,
    connect: vi.fn(async () => "needs_login" as const),
    openPublishingPage: vi.fn(async () => ({ verified: true })),
  }, { releasePending: () => release?.() });
}

async function startRecoveryHarness(
  adapter: StoreAdapter,
  overrides: {
    baseBackoffMs?: number;
    maxBackoffMs?: number;
    checkTimeoutMs?: number;
    ziniao?: StoreAdapter;
    kickRecoveryOnStart?: boolean;
  } = {},
) {
  const dataDir = await mkdtemp(join(tmpdir(), "store-recovery-"));
  let current = new Date("2026-09-17T00:00:00.000Z");
  const recoveryIntervalMs = 0;
  const service = createStoreService({
    dataDir,
    token: "store-secret",
    adapters: { "shein-us-marketplace": adapter },
    now: () => current,
    recoveryIntervalMs,
    // 测试自己驱动调度：发起恢复后不自动跑检查。
    kickRecoveryOnStart: overrides.kickRecoveryOnStart ?? false,
    ...(overrides.ziniao
      ? { providerAdapters: { ziniao: { "shein-us-marketplace": overrides.ziniao } } }
      : {}),
    recovery: {
      baseBackoffMs: overrides.baseBackoffMs ?? 0,
      maxBackoffMs: overrides.maxBackoffMs ?? 0,
      checkTimeoutMs: overrides.checkTimeoutMs ?? 5_000,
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
  return {
    baseUrl,
    now: () => current,
    advance: (ms: number) => {
      current = new Date(current.getTime() + ms);
    },
    tick: () => service.tickRecoveries(),
  };
}

async function createStore(baseUrl: string, platformStoreId: string): Promise<string> {
  const response = await request(baseUrl, "/v1/stores", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": platformStoreId },
    body: JSON.stringify({
      name: `女鞋-${platformStoreId}`,
      platform: "shein-us-marketplace",
      platformStoreId,
    }),
  });
  expect(response.status).toBe(201);
  return (await response.json() as { storeId: string }).storeId;
}

async function readRecovery(baseUrl: string, storeId: string): Promise<Record<string, unknown>> {
  const response = await request(baseUrl, `/v1/stores/${storeId}/connection-recovery`);
  expect(response.status).toBe(200);
  const body = await response.json() as { recovery: Record<string, unknown> | null };
  return body.recovery ?? {};
}

async function managedStores(baseUrl: string): Promise<Array<Record<string, unknown>>> {
  const response = await request(baseUrl, "/v1/stores");
  return (await response.json() as { items: Array<Record<string, unknown>> }).items;
}

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: "Bearer store-secret", ...init?.headers },
  });
}

function ziniaoInput() {
  return {
    storeId: "store-1",
    platformStoreId: "GS10001",
    profileDirectory: "/unused",
    visible: true,
    externalStoreId: "zn-1",
    externalStoreName: "紫鸟女鞋一店",
  };
}
