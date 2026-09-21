import { describe, expect, test, vi } from "vitest";
import type { BrowserContext, Page } from "playwright-core";
import { launchPersistentContext } from "cloakbrowser";
import {
  createCloakStoreBrowserSessions,
  createSheinStoreAdapter,
  type StoreBrowserInput,
  type StoreBrowserSessions,
} from "../src/store-browser.js";

vi.mock("cloakbrowser", () => ({ launchPersistentContext: vi.fn() }));

describe("CloakBrowser SHEIN adapter", () => {
  test("refuses to open a store without a fixed proxy", async () => {
    const { browserSessions } = browserFixture();
    const adapter = createSheinStoreAdapter(browserSessions);

    await expect(adapter.checkConnection!({
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/profiles/GS10001",
      visible: false,
    })).rejects.toMatchObject({ code: "store_proxy_required", status: 409 });
    expect(browserSessions.openPersistentContext).not.toHaveBeenCalled();
  });

  test("launches the store profile through its proxy with GeoIP fingerprint alignment", async () => {
    await createCloakStoreBrowserSessions().openPersistentContext({
      profileDirectory: "/profiles/GS10001",
      fingerprintSeed: 98196,
      visible: true,
      proxyUrl: "http://127.0.0.1:7903",
    });

    expect(launchPersistentContext).toHaveBeenCalledWith(expect.objectContaining({
      userDataDir: "/profiles/GS10001",
      args: ["--fingerprint=98196"],
      proxy: "http://127.0.0.1:7903",
      geoip: true,
    }));
  });

  test("reopens only the store session when its proxy changes", async () => {
    const { context, browserSessions } = browserFixture();
    const replacement = { ...context, close: vi.fn(async () => undefined) } as unknown as BrowserContext;
    vi.mocked(browserSessions.openPersistentContext)
      .mockResolvedValueOnce(context)
      .mockResolvedValueOnce(replacement);
    const adapter = createSheinStoreAdapter(browserSessions);

    await adapter.checkConnection!({ ...input(), proxyUrl: "http://127.0.0.1:7901" });
    await adapter.checkConnection!({ ...input(), proxyUrl: "http://127.0.0.1:7902" });

    expect(context.close).toHaveBeenCalledOnce();
    expect(browserSessions.openPersistentContext).toHaveBeenNthCalledWith(2, expect.objectContaining({
      proxyUrl: "http://127.0.0.1:7902",
    }));
  });

  test("normalizes the same women-shoes rule contract used by the publishing service", async () => {
    const { page, browserSessions } = browserFixture();
    vi.mocked(page.evaluate).mockResolvedValueOnce({
      categories: [{ id: "women-shoes", label: "女鞋 / Women Shoes" }],
      fields: [{
        id: "material", label: "鞋面材质", control: "select", required: true,
        options: ["pu", "leather"], optionLabels: { pu: "PU", leather: "真皮" },
        constraints: { maxLength: 40 },
      }],
      variantAxes: [{ id: "color", label: "Color", options: [{ id: "black", label: "黑色" }] }],
      media: { minimumWidth: 1000, minimumHeight: 1000, maximumCount: 9 },
    });
    const adapter = createSheinStoreAdapter(browserSessions);

    await expect(adapter.readRules!({ ...input(), categoryId: "women-shoes" })).resolves.toEqual({
      parserVersion: "shein-women-shoes-cloak-1",
      categories: [{ id: "women-shoes", label: "女鞋 / Women Shoes" }],
      fields: [{
        id: "material", label: "鞋面材质", control: "select", required: true,
        options: ["pu", "leather"], optionLabels: { pu: "PU", leather: "真皮" },
        constraints: { maxLength: 40 },
      }],
      variantAxes: [{ id: "color", label: "Color", options: [{ id: "black", label: "黑色" }] }],
      media: { minimumWidth: 1000, minimumHeight: 1000, maximumCount: 9 },
    });
  });

  test("rechecks critical values before an explicitly confirmed automatic submission", async () => {
    const { page, browserSessions, setBodyText, submitClick } = browserFixture();
    vi.mocked(page.evaluate)
      .mockResolvedValueOnce({ verified: true, mismatches: [], attachedMedia: ["shoe.jpg"] })
      .mockResolvedValueOnce([]);
    submitClick.mockImplementation(async () => { setBodyText("发布成功 商品ID: SPU12345"); });
    const adapter = createSheinStoreAdapter(browserSessions);
    const publication = {
      ...input(),
      attemptId: "attempt-1",
      categoryId: "women-shoes",
      submissionMode: "automatic" as const,
      content: {
        title: { value: "Women boots" },
        description: { value: "Pointed toe boots" },
        productCode: { value: "1044263996932", source: "collected_product" },
        dynamicFields: { brand: { value: "no-brand" } },
        defaults: { warehouse: "US" },
        skus: [{
          enabled: true, storeSku: "BOOT-1", inventory: 100,
          price: { amount: "29.99", currency: "USD", confirmed: true },
        }],
        media: [{ assetRef: "/data/shoe.jpg" }],
      },
    };

    await expect(adapter.fillAndVerify!(publication)).resolves.toEqual({
      state: "verified", verified: true,
    });
    expect(page.evaluate).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({
      productCode: "1044263996932",
    }));
    await expect(adapter.submit!({ ...input(), attemptId: "attempt-1" })).resolves.toEqual({
      state: "published", platformProductId: "SPU12345",
    });
    expect(submitClick).toHaveBeenCalledOnce();
  });

  test("does not click submit when a critical value changed after filling", async () => {
    const { page, browserSessions, submitClick } = browserFixture();
    vi.mocked(page.evaluate)
      .mockResolvedValueOnce({ verified: true, mismatches: [], attachedMedia: ["shoe.jpg"] })
      .mockResolvedValueOnce(["price:BOOT-1"]);
    const adapter = createSheinStoreAdapter(browserSessions);
    const content = {
      title: { value: "Women boots" }, description: { value: "Pointed toe boots" },
      skus: [{ enabled: true, storeSku: "BOOT-1", inventory: 100, price: { amount: "29.99" } }],
      media: [{ assetRef: "/data/shoe.jpg" }],
    };

    await adapter.fillAndVerify!({
      ...input(), attemptId: "attempt-1", categoryId: "women-shoes",
      submissionMode: "automatic", content,
    });
    await expect(adapter.submit!({ ...input(), attemptId: "attempt-1" })).resolves.toMatchObject({
      state: "result_unknown",
      reason: expect.stringContaining("price:BOOT-1"),
    });
    expect(submitClick).not.toHaveBeenCalled();
  });
});

