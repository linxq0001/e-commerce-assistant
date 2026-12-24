import type { BrowserContext, Locator, Page } from "playwright-core";
import { describe, expect, test, vi } from "vitest";
import {
  createSheinPublishingAdapter,
  createStoreServicePublishingAdapter,
  fingerprintSeed,
  sheinSellerLoginUrl,
  type PublishingBrowserSessionBoundary,
} from "../src/shein-publishing-adapter.js";

describe("SHEIN publishing browser adapter", () => {
  test("keeps reporting a login requirement when the browser login did not finish", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(problemResponse(
      "store_connection_needs_login",
      "Complete login in the visible browser.",
    ));
    try {
      const adapter = createStoreServicePublishingAdapter({
        baseUrl: "http://127.0.0.1:4104",
        token: "store-secret",
      });
      await expect(adapter.connect({
        storeId: "store-a",
        platformStoreId: "GS10001",
        profileDirectory: "/profiles/store-a",
        visible: true,
        maxPages: 2,
      })).resolves.toBe("needs_login");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("surfaces the store service failure reason instead of blaming the login", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(problemResponse(
      "ziniao_cli_failed",
      "紫鸟 CLI 调用失败（type=auth，退出码=3）：API Key 绑定确认失败：绑定后未获取到服务端 Key。建议：运行 ziniao-cli zclaw login 重新登录本地 ZClaw。",
    ));
    try {
      const adapter = createStoreServicePublishingAdapter({
        baseUrl: "http://127.0.0.1:4104",
        token: "store-secret",
      });
      await expect(adapter.connect({
        storeId: "store-a",
        platformStoreId: "GS10001",
        profileDirectory: "/profiles/store-a",
        visible: true,
        maxPages: 2,
      })).rejects.toThrow(/API Key 绑定确认失败[\s\S]*zclaw login/);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("surfaces the store service rule-reading failure to the draft page", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(problemResponse(
      "store_connection_required",
      "请在紫鸟中打开对应店铺的 SHEIN 商品发布页后重试。",
    ));
    try {
      const adapter = createStoreServicePublishingAdapter({
        baseUrl: "http://127.0.0.1:4104",
        token: "store-secret",
      });
      await expect(adapter.readRules!({
        storeId: "store-a",
        platformStoreId: "GS10001",
        profileDirectory: "/profiles/store-a",
        categoryId: "12695",
        maxPages: 2,
      })).rejects.toMatchObject({
        code: "store_connection_required",
        message: "请在紫鸟中打开对应店铺的 SHEIN 商品发布页后重试。",
        status: 409,
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("preserves a non-busy publication-step 409 after checking provider state", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(problemResponse(
      "ziniao_cli_failed",
      "紫鸟页面命令暂时失败，请重试当前发布步骤。",
    ));
    try {
      const adapter = createStoreServicePublishingAdapter({
        baseUrl: "http://127.0.0.1:4104",
        token: "store-secret",
      });
      await expect(adapter.runPublicationStep!({
        attemptId: "attempt-a",
        step: "editor_binding",
        storeId: "store-a",
        platformStoreId: "GS10001",
        profileDirectory: "/profiles/store-a",
        categoryId: "2859",
        content: {},
        maxPages: 2,
        submissionMode: "manual",
        revisionId: "revision-a",
        productCode: "PRODUCT-A",
      })).resolves.toMatchObject({
        state: "mismatch",
        verified: false,
        mismatches: ["紫鸟页面命令暂时失败，请重试当前发布步骤。"],
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("maps transient shein_openapi_network_error on retryable steps to resource_timeout and submission rejections to submission_rejected", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(problemResponse("shein_openapi_network_error", "fetch failed"))
      .mockResolvedValueOnce(problemResponse(
        "shein_openapi_rejected",
        "SHEIN publishOrEdit response is missing spu_name. (供应信息: 卖家SKU重复)",
      ));
    try {
      const adapter = createStoreServicePublishingAdapter({
        baseUrl: "http://127.0.0.1:4104",
        token: "store-secret",
      });
      const stepBase = {
        attemptId: "attempt-openapi",
        storeId: "store-a",
        platformStoreId: "GS10001",
        profileDirectory: "/profiles/store-a",
        categoryId: "2859",
        content: {},
        maxPages: 2 as const,
        submissionMode: "automatic" as const,
        revisionId: "revision-a",
        productCode: "PRODUCT-A",
      };
      await expect(adapter.runPublicationStep!({
        ...stepBase,
        step: "sku_verification",
      })).resolves.toMatchObject({
        state: "resource_timeout",
        verified: false,
        reason: "fetch failed",
      });

      await expect(adapter.runPublicationStep!({
        ...stepBase,
        step: "automatic_submission",
      })).resolves.toMatchObject({
        state: "submission_rejected",
        verified: false,
        reason: "SHEIN publishOrEdit response is missing spu_name. (供应信息: 卖家SKU重复)",
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("maps shein_openapi_rejected from submit() to rejected and other failures to result_unknown", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(problemResponse(
        "shein_openapi_rejected",
        "剩余发品额度不足！本次新增【3】个SKC，剩余可发【1】个SKC。可先保存草稿，有额度后再发布。",
      ))
      .mockResolvedValueOnce(problemResponse(
        "shein_openapi_network_error",
        "fetch failed",
      ));
    try {
      const adapter = createStoreServicePublishingAdapter({
        baseUrl: "http://127.0.0.1:4104",
        token: "store-secret",
      });
      await expect(adapter.submit({
        attemptId: "attempt-quota",
        storeId: "store-a",
        platformStoreId: "GS10001",
        profileDirectory: "/profiles/store-a",
        revisionId: "revision-a",
        productCode: "PRODUCT-A",
        maxPages: 2,
      })).resolves.toEqual({
        state: "rejected",
        reason: "剩余发品额度不足！本次新增【3】个SKC，剩余可发【1】个SKC。可先保存草稿，有额度后再发布。",
      });

      await expect(adapter.submit({
        attemptId: "attempt-net",
        storeId: "store-a",
        platformStoreId: "GS10001",
        profileDirectory: "/profiles/store-a",
        revisionId: "revision-a",
        productCode: "PRODUCT-A",
        maxPages: 2,
      })).resolves.toEqual({
        state: "result_unknown",
        reason: "fetch failed",
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("keeps the requested store profile open at the login URL after verifying the store ID", async () => {
    const page = fakePage("https://www.geiwohuo.com/#/oversea-home", "卖家中心 GS10001");
    const context = fakeContext(page);
    const sessions: PublishingBrowserSessionBoundary = {
      openPersistentContext: vi.fn(async () => context),
    };
    const adapter = createSheinPublishingAdapter(sessions, { loginWaitMs: 0 });

    await expect(adapter.connect({
      storeId: "store-a",
      platformStoreId: "GS10001",
      profileDirectory: "/profiles/store-a",
      visible: true,
      maxPages: 2,
    })).resolves.toBe("connected");

    expect(sessions.openPersistentContext).toHaveBeenCalledWith({
      profileDirectory: "/profiles/store-a",
      fingerprintSeed: fingerprintSeed("GS10001"),
      visible: true,
    });
    expect(page.goto).toHaveBeenCalledWith(sheinSellerLoginUrl, { waitUntil: "domcontentloaded" });
    expect(context.close).not.toHaveBeenCalled();
  });

  test("waits for the seller center to render the expected store ID", async () => {
    const page = fakePage(
      "https://www.geiwohuo.com/#/oversea-home",
      ["卖家中心", "卖家中心 GS10001"],
    );
    const context = fakeContext(page);
    const adapter = createSheinPublishingAdapter({
      openPersistentContext: vi.fn(async () => context),
    }, { loginWaitMs: 100, pollIntervalMs: 0 });

    await expect(adapter.connect({
      storeId: "store-a",
      platformStoreId: "GS10001",
      profileDirectory: "/profiles/store-a",
      visible: true,
      maxPages: 2,
    })).resolves.toBe("connected");
  });

  test("keeps two stores in separate visible contexts and opens both product publishing pages", async () => {
    const pages = [
      fakePage("https://www.geiwohuo.com/#/oversea-home", "卖家中心 GS10001"),
      fakePage("https://www.geiwohuo.com/#/oversea-home", "卖家中心 GS10002"),
    ];
    let nextPage = 0;
    const contexts = pages.map(fakeContext);
    const sessions: PublishingBrowserSessionBoundary = {
      openPersistentContext: vi.fn(async () => contexts[nextPage++]!),
    };
    const adapter = createSheinPublishingAdapter(sessions, { loginWaitMs: 0 });

    const results = await Promise.all([
      adapter.fillAndVerify({
        storeId: "store-a", platformStoreId: "GS10001", profileDirectory: "/profiles/store-a",
        categoryId: "women-shoes", content: { title: { value: "Product A" } }, maxPages: 2,
      }),
      adapter.fillAndVerify({
        storeId: "store-b", platformStoreId: "GS10002", profileDirectory: "/profiles/store-b",
        categoryId: "women-shoes", content: { title: { value: "Product B" } }, maxPages: 2,
      }),
    ]);

    expect(results).toEqual([{ verified: true }, { verified: true }]);
    expect(sessions.openPersistentContext).toHaveBeenCalledTimes(2);
    expect(sessions.openPersistentContext).toHaveBeenCalledWith({
      profileDirectory: "/profiles/store-a",
      fingerprintSeed: fingerprintSeed("GS10001"),
      visible: true,
    });
    expect(sessions.openPersistentContext).toHaveBeenCalledWith({
      profileDirectory: "/profiles/store-b",
      fingerprintSeed: fingerprintSeed("GS10002"),
      visible: true,
    });
    expect(fingerprintSeed("GS10001")).not.toBe(fingerprintSeed("GS10002"));
    for (const [index, page] of pages.entries()) {
      expect(page.getByText).toHaveBeenCalledWith("商品", { exact: true });
      expect(page.getByText).toHaveBeenCalledWith("商品发布", { exact: true });
      expect(page.evaluate).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({
        platformStoreId: `GS1000${index + 1}`,
        title: `Product ${index ? "B" : "A"}`,
      }));
      expect(contexts[index]!.close).not.toHaveBeenCalled();
    }
  });
});

function fakePage(url: string, bodyText: string | string[]): Page {
  const bodyTexts = Array.isArray(bodyText) ? bodyText : [bodyText];
  let bodyTextIndex = 0;
  const clickable = { first: () => clickable, click: vi.fn(async () => undefined) } as unknown as Locator;
  return {
    goto: vi.fn(async () => null),
    url: vi.fn(() => url),
    locator: vi.fn(() => ({
      innerText: vi.fn(async () => bodyTexts[Math.min(bodyTextIndex++, bodyTexts.length - 1)]!),
    })),
    getByText: vi.fn(() => clickable),
    bringToFront: vi.fn(async () => undefined),
    evaluate: vi.fn(async () => undefined),
  } as unknown as Page;
}

function fakeContext(page: Page): BrowserContext {
  return {
    pages: vi.fn(() => [page]),
    newPage: vi.fn(async () => page),
    close: vi.fn(async () => undefined),
  } as unknown as BrowserContext;
}

function problemResponse(code: string, detail: string): Response {
  return new Response(JSON.stringify({
    type: `urn:commerce-assistant:problem:${code}`,
    title: "Store request failed",
    status: 409,
    code,
    detail,
    retryable: true,
  }), { status: 409, headers: { "content-type": "application/problem+json" } });
}