function input(): StoreBrowserInput {
  return {
    storeId: "store-1",
    platformStoreId: "GS10001",
    profileDirectory: "/profiles/GS10001",
    visible: false,
    proxyUrl: "http://127.0.0.1:7901",
  };
}

function browserFixture() {
  let bodyText = "GS10001";
  const click = vi.fn(async () => undefined);
  const submitClick = vi.fn(async () => undefined);
  const category = { count: vi.fn(async () => 1), click };
  const upload = { count: vi.fn(async () => 1), setInputFiles: vi.fn(async () => undefined) };
  const page = {
    goto: vi.fn(async () => undefined),
    url: vi.fn(() => "https://www.geiwohuo.com/#/oversea-home"),
    bringToFront: vi.fn(async () => undefined),
    waitForTimeout: vi.fn(async () => undefined),
    getByText: vi.fn(() => ({ first: () => ({ click }) })),
    getByRole: vi.fn(() => ({ first: () => ({ count: vi.fn(async () => 1), click: submitClick }) })),
    locator: vi.fn((selector: string) => {
      if (selector === "body") return { innerText: vi.fn(async () => bodyText) };
      if (selector === "input[type=file]") return { first: () => upload };
      return { first: () => category };
    }),
    evaluate: vi.fn(),
  } as unknown as Page;
  const context = {
    pages: vi.fn(() => [page]),
    newPage: vi.fn(async () => page),
    close: vi.fn(async () => undefined),
  } as unknown as BrowserContext;
  const browserSessions: StoreBrowserSessions = {
    openPersistentContext: vi.fn(async () => context),
  };
  return { context, page, browserSessions, submitClick, setBodyText: (value: string) => { bodyText = value; } };
}
