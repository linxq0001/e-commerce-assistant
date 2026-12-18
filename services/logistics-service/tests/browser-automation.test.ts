import { lstat, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import type { BrowserContext, Page } from "playwright-core";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  cleanupStaleProfileLock,
  createBrowserLogisticsAutomation,
  persistSessionCookies,
  resolveShopmellImportVisible,
  type BrowserContextBoundary,
} from "../src/browser-automation.js";
import { LogisticsProfileInUseError } from "../src/logistics-sync.js";
import * as productCreation from "../src/shopmell-product-creation.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("logistics browser automation login and profile locks", () => {
  test("removes stale SingletonLock files when the recorded PID is no longer alive", async () => {
    const dir = await mkdtemp(join(tmpdir(), "logistics-lock-stale-"));
    tempDirs.push(dir);
    await symlink("192.168.5.64-999999", join(dir, "SingletonLock"));
    await writeFile(join(dir, "SingletonCookie"), "stale-cookie");

    await cleanupStaleProfileLock(dir, "miaoshou");

    await expect(lstat(join(dir, "SingletonLock"))).rejects.toThrow();
    await expect(lstat(join(dir, "SingletonCookie"))).rejects.toThrow();
  });

  test("rejects launching when SingletonLock points to a live process", async () => {
    const dir = await mkdtemp(join(tmpdir(), "logistics-lock-live-"));
    tempDirs.push(dir);
    await symlink(`127.0.0.1-${process.pid}`, join(dir, "SingletonLock"));

    await expect(cleanupStaleProfileLock(dir, "shopmell")).rejects.toBeInstanceOf(
      LogisticsProfileInUseError,
    );
    await expect(lstat(join(dir, "SingletonLock"))).resolves.toBeDefined();
  });

  test("prevents concurrent access to the same system profile", async () => {
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const page = createFakePage({
      url: "https://erp.91miaoshou.com/login",
      onGoto: async () => {
        await gate;
      },
    });
    const context = {
      pages: vi.fn(() => [page]),
      newPage: vi.fn(async () => page),
      close: vi.fn(async () => undefined),
    } as unknown as BrowserContext;
    const boundary: BrowserContextBoundary = {
      open: vi.fn(async () => context),
    };
    const automation = createBrowserLogisticsAutomation(boundary, {
      headlessCheckMs: 50,
      loginWaitMs: 50,
      pollIntervalMs: 5,
    });

    const first = automation.connect("miaoshou", false);
    await expect(automation.connect("miaoshou", true)).rejects.toBeInstanceOf(
      LogisticsProfileInUseError,
    );
    releaseFirst();
    await expect(first).resolves.toBe("needs_login");
  });

  test("navigates back to miaoshou target route after login lands on dashboard and detects hidden input", async () => {
    let currentUrl = "https://erp.91miaoshou.com/order/package/index?appPackageTab=waitProcess";
    let loggedIn = false;
    let pollStep = 0;

    const page = createFakePage({
      url: () => currentUrl,
      onGoto: async (target) => {
        currentUrl = loggedIn ? target : "https://erp.91miaoshou.com/login";
      },
      hasSelector: (selector) => selector === 'input[value="hasPurchase"]' && loggedIn && currentUrl.includes("/order/package/index"),
      onPoll: () => {
        pollStep += 1;
        if (pollStep === 2) {
          loggedIn = true;
          currentUrl = "https://erp.91miaoshou.com/welcome";
        }
      },
    });

    const automation = createBrowserLogisticsAutomation(singlePageBoundary(page), {
      loginWaitMs: 500,
      pollIntervalMs: 5,
    });

    await expect(automation.connect("miaoshou", true)).resolves.toBe("connected");
    expect(page.bringToFront).toHaveBeenCalledOnce();
    expect(page.goto).toHaveBeenCalledTimes(2);
  });

  test("navigates back to shopmell put-in route after SPA login lands on dashboard", async () => {
    let currentUrl = "https://erp.shopmell.com/#/wms/put-in";
    let loggedIn = false;
    let pollStep = 0;

    const page = createFakePage({
      url: () => currentUrl,
      onGoto: async (target) => {
        currentUrl = loggedIn ? target : "https://erp.shopmell.com/#/login";
      },
      hasText: (matcher) =>
        loggedIn &&
        currentUrl.includes("#/wms/put-in") &&
        (matcher instanceof RegExp ? matcher.test("已发货(已发往仓库)(12)") : false),
      onPoll: () => {
        pollStep += 1;
        if (pollStep === 2) {
          loggedIn = true;
          currentUrl = "https://erp.shopmell.com/#/dashboard";
        }
      },
    });

    const automation = createBrowserLogisticsAutomation(singlePageBoundary(page), {
      loginWaitMs: 500,
      pollIntervalMs: 5,
    });

    await expect(automation.connect("shopmell", true)).resolves.toBe("connected");
    expect(page.bringToFront).toHaveBeenCalledOnce();
    expect(page.goto).toHaveBeenCalledWith("https://erp.shopmell.com/#/wms/put-in", {
      waitUntil: "domcontentloaded",
    });
  });

  test("stops waiting immediately when the user closes the login browser window", async () => {
    let closed = false;
    const page = createFakePage({
      url: "https://erp.shopmell.com/#/login",
      isClosed: () => closed,
      onPoll: () => {
        closed = true;
      },
    });

    const automation = createBrowserLogisticsAutomation(singlePageBoundary(page), {
      loginWaitMs: 5_000,
      pollIntervalMs: 5,
    });

    await expect(automation.connect("shopmell", true)).resolves.toBe("needs_login");
  });

  test("promotes system session cookies to persistent cookies before closing context", async () => {
    const addCookies = vi.fn(async () => undefined);
    const context = {
      cookies: vi.fn(async () => [
        {
          name: "hp_erp_token",
          value: "tok-host",
          domain: "erp.shopmell.com",
          path: "/",
          expires: -1,
          httpOnly: true,
          secure: true,
          sameSite: "Lax" as const,
        },
        {
          name: "hp_erp_token",
          value: "tok-domain",
          domain: ".shopmell.com",
          path: "/",
          expires: -1,
          httpOnly: false,
          secure: true,
          sameSite: "Lax" as const,
        },
        {
          name: "already_persistent",
          value: "keep",
          domain: ".shopmell.com",
          path: "/",
          expires: 1999999999,
          httpOnly: false,
          secure: false,
          sameSite: "Lax" as const,
        },
        {
          name: "other_site",
          value: "ignore",
          domain: "example.com",
          path: "/",
          expires: -1,
          httpOnly: false,
          secure: false,
          sameSite: "Lax" as const,
        },
      ]),
      addCookies,
    } as unknown as BrowserContext;

    await persistSessionCookies(context, "shopmell");

    expect(addCookies).toHaveBeenCalledOnce();
    expect(addCookies).toHaveBeenCalledWith([
      expect.objectContaining({
        name: "hp_erp_token",
        value: "tok-host",
        url: "https://erp.shopmell.com/",
        expires: expect.any(Number),
      }),
      expect.objectContaining({
        name: "hp_erp_token",
        value: "tok-domain",
        domain: ".shopmell.com",
        path: "/",
        expires: expect.any(Number),
      }),
    ]);
  });

  test("defaults to headless ShopMell execution and honors env or dynamic overrides", () => {
    expect(resolveShopmellImportVisible(undefined, {})).toBe(false);
    expect(resolveShopmellImportVisible(undefined, { NODE_ENV: "development" })).toBe(false);
    expect(resolveShopmellImportVisible(undefined, { NODE_ENV: "production" })).toBe(false);
    expect(resolveShopmellImportVisible(undefined, { NODE_ENV: "development", LOGISTICS_SHOPMELL_IMPORT_HEADLESS: "true" })).toBe(false);
    expect(resolveShopmellImportVisible(undefined, { NODE_ENV: "development", LOGISTICS_SHOPMELL_HEADLESS: "false" })).toBe(true);
    expect(resolveShopmellImportVisible(undefined, { NODE_ENV: "production", LOGISTICS_SHOPMELL_IMPORT_HEADLESS: "false" })).toBe(true);
    expect(resolveShopmellImportVisible(false, { NODE_ENV: "development" })).toBe(false);
    expect(resolveShopmellImportVisible(true, { NODE_ENV: "production" })).toBe(true);
  });

  test("opens ShopMell import in visible mode, fills quick inbound plan options, and brings window to front", async () => {
    const click = vi.fn(async () => undefined);
    const labelClick = vi.fn(async () => undefined);
    const selfShipClick = vi.fn(async () => undefined);
    const packingOptionClick = vi.fn(async () => undefined);
    const packingSelectClick = vi.fn(async () => undefined);
    const setInputFiles = vi.fn(async () => undefined);
    const waitFor = vi.fn(async () => undefined);
    const isVisible = vi.fn(async () => false);

    const dialogLocator = {
      waitFor,
      getByText: vi.fn((text: string) => {
        if (text.includes("SKU标签")) {
          return { first: () => ({ isVisible: vi.fn(async () => true), click: labelClick }) };
        }
        if (text === "自发货") {
          return { first: () => ({ isVisible: vi.fn(async () => true), click: selfShipClick }) };
        }
        return { first: () => ({ isVisible: vi.fn(async () => false), click }) };
      }),
      locator: vi.fn((selector: string) => {
        if (selector === 'input[type="file"]') {
          return { first: () => ({ setInputFiles }) };
        }
        if (selector === ".el-form-item") {
          return {
            filter: ({ hasText }: { hasText: string }) => ({
              first: () => ({
                count: vi.fn(async () => 1),
                locator: () => ({
                  first: () => ({
                    isVisible: vi.fn(async () => true),
                    inputValue: vi.fn(async () => (hasText.includes("存储") ? "义乌仓1" : "")),
                    click: hasText.includes("打包仓") ? packingSelectClick : click,
                  }),
                }),
              }),
            }),
          };
        }
        if (selector === ".el-alert--error, .el-alert.is-error") {
          return { first: () => ({ isVisible }) };
        }
        return {
          filter: () => ({ first: () => ({ waitFor }) }),
        };
      }),
      getByRole: vi.fn((_role: string, opts: { name: string | RegExp }) => {
        if (opts.name === "下一步") {
          return { click };
        }
        return {
          first: () => ({
            isVisible: vi.fn(async () => true),
            click,
          }),
        };
      }),
    };

    const page = {
      url: vi.fn(() => "https://erp.shopmell.com/#/orders/list/orders"),
      isClosed: vi.fn(() => false),
      bringToFront: vi.fn(async () => undefined),
      goto: vi.fn(async () => undefined),
      waitForTimeout: vi.fn(async () => undefined),
      getByText: vi.fn(() => ({
        first: () => ({ waitFor, click }),
      })),
      locator: vi.fn((selector: string) => {
        if (selector === ".el-dialog, [role=dialog]") {
          return { filter: () => ({ first: () => dialogLocator }) };
        }
        if (selector === ".el-select-dropdown__item:visible") {
          return {
            filter: ({ hasText }: { hasText: string }) => ({
              first: () => ({
                isVisible: vi.fn(async () => hasText === "shopmell国内打包仓"),
                click: packingOptionClick,
              }),
            }),
          };
        }
        if (selector === ".el-message--success") {
          return { first: () => ({ innerText: vi.fn(async () => "导入成功") }) };
        }
        return {
          first: () => ({
            isVisible,
            innerText: vi.fn(async () => ""),
          }),
        };
      }),
    } as unknown as Page;

    let visible = false;
    const boundary = singlePageBoundary(page);
    const automation = createBrowserLogisticsAutomation(boundary, {
      isShopmellVisible: () => visible,
    });

    const headlessResult = await automation.importShopmellInboundExcel!("/tmp/shopmell-inbound.xlsx");
    expect(boundary.open).toHaveBeenNthCalledWith(1, "shopmell", false);
    expect(page.bringToFront).not.toHaveBeenCalled();

    visible = true;
    const result = await automation.importShopmellInboundExcel!("/tmp/shopmell-inbound.xlsx");

    expect(boundary.open).toHaveBeenNthCalledWith(2, "shopmell", true);
    expect(page.bringToFront).toHaveBeenCalledOnce();
    expect(headlessResult).toEqual({ detail: "导入成功" });
    expect(setInputFiles).toHaveBeenCalledTimes(2);
    expect(setInputFiles).toHaveBeenCalledWith("/tmp/shopmell-inbound.xlsx");
    expect(labelClick).toHaveBeenCalledTimes(2);
    expect(selfShipClick).toHaveBeenCalledTimes(2);
    expect(packingSelectClick).toHaveBeenCalledTimes(2);
    expect(packingOptionClick).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ detail: "导入成功" });
  });

  test.each(["matched", "SKU with parentheses", "moving search button", "two identical items", "unconfirmed", "empty", "missing SPU", "timeout", "created", "unknown creation"] as const)(
    "handles the %s ShopMell SPU search in visible mode", async (scenario) => {
      const hasParentheses = scenario === "SKU with parentheses";
      const spu = hasParentheses ? "997665047764" : "829765886774";
      const size = hasParentheses ? 43 : 36;
      const orderSku = `${spu} - Black-CN${size}`;
      const targetSku = hasParentheses ? "997665047764_heise(liangguang)_43" : "829765886774_heise_36";
      const bindTriggerClick = vi.fn(async () => undefined);
      const candidateClick = vi.fn(async () => undefined);
      let boundCount = 0;
      const itemCount = scenario === "two identical items" ? 2 : 1;
      const confirmClick = vi.fn(async () => {
        if (scenario !== "unconfirmed") boundCount += 1;
      });
      let submitSearch: (() => void) | undefined;
      let responseFinished = false;
      let orderQuery = "";
      let spuQuery = "";
      const create = scenario === "created" || scenario === "unknown creation";
      let productAvailable = false;
      const saveProduct = vi.fn(async () => { productAvailable = scenario === "created"; });
      const productWriter = {
        prepare: vi.fn<productCreation.ShopmellProductWriter["prepare"]>(),
        reserve: vi.fn(async () => undefined),
        confirm: vi.fn(async () => undefined),
      };
      const searchClick = vi.fn(async () => { submitSearch?.(); });
      if (scenario === "moving search button") {
        searchClick.mockRejectedValueOnce(Object.assign(
          new Error("Element failed stable check: element position is still changing"),
          { name: "ElementNotStableError" },
        ));
      }
      const fillSearch = vi.fn(async () => undefined);
      const evaluateOrderSearch = vi.fn<(fn: unknown, value: string) => Promise<void>>(async (_fn, value) => { orderQuery = value; });
      const evaluateSpuSearch = vi.fn<(fn: unknown, value: string) => Promise<void>>(async (_fn, value) => { spuQuery = value; });
      const waitFor = vi.fn(async () => undefined);
      const isVisibleFalse = vi.fn(async () => false);

      const bindDialog = {
        waitFor,
        locator: vi.fn((selector: string) => {
          if (selector === ".input-with-select .el-select input") {
            return { first: () => ({ isVisible: vi.fn(async () => true), inputValue: vi.fn(async () => "SPU") }) };
          }
          if (selector === '.input-with-select input[type="text"]:not([readonly]):visible') {
            return { first: () => ({ fill: fillSearch, evaluate: evaluateSpuSearch }) };
          }
          if (selector === ".el-table:visible") {
            return { first: () => ({ locator: () => ({
              isVisible: async () => responseFinished && !productAvailable && (scenario === "missing SPU" || create),
            }) }) };
          }
          if (selector === ".el-table__expand-icon:not(.el-table__expand-icon--expanded)") {
            return { first: () => ({ isVisible: isVisibleFalse }) };
          }
          if (selector === `[data-logistics-bind-candidate="${targetSku}"]`) {
            return {
              first: () => ({
                evaluate: vi.fn(async () => undefined),
                click: candidateClick,
              }),
            };
          }
          return { first: () => ({ isVisible: isVisibleFalse }) };
        }),
        getByRole: vi.fn((_role: string, opts: { name: string | RegExp }) => {
          if (opts.name instanceof RegExp && opts.name.test("取消")) return { first: () => ({ isVisible: isVisibleFalse }) };
          if (opts.name === "搜索") return { first: () => ({ click: searchClick }) };
          return { first: () => ({ isVisible: vi.fn(async () => true), isEnabled: vi.fn(async () => true), waitFor, click: confirmClick }) };
        }),
      };

      const page = {
        context: () => ({ newPage: async () => ({
          getByRole: () => ({ waitFor, click: saveProduct }),
          waitForURL: async () => undefined,
          close: async () => undefined,
        }) }),
        url: vi.fn(() => "https://erp.shopmell.com/#/orders/list/orders"),
        isClosed: vi.fn(() => false),
        bringToFront: vi.fn(async () => undefined),
        goto: vi.fn(async () => undefined),
        waitForTimeout: vi.fn(async () => undefined),
        waitForResponse: async (matches: (response: unknown) => boolean) => {
          await new Promise<void>((resolve) => { submitSearch = resolve; });
          if (spuQuery && scenario === "timeout") throw new Error("response timeout");
          const url = spuQuery ? "https://api.shopmell.com/erp/dealer/product/page" : "https://api.shopmell.com/erp/dealer/order/page";
          const response = {
            request: () => ({ method: () => "POST", url: () => url, postData: () => spuQuery || orderQuery }),
            ok: () => true,
            finished: async () => {
              if (spuQuery) responseFinished = true;
              return null;
            },
            json: async () => ({ code: 200 }),
          };
          expect(matches(response)).toBe(true);
          return response;
        },
        evaluate: vi.fn(async (_fn: unknown, arg?: unknown) => {
          if (typeof arg === "string" && arg.startsWith("bind-dialog-")) {
            expect(responseFinished).toBe(true);
            if (scenario === "empty") return [];
            return [
              { spsku: "S407Y5L5X8", sku0: `${spu}_heise_35`, specText: "规格:35-黑色" },
              { spsku: "S407Y5QE27", sku0: targetSku, specText: `规格:${size} -黑色` },
            ];
          }
          if (typeof arg === "string" && arg === "GSU1AD15600MLA8") {
            if (hasParentheses && boundCount) {
              const card = {
                textContent: `${arg} SKU: ${orderSku} 规格: ${orderSku} 商品: ${targetSku} 解绑商品`,
                closest: () => null,
                querySelectorAll: () => [],
              };
              return runInNewContext(`(${String(_fn)})(orderNo)`, {
                orderNo: arg,
                document: { querySelectorAll: () => [card] },
                HTMLElement: class {},
              });
            }
            return Array.from({ length: itemCount }, (_, index) => ({
              token: `bind-tok-${boundCount}-${index}`,
              orderNo: "GSU1AD15600MLA8",
              rawSku: orderSku,
              rawSpec: orderSku,
              bound: index < boundCount,
              ...(index < boundCount ? { boundSku0: targetSku } : {}),
            }));
          }
          return [];
        }),
        getByText: vi.fn(() => ({ first: () => ({ waitFor }) })),
        getByRole: vi.fn(() => ({ first: () => ({ isVisible: isVisibleFalse }) })),
        locator: vi.fn((selector: string) => {
          if (selector === ".el-loading-mask:visible") return { first: () => ({ waitFor }) };
          if (selector === ".el-icon-search.btn-search, .btn-search") {
            return { first: () => ({ isVisible: async () => true, click: async () => { spuQuery = ""; submitSearch?.(); } }) };
          }
          if (selector.startsWith('[data-logistics-bind-trigger=')) {
            return { first: () => ({
              isVisible: async () => selector.includes(`bind-tok-${boundCount}-${boundCount}`),
              click: bindTriggerClick,
            }) };
          }
          if (selector === ".el-dialog, [role=dialog]") {
            return { filter: () => ({ first: () => bindDialog }) };
          }
          if (selector.includes("订单号")) {
            return {
              first: () => ({
                isVisible: vi.fn(async () => true),
                evaluate: evaluateOrderSearch,
                fill: vi.fn(async () => undefined),
                press: vi.fn(async () => undefined),
              }),
            };
          }
          return { first: () => ({ isVisible: isVisibleFalse, fill: vi.fn(async () => undefined), press: vi.fn(async () => undefined), innerText: vi.fn(async () => "") }) };
        }),
      } as unknown as Page;

      const boundary = singlePageBoundary(page);
      const fillProduct = vi.spyOn(productCreation, "fillShopmellProductForm").mockResolvedValue(undefined);
      const automation = createBrowserLogisticsAutomation(boundary, {
        shopmellBindVisible: true,
        ...(scenario === "missing SPU" ? {} : { productWriter }),
      });
      const results = await automation.bindShopmellOrderProducts!({ orderNos: ["GSU1AD15600MLA8"] })
        .finally(() => fillProduct.mockRestore());

      expect(boundary.open).toHaveBeenCalledWith("shopmell", true);
      const evaluateCalls = (page.evaluate as ReturnType<typeof vi.fn>).mock.calls;
      expect(evaluateCalls.length).toBeGreaterThanOrEqual(1);
      for (const [evaluatedFn] of evaluateCalls) {
        expect(String(evaluatedFn)).not.toContain("__name");
      }
      expect(bindTriggerClick).toHaveBeenCalledTimes(itemCount);
      expect(evaluateOrderSearch).toHaveBeenCalledWith(expect.any(Function), "GSU1AD15600MLA8");
      expect(String(evaluateOrderSearch.mock.calls[0]![0])).not.toContain("__name");
      expect(evaluateSpuSearch).toHaveBeenCalledWith(expect.any(Function), spu);
      expect(String(evaluateSpuSearch.mock.calls[0]![0])).not.toContain("__name");
      expect(fillSearch).not.toHaveBeenCalled();
      expect(searchClick).toHaveBeenCalledTimes(create ? 3 : itemCount + Number(scenario === "moving search button"));
      expect(productWriter.prepare).toHaveBeenCalledTimes(create ? 1 : 0);
      expect(saveProduct).toHaveBeenCalledTimes(create ? 1 : 0);
      if (scenario === "unknown creation") {
        expect(productWriter.confirm).not.toHaveBeenCalled();
        expect(confirmClick).not.toHaveBeenCalled();
        expect(results).toEqual([expect.objectContaining({ status: "failed", detail: expect.stringContaining("创建结果待确认") })]);
        return;
      }
      if (scenario === "created") {
        expect(productWriter.confirm).toHaveBeenCalledWith("829765886774");
        expect(results[0]?.detail).toContain("已创建 ShopMell 商品");
      }
      if (scenario === "empty" || scenario === "missing SPU" || scenario === "timeout") {
        expect(candidateClick).not.toHaveBeenCalled();
        expect(confirmClick).not.toHaveBeenCalled();
        expect(results).toEqual([expect.objectContaining({
          status: "failed",
          detail: expect.stringContaining(scenario === "empty" ? "未返回任何候选"
            : scenario === "missing SPU" ? "不存在 SPU" : "超时"),
        })]);
        return;
      }
      expect(candidateClick).toHaveBeenCalledTimes(itemCount);
      expect(confirmClick).toHaveBeenCalledTimes(itemCount);
      expect(results).toEqual(Array.from({ length: itemCount }, () =>
        expect.objectContaining({
          orderNo: "GSU1AD15600MLA8",
          status: scenario === "unconfirmed" ? "failed" : "bound",
          matchedSku0: targetSku,
          matchedSpsku: "S407Y5QE27",
        }),
      ));
    },
  );

  test.each(["complete", "paginated", "missing", "rejected"] as const)(
    "audits 21 ShopMell orders with a %s batch search",
    async (scenario) => {
      const orderNos = Array.from({ length: 21 }, (_, index) => `GSU123456${index.toString().padStart(2, "0")}`);
      const searches: string[] = [];
      const waitFor = vi.fn(async () => undefined);
      const onMetrics = vi.fn();
      let query = "";
      let pageIndex = 0;
      let respond: (() => void) | undefined;
      const next = vi.fn(async () => { pageIndex += 1; respond?.(); });
      const page = {
        url: () => "https://erp.shopmell.com/#/orders/list/orders",
        isClosed: () => false,
        goto: vi.fn(async () => undefined),
        getByText: () => ({ first: () => ({ waitFor }) }),
        getByRole: () => ({ first: () => ({ isVisible: async () => false }) }),
        waitForResponse: async (matches: (response: unknown) => boolean) => {
          await new Promise<void>((resolve) => { respond = resolve; });
          const response = {
            request: () => ({
              method: () => "POST",
              url: () => "https://api.shopmell.com/erp/dealer/order/page",
              postData: () => JSON.stringify({ orderNo: query, page: pageIndex + 1 }),
            }),
            ok: () => true,
            finished: async () => null,
            json: async () => ({ code: scenario === "rejected" && query === orderNos.join(" ") ? 400 : 200 }),
          };
          expect(matches(response)).toBe(true);
          return response;
        },
        evaluate: async (_read: unknown, target: string | null) => {
          let visibleOrders = query.split(" ");
          if (visibleOrders.length === 21 && scenario === "paginated") {
            visibleOrders = pageIndex === 0 ? visibleOrders.slice(0, 20) : visibleOrders.slice(20);
          }
          if (visibleOrders.length === 21 && scenario === "missing") visibleOrders = visibleOrders.slice(0, 20);
          return [...visibleOrders, `${orderNos[0]}EXTRA`]
            .filter((orderNo) => !target || target === orderNo)
            .map((orderNo) => ({ token: orderNo, orderNo, rawSku: "test", rawSpec: "test", bound: true }));
        },
        locator: (selector: string) => ({
          first: () => {
            if (selector.includes("订单号")) return {
              isVisible: async () => true,
              evaluate: async (_set: unknown, value: string) => { query = value; },
            };
            if (selector === ".el-icon-search.btn-search, .btn-search") return {
              isVisible: async () => true,
              click: async () => { pageIndex = 0; searches.push(query); respond?.(); },
            };
            if (selector.includes("btn-next")) return {
              isVisible: async () => scenario === "paginated",
              isDisabled: async () => pageIndex > 0,
              getAttribute: async () => null,
              click: next,
            };
            return { waitFor, isVisible: async () => false };
          },
        }),
      } as unknown as Page;
      const automation = createBrowserLogisticsAutomation(singlePageBoundary(page));

      const results = await automation.bindShopmellOrderProducts!({ orderNos, onMetrics });

      const expectedSearches = [orderNos.join(" ")];
      if (scenario === "rejected") expectedSearches.push(orderNos.slice(0, 20).join(" "), orderNos[20]!);
      if (scenario === "missing") expectedSearches.push(orderNos[20]!);
      expect(searches).toEqual(expectedSearches);
      expect(next).toHaveBeenCalledTimes(scenario === "paginated" ? 1 : 0);
      expect(results).toEqual(orderNos.map((orderNo) => expect.objectContaining({ orderNo, status: "already_bound" })));
      expect(onMetrics).toHaveBeenCalledWith(expect.objectContaining({ orderSearches: expectedSearches.length }));
    },
  );

  test("retries multiple missing orders in a single batch search before per-order fallback", async () => {
    const orderNos = Array.from({ length: 18 }, (_, index) => `GSU1RETRY${index.toString().padStart(2, "0")}`);
    const searches: string[] = [];
    const waitFor = vi.fn(async () => undefined);
    const onMetrics = vi.fn();
    let query = "";
    let respond: (() => void) | undefined;
    const page = {
      url: () => "https://erp.shopmell.com/#/orders/list/orders",
      isClosed: () => false,
      goto: vi.fn(async () => undefined),
      getByText: () => ({ first: () => ({ waitFor }) }),
      getByRole: () => ({ first: () => ({ isVisible: async () => false }) }),
      waitForResponse: async (matches: (response: unknown) => boolean) => {
        await new Promise<void>((resolve) => { respond = resolve; });
        const response = {
          request: () => ({
            method: () => "POST",
            url: () => "https://api.shopmell.com/erp/dealer/order/page",
            postData: () => JSON.stringify({ orderNo: query, page: 1 }),
          }),
          ok: () => true,
          finished: async () => null,
          json: async () => ({ code: 200 }),
        };
        expect(matches(response)).toBe(true);
        return response;
      },
      evaluate: async (_read: unknown, target: string | null) => {
        const requested = query.split(" ");
        // First batch returns only first 10 orders; batch retry returns the remaining 8 orders.
        const visibleOrders = searches.length === 1 ? requested.slice(0, 10) : requested;
        return visibleOrders
          .filter((orderNo) => !target || target === orderNo)
          .map((orderNo) => ({ token: orderNo, orderNo, rawSku: "test", rawSpec: "test", bound: true }));
      },
      locator: (selector: string) => ({
        first: () => {
          if (selector.includes("订单号")) return {
            isVisible: async () => true,
            evaluate: async (_set: unknown, value: string) => { query = value; },
          };
          if (selector === ".el-icon-search.btn-search, .btn-search") return {
            isVisible: async () => true,
            click: async () => { searches.push(query); respond?.(); },
          };
          return { waitFor, isVisible: async () => false };
        },
      }),
    } as unknown as Page;
    const automation = createBrowserLogisticsAutomation(singlePageBoundary(page));

    const results = await automation.bindShopmellOrderProducts!({ orderNos, onMetrics });

    expect(searches).toEqual([orderNos.join(" "), orderNos.slice(10).join(" ")]);
    expect(results).toHaveLength(18);
    expect(results.every((item) => item.status === "already_bound")).toBe(true);
    expect(onMetrics).toHaveBeenCalledWith(expect.objectContaining({ orderSearches: 2, productCreateMs: 0 }));
  });

  test("extracts boundSku0 with Chinese characters and full-width punctuation while ignoring empty label", async () => {
    const orderNos = ["GSU1BW3630012LP", "GSU1BW36300EMPTY"];
    const waitFor = vi.fn(async () => undefined);
    let query = "";
    let respond: (() => void) | undefined;
    const page = {
      url: () => "https://erp.shopmell.com/#/orders/list/orders",
      isClosed: () => false,
      goto: vi.fn(async () => undefined),
      getByText: () => ({ first: () => ({ waitFor }) }),
      getByRole: () => ({ first: () => ({ isVisible: async () => false }) }),
      waitForResponse: async () => {
        await new Promise<void>((resolve) => { respond = resolve; });
        return {
          request: () => ({
            method: () => "POST",
            url: () => "https://api.shopmell.com/erp/dealer/order/page",
            postData: () => JSON.stringify({ orderNo: query }),
          }),
          ok: () => true,
          finished: async () => null,
          json: async () => ({ code: 200 }),
        };
      },
      evaluate: async (_fn: unknown, target: string | null) => {
        const cards = [
          {
            textContent: "GSU1BW3630012LP SKU: 978463416018 - Black-CN37 规格: Black-CN37 商品: 新款_978463416018_黑色（B款）_37 解绑商品",
            closest: () => null,
            querySelectorAll: () => [],
          },
          {
            textContent: "GSU1BW36300EMPTY SKU: 978463416018 - Black-CN37 规格: Black-CN37 商品: 解绑商品",
            closest: () => null,
            querySelectorAll: () => [],
          },
        ];
        return runInNewContext(`(${String(_fn)})(target)`, {
          target,
          document: { querySelectorAll: () => cards },
          HTMLElement: class {},
        });
      },
      locator: (selector: string) => ({
        first: () => {
          if (selector.includes("订单号")) return {
            isVisible: async () => true,
            evaluate: async (_set: unknown, value: string) => { query = value; },
          };
          if (selector === ".el-icon-search.btn-search, .btn-search") return {
            isVisible: async () => true,
            click: async () => { respond?.(); },
          };
          return { waitFor, isVisible: async () => false };
        },
      }),
    } as unknown as Page;
    const automation = createBrowserLogisticsAutomation(singlePageBoundary(page));

    const results = await automation.bindShopmellOrderProducts!({ orderNos });

    expect(results).toEqual([
      expect.objectContaining({
        orderNo: "GSU1BW3630012LP",
        status: "already_bound",
        matchedSku0: "新款_978463416018_黑色（B款）_37",
        detail: "已绑定 新款_978463416018_黑色（B款）_37",
      }),
      expect.objectContaining({
        orderNo: "GSU1BW36300EMPTY",
        status: "already_bound",
        detail: "订单商品已绑定。",
      }),
    ]);
    expect(results[1]?.matchedSku0).toBeUndefined();
  });

  test.each(["ready", "missing"] as const)("handles a %s ShopMell Excel import preview", async (preview) => {
    const quickInboundClick = vi.fn(async () => undefined);
    const evaluate = vi.fn(async () => []);
    const waitFor = vi.fn(async () => undefined);
    const isVisibleFalse = vi.fn(async () => false);
    const setInputFiles = vi.fn(async () => undefined);
    const nextClick = vi.fn(async () => undefined);

    const dialogLocator = {
      waitFor,
      getByText: vi.fn(() => ({
        first: () => ({ isVisible: vi.fn(async () => true), click: vi.fn(async () => undefined) }),
      })),
      locator: vi.fn((selector: string) => {
        if (selector === 'input[type="file"]') {
          return { first: () => ({ setInputFiles }) };
        }
        if (selector === "tbody tr" && preview === "missing") {
          return { filter: () => ({ first: () => ({ waitFor: async () => { throw new Error("preview timeout"); } }) }) };
        }
        if (selector === ".el-alert--error, .el-alert.is-error") {
          return { first: () => ({ isVisible: isVisibleFalse }) };
        }
        if (selector === ".el-form-item") {
          return {
            filter: () => ({
              first: () => ({
                count: vi.fn(async () => 0),
                locator: () => ({ first: () => ({ isVisible: isVisibleFalse }) }),
              }),
            }),
          };
        }
        return {
          first: () => ({ isVisible: isVisibleFalse }),
          filter: () => ({ first: () => ({ waitFor }) }),
        };
      }),
      getByRole: vi.fn((_role: string, opts: { name: string | RegExp }) => {
        if (opts.name === "下一步") return { click: nextClick };
        return { first: () => ({ isVisible: vi.fn(async () => true), click: vi.fn(async () => undefined) }) };
      }),
    };

    const page = {
      url: vi.fn(() => "https://erp.shopmell.com/#/orders/list/orders"),
      isClosed: vi.fn(() => false),
      bringToFront: vi.fn(async () => undefined),
      goto: vi.fn(async () => undefined),
      waitForTimeout: vi.fn(async () => undefined),
      evaluate,
      getByText: vi.fn(() => ({ first: () => ({ waitFor, click: quickInboundClick }) })),
      locator: vi.fn((selector: string) => {
        if (selector === ".el-dialog, [role=dialog]") {
          return { filter: () => ({ first: () => dialogLocator }) };
        }
        if (selector === ".el-message--success") {
          return { first: () => ({ innerText: vi.fn(async () => "导入成功") }) };
        }
        return {
          first: () => ({ isVisible: isVisibleFalse, innerText: vi.fn(async () => "") }),
        };
      }),
    } as unknown as Page;

    const automation = createBrowserLogisticsAutomation(singlePageBoundary(page));
    if (preview === "missing") {
      await expect(automation.importShopmellInboundExcel!("/tmp/shopmell-inbound.xlsx")).rejects.toThrow("未显示 Excel 订单预览");
      expect(nextClick).not.toHaveBeenCalled();
      return;
    }
    const result = await automation.importShopmellInboundExcel!("/tmp/shopmell-inbound.xlsx");

    expect(quickInboundClick).toHaveBeenCalled();
    expect(evaluate).not.toHaveBeenCalled();
    expect(result).toEqual({ detail: "导入成功" });
  });

  test.each(["available", "missing"] as const)("handles a ShopMell waybill edit entry that is %s", async (editEntry) => {
    const modeSelectClick = vi.fn(async () => undefined);
    const modeOptionClick = vi.fn(async () => undefined);
    const searchClick = vi.fn(async () => undefined);
    const editClick = vi.fn(async () => undefined);
    const confirmClick = vi.fn(async () => undefined);
    const searchEvaluate = vi.fn<(fn: unknown, value: string) => Promise<void>>(async () => undefined);
    const carrierEvaluate = vi.fn<(fn: unknown, value: string) => Promise<void>>(async () => undefined);
    const trackingEvaluate = vi.fn<(fn: unknown, value: string) => Promise<void>>(async () => undefined);
    const waitFor = vi.fn(async () => undefined);
    const isVisibleFalse = vi.fn(async () => false);
    const isVisibleTrue = vi.fn(async () => true);

    const waybillDialog = {
      waitFor,
      getByRole: vi.fn(() => ({ first: () => ({ click: confirmClick }) })),
      locator: vi.fn((selector: string) => {
        if (selector === ".el-select input") {
          return { first: () => ({ isVisible: isVisibleFalse }) };
        }
        if (selector === ".el-form-item") {
          return {
            filter: ({ hasText }: { hasText: string }) => ({
              first: () => ({
                count: vi.fn(async () => 1),
                locator: () => ({
                  first: () => ({
                    isVisible: isVisibleTrue,
                    evaluate: hasText === "承运商" ? carrierEvaluate : trackingEvaluate,
                  }),
                }),
              }),
            }),
          };
        }
        return { first: () => ({ isVisible: isVisibleFalse }) };
      }),
    };

    const page = {
      url: vi.fn(() => "https://erp.shopmell.com/#/wms/put-in"),
      isClosed: vi.fn(() => false),
      bringToFront: vi.fn(async () => undefined),
      goto: vi.fn(async () => undefined),
      waitForTimeout: vi.fn(async () => undefined),
      waitForFunction: vi.fn(async () => undefined),
      evaluate: vi.fn(async () => [{ index: 0, planNo: "SPF261207291879" }]),
      getByText: vi.fn(() => ({ first: () => ({ waitFor, click: vi.fn(async () => undefined) }) })),
      getByRole: vi.fn((_role: string, opts: { name: string | RegExp }) => {
        if (String(opts.name).includes("搜索")) return { first: () => ({ isVisible: isVisibleTrue, click: searchClick }) };
        return { first: () => ({ isVisible: isVisibleFalse }) };
      }),
      locator: vi.fn((selector: string) => {
        if (selector === ".input-with-select .el-input-group__prepend .el-select input") {
          return {
            first: () => ({
              isVisible: isVisibleTrue,
              inputValue: vi.fn(async () => "库存计划单ID"),
              click: modeSelectClick,
            }),
          };
        }
        if (selector === ".el-select-dropdown__item:visible") {
          return {
            filter: () => ({
              first: () => ({ isVisible: isVisibleTrue, click: modeOptionClick }),
            }),
          };
        }
        if (selector.includes("多个以空格隔开")) {
          return {
            first: () => ({
              isVisible: isVisibleTrue,
              evaluate: searchEvaluate,
              press: vi.fn(async () => undefined),
            }),
          };
        }
        if (selector === "tbody tr") {
          return {
            nth: () => ({
              getByRole: () => ({
                first: () => ({ isVisible: editEntry === "available" ? isVisibleTrue : isVisibleFalse, click: editClick }),
              }),
              getByText: () => ({ first: () => ({ isVisible: isVisibleFalse, click: editClick }) }),
            }),
          };
        }
        if (selector === ".el-dialog, [role=dialog]") {
          return {
            filter: () => ({
              count: vi.fn(async () => 1),
              nth: () => ({ isVisible: isVisibleTrue, ...waybillDialog }),
              last: () => waybillDialog,
            }),
          };
        }
        return { first: () => ({ isVisible: isVisibleFalse, innerText: vi.fn(async () => "") }) };
      }),
    } as unknown as Page;

    const automation = createBrowserLogisticsAutomation(singlePageBoundary(page));
    const results = await automation.syncShopmellWaybills!([
      {
        orderNo: "GSU1AD15600MLA8",
        purchaseOrderNo: "3316615898233001095",
        previousTracking: "3316615898233001095",
        carrier: "圆通速递",
        tracking: "YT7788990011",
      },
    ]);

    expect(modeSelectClick).toHaveBeenCalledOnce();
    expect(modeOptionClick).toHaveBeenCalledOnce();
    expect(searchEvaluate).toHaveBeenCalledWith(expect.any(Function), "3316615898233001095");
    if (editEntry === "missing") {
      expect(editClick).not.toHaveBeenCalled();
      expect(results).toEqual([expect.objectContaining({ status: "failed", detail: expect.stringContaining("下次刷新时重试") })]);
      return;
    }
    expect(editClick).toHaveBeenCalledOnce();
    expect(carrierEvaluate).toHaveBeenCalledWith(expect.any(Function), "圆通速递");
    expect(trackingEvaluate).toHaveBeenCalledWith(expect.any(Function), "YT7788990011");
    expect(confirmClick).toHaveBeenCalledOnce();
    expect(results).toEqual([
      {
        orderNo: "GSU1AD15600MLA8",
        planNo: "SPF261207291879",
        status: "synced",
        detail: "已回写 ShopMell（SPF261207291879）：圆通速递 YT7788990011",
      },
    ]);
  });

  test("syncs ShopMell SHEIN store orders with all stores selected using default date range and supports override", async () => {
    const syncButtonClick = vi.fn(async () => undefined);
    const sheinIconClick = vi.fn(async () => undefined);
    const selectAllClick = vi.fn(async () => undefined);
    const dateSelectClick = vi.fn(async () => undefined);
    const dateOptionClick = vi.fn(async () => undefined);
    const confirmClick = vi.fn(async () => undefined);
    const waitFor = vi.fn(async () => undefined);
    const isVisibleTrue = vi.fn(async () => true);
    const isVisibleFalse = vi.fn(async () => false);

    const storeDialog = {
      waitFor,
      innerText: vi.fn(async () => "已选择 7 个店铺"),
      locator: vi.fn((selector: string) => {
        if (selector.includes("svgIcon")) {
          return { first: () => ({ isVisible: isVisibleTrue, click: sheinIconClick }) };
        }
        if (selector === ".storeList .name") {
          return { first: () => ({ waitFor }) };
        }
        if (selector === ".selected-count") {
          return { first: () => ({ innerText: vi.fn(async () => "已选择 7 个店铺") }) };
        }
        if (selector === ".el-select input") {
          return {
            last: () => ({
              isVisible: isVisibleTrue,
              inputValue: vi.fn(async () => "最近30天"),
              click: dateSelectClick,
            }),
          };
        }
        return { first: () => ({ isVisible: isVisibleFalse }) };
      }),
      getByRole: vi.fn((_role: string, opts: { name: RegExp | string }) => {
        if (String(opts.name).includes("全选")) {
          return { first: () => ({ waitFor, isVisible: isVisibleTrue, click: selectAllClick }) };
        }
        return { first: () => ({ click: confirmClick }) };
      }),
    };

    const page = {
      url: vi.fn(() => "https://erp.shopmell.com/#/orders/list/orders"),
      isClosed: vi.fn(() => false),
      bringToFront: vi.fn(async () => undefined),
      goto: vi.fn(async () => undefined),
      waitForTimeout: vi.fn(async () => undefined),
      getByText: vi.fn(() => ({ first: () => ({ waitFor }) })),
      getByRole: vi.fn((_role: string, opts: { name: string | RegExp }) => {
        if (opts.name === "同步订单") {
          return { first: () => ({ waitFor, click: syncButtonClick }) };
        }
        return { first: () => ({ waitFor, isVisible: isVisibleFalse }) };
      }),
      locator: vi.fn((selector: string) => {
        if (selector === ".el-dialog, [role=dialog]") {
          return { filter: () => ({ first: () => storeDialog }) };
        }
        if (selector === ".el-select-dropdown__item:visible") {
          return {
            filter: () => ({ first: () => ({ isVisible: isVisibleTrue, click: dateOptionClick }) }),
          };
        }
        if (selector === ".el-message--success") {
          return { first: () => ({ innerText: vi.fn(async () => "订单同步任务已提交") }) };
        }
        return { first: () => ({ isVisible: isVisibleFalse, innerText: vi.fn(async () => "") }) };
      }),
    } as unknown as Page;

    const boundary = singlePageBoundary(page);
    const automation = createBrowserLogisticsAutomation(boundary);
    const defaultResult = await automation.runShopmellOrdersSession!(async (session) => session.syncOrders());

    expect(boundary.open).toHaveBeenCalledTimes(1);
    expect(syncButtonClick).toHaveBeenCalledOnce();
    expect(sheinIconClick).toHaveBeenCalledWith({ force: true });
    expect(selectAllClick).toHaveBeenCalledOnce();
    expect(dateSelectClick).not.toHaveBeenCalled();
    expect(dateOptionClick).not.toHaveBeenCalled();
    expect(confirmClick).toHaveBeenCalledOnce();
    expect(defaultResult).toEqual({
      detail: "订单同步任务已提交",
      selectedStoreCount: 7,
      dateRangeLabel: "最近30天",
    });

    const overrideResult = await automation.runShopmellOrdersSession!(
      async (session) => session.syncOrders({ dateRangeLabel: "最近1天" }),
    );
    expect(dateSelectClick).toHaveBeenCalledOnce();
    expect(dateOptionClick).toHaveBeenCalledOnce();
    expect(overrideResult).toEqual({
      detail: "订单同步任务已提交",
      selectedStoreCount: 7,
      dateRangeLabel: "最近1天",
    });
  });

  test.each([
    { scenario: "successful response", body: { code: 200, data: [] }, submitted: true, failed: [] },
    { scenario: "clear button detaches during status lookup", body: { code: 200, data: [] }, submitted: true, failed: [] },
    { scenario: "successful response with unchanged order status", body: { code: 200, data: [] }, submitted: false, failed: ["GSU1AE41M001DF6"] },
    { scenario: "no response", submitted: false, failed: ["GSU1AE41M001DF6"] },
    { scenario: "network failure after request starts", startedRequest: true, submitted: false, failed: ["GSU1AE41M001DF6"] },
    { scenario: "stuck dialog after accepted submission", body: { code: 200, data: [] }, submitted: true, failed: [], stuckDialog: true },
    { scenario: "stuck dialog and missing response after submission", submitted: true, failed: [], stuckDialog: true },
    { scenario: "stuck dialog preserves server rejection", body: { code: 400, message: "库存不足" }, submitted: false, failed: ["GSU1AE41M001DF6"], stuckDialog: true },
    { scenario: "server rejection", body: { code: 400, message: "库存不足" }, submitted: false, failed: ["GSU1AE41M001DF6"] },
    { scenario: "partial success", body: { code: 200, data: [{ id: 2, note: "库存不足" }] }, submitted: true, failed: ["GSU1AE41M001DF7"], partial: true },
    { scenario: "unexpected error ID", body: { code: 200, data: [{ id: 99 }] }, submitted: false, failed: ["GSU1AE41M001DF6"] },
    { scenario: "unconfirmed older order", submitted: false, failed: ["GSU1AE41M001DF6"], earlier: false },
    { scenario: "confirmed older order", submitted: false, failed: [], earlier: true },
    { scenario: "unexpected selection", submitted: false, failed: [], mismatched: true },
    { scenario: "21 orders selected together", body: { code: 200, data: [] }, submitted: true, failed: [], batch: true },
    { scenario: "21 orders selected after the table updates", body: { code: 200, data: [] }, submitted: true, failed: [], batch: true, delayedSelection: true },
    { scenario: "unexpected order after selecting all", submitted: false, failed: [], batch: true, mismatched: true },
  ])("checks ShopMell fulfillment per order for $scenario", async ({ scenario, body, submitted, failed, partial, earlier, mismatched, batch, delayedSelection, stuckDialog, startedRequest }) => {
    const firstOrder = "GSU1AE41M001DF6";
    const secondOrder = "GSU1AE41M001DF7";
    const orderNos = batch ? Array.from({ length: 21 }, (_, index) => `GSU12345${index.toString().padStart(2, "0")}`)
      : partial ? [firstOrder, secondOrder] : [firstOrder];
    const submittedOrders = submitted ? (batch ? orderNos : [firstOrder]) : [];
    const orders = orderNos.map((orderNo, index) => ({
      orderNo,
      id: String(index + 1),
      selectable: earlier === undefined,
      submittedOnline: earlier === true,
    }));
    const selectedIds: string[] = [];
    const submitRequest = {
      method: () => "POST",
      url: () => "https://erp.shopmell.com/api/erp/dealer/order/online/submit",
      failure: () => startedRequest ? { errorText: "net::ERR_CONNECTION_RESET" } : null,
    };
    const response = {
      request: () => submitRequest,
      url: submitRequest.url,
      ok: () => true,
      json: async () => body,
    };
    const orderSearches: string[] = [];
    let query = "";
    const waitForResponse = vi.fn(async (matches: (candidate: unknown) => boolean) => {
      const searchResponse = {
        request: () => ({ method: () => "POST", url: () => "https://api.shopmell.com/erp/dealer/order/page", postData: () => query }),
        url: () => "https://api.shopmell.com/erp/dealer/order/page",
        ok: () => true, finished: async () => null, json: async () => ({ code: 200 }),
      };
      if (matches(searchResponse)) return searchResponse;
      if (!body || !matches(response)) throw new Error("timeout");
      return response;
    });
    let allOrdersTabOpen = false;
    let selectionPending = false;
    const checkboxClick = vi.fn(async (id: string) => { selectedIds.push(mismatched ? "99" : id); });
    const selectAllClick = vi.fn(async () => {
      if (delayedSelection) selectionPending = true;
      else selectedIds.push(...orders.map(({ id }) => id));
      if (mismatched) selectedIds.push("99");
    });
    const fulfillClick = vi.fn(async () => undefined);
    const confirmPrimaryClick = vi.fn(async () => undefined);
    const waitFor = vi.fn(async () => undefined);
    const reload = vi.fn(async () => undefined);
    const isVisibleTrue = vi.fn(async () => true);
    const isVisibleFalse = vi.fn(async () => false);

    const confirmBox = {
      waitFor: async ({ state }: { state: string }) => {
        if (stuckDialog && state === "hidden") throw new Error("confirmation remained visible");
      },
      getByRole: vi.fn(() => ({ waitFor, evaluate: async () => {
        await confirmPrimaryClick();
        return true;
      } })),
    };

    const page = {
      url: vi.fn(() => "https://erp.shopmell.com/#/orders/list/orders"),
      isClosed: vi.fn(() => false),
      bringToFront: vi.fn(async () => undefined),
      goto: vi.fn(async () => undefined),
      reload,
      waitForTimeout: vi.fn(async () => undefined),
      evaluate: vi.fn(async (_read: unknown, targets: string[]) => {
        const currentSelection = [...selectedIds];
        if (selectionPending) {
          selectionPending = false;
          selectedIds.push(...orders.map(({ id }) => id));
        }
        return {
          orders: orders.filter((order) => targets.includes(order.orderNo)).map((order) => ({
            ...order,
            submittedOnline: allOrdersTabOpen && (earlier === true || submittedOrders.includes(order.orderNo)),
          })),
          selectedIds: currentSelection,
          canSelectAll: Boolean(batch),
          hasNextPage: false,
        };
      }),
      waitForResponse,
      waitForRequest: async (matches: (candidate: typeof submitRequest) => boolean) => {
        if ((!body && !startedRequest) || !matches(submitRequest)) throw new Error("timeout");
        return submitRequest;
      },
      getByText: vi.fn(() => ({ first: () => ({ waitFor }) })),
      getByRole: vi.fn((_role: string, opts: { name: string | RegExp }) => {
        if (opts.name === "线上履行") {
          return { first: () => ({ click: fulfillClick, waitFor }) };
        }
        if (scenario === "clear button detaches during status lookup" && opts.name instanceof RegExp && opts.name.test("清空")) {
          return { first: () => ({ isVisible: async () => allOrdersTabOpen, click: async () => { throw new Error("element not found in DOM"); } }) };
        }
        return { first: () => ({ isVisible: isVisibleFalse }) };
      }),
      locator: vi.fn((selector: string) => {
        if (selector === ".orderToolbar__actions") return { getByRole: () => ({ click: fulfillClick, waitFor }) };
        if (selector === "[data-logistics-fulfill-select-all]:visible") {
          return { locator: () => ({ isChecked: isVisibleFalse }), click: selectAllClick };
        }
        if (selector === "a") {
          return {
            filter: ({ hasText }: { hasText: RegExp }) => ({
              first: () => ({ click: async () => { allOrdersTabOpen = hasText.test("全部"); } }),
            }),
          };
        }
        if (selector.startsWith("[data-logistics-fulfill-order=")) {
          const id = selector.includes(firstOrder) ? "1" : "2";
          return { first: () => ({
            locator: () => ({ isChecked: isVisibleFalse }),
            click: () => checkboxClick(id),
          }) };
        }
        if (selector === ".el-message-box:visible") {
          return { filter: () => ({ first: () => confirmBox }) };
        }
        if (selector.includes("订单号")) {
          return {
            first: () => ({
              isVisible: isVisibleTrue,
              evaluate: vi.fn(async (_fn: unknown, value: string) => { query = value; }),
              press: vi.fn(async () => { orderSearches.push(query); }),
            }),
          };
        }
        return { first: () => ({ isVisible: isVisibleFalse, waitFor, innerText: vi.fn(async () => "") }) };
      }),
    } as unknown as Page;

    const automation = createBrowserLogisticsAutomation(singlePageBoundary(page));
    if (mismatched) {
      await expect(automation.onlineFulfillShopmellOrders!({ orderNos })).rejects.toThrow("实际勾选的订单");
      expect(fulfillClick).not.toHaveBeenCalled();
      expect(confirmPrimaryClick).not.toHaveBeenCalled();
      return;
    }

    const result = await automation.onlineFulfillShopmellOrders!({ orderNos });
    expect(confirmPrimaryClick).toHaveBeenCalledTimes(earlier === undefined ? 1 : 0);
    expect(checkboxClick).toHaveBeenCalledTimes(earlier === undefined && !batch ? orderNos.length : 0);
    expect(selectAllClick).toHaveBeenCalledTimes(batch ? 1 : 0);
    expect(reload).toHaveBeenCalledTimes(stuckDialog ? 1 : 0);
    if (batch) expect(orderSearches).toEqual([orderNos.join(" "), orderNos.join(" ")]);
    expect(result.fulfilledOrderNos).toEqual(submittedOrders);
    expect(result.alreadyFulfilledOrderNos).toEqual(earlier === true ? [firstOrder] : []);
    expect(result.failedItems.map((item) => item.orderNo)).toEqual(failed);
    if (partial) expect(result.failedItems[0]?.detail).toBe("库存不足");
    if (stuckDialog && !submitted) expect(result.failedItems[0]?.detail).toContain("库存不足");
    if (startedRequest) expect(result.failedItems[0]?.detail).toContain("net::ERR_CONNECTION_RESET");
    if (scenario === "no response") expect(result.failedItems[0]?.detail).toContain("未发出");
  });

  test("deduplicates same-batch shared-PO waybills and treats matching tracking row as already synced", async () => {
    const editClick = vi.fn(async () => undefined);
    const confirmClick = vi.fn(async () => undefined);
    const searchEvaluate = vi.fn<(fn: unknown, value: string) => Promise<void>>(async () => undefined);
    const waitFor = vi.fn(async () => undefined);
    const isVisibleTrue = vi.fn(async () => true);
    const isVisibleFalse = vi.fn(async () => false);

    const waybillDialog = {
      waitFor,
      getByRole: vi.fn(() => ({ first: () => ({ click: confirmClick }) })),
      locator: vi.fn((selector: string) => {
        if (selector === ".el-select input") return { first: () => ({ isVisible: isVisibleFalse }) };
        if (selector === ".el-form-item") {
          return {
            filter: () => ({
              first: () => ({
                count: vi.fn(async () => 1),
                locator: () => ({
                  first: () => ({ isVisible: isVisibleTrue, evaluate: vi.fn(async () => undefined) }),
                }),
              }),
            }),
          };
        }
        return { first: () => ({ isVisible: isVisibleFalse }) };
      }),
    };

    const page = {
      url: vi.fn(() => "https://erp.shopmell.com/#/wms/put-in"),
      isClosed: vi.fn(() => false),
      bringToFront: vi.fn(async () => undefined),
      goto: vi.fn(async () => undefined),
      waitForTimeout: vi.fn(async () => undefined),
      waitForFunction: vi.fn(async () => undefined),
      evaluate: vi.fn(async (_fn: unknown, keyword: string) => {
        if (keyword === "3317046061274001095") {
          return [{ index: 0, planNo: "SPF261208234262", text: "SPF261208234262 承运商: xxx 运单号: 3317046061274001095" }];
        }
        if (keyword === "435477394985593") {
          return [{ index: 0, planNo: "SPF261207349974", text: "SPF261207349974 承运商: 韵达快递 运单号: 435477394985593" }];
        }
        return [];
      }),
      getByText: vi.fn(() => ({ first: () => ({ waitFor, click: vi.fn(async () => undefined) }) })),
      getByRole: vi.fn((_role: string, opts: { name: string | RegExp }) => {
        if (String(opts.name).includes("搜索")) return { first: () => ({ isVisible: isVisibleTrue, click: vi.fn(async () => undefined) }) };
        return { first: () => ({ isVisible: isVisibleFalse }) };
      }),
      locator: vi.fn((selector: string) => {
        if (selector === ".input-with-select .el-input-group__prepend .el-select input") {
          return {
            first: () => ({
              isVisible: isVisibleTrue,
              inputValue: vi.fn(async () => "运单号"),
              click: vi.fn(async () => undefined),
            }),
          };
        }
        if (selector.includes("多个以空格隔开")) {
          return { first: () => ({ isVisible: isVisibleTrue, evaluate: searchEvaluate, press: vi.fn(async () => undefined) }) };
        }
        if (selector === "tbody tr") {
          return {
            nth: () => ({
              getByRole: () => ({ first: () => ({ isVisible: isVisibleTrue, click: editClick }) }),
              getByText: () => ({ first: () => ({ isVisible: isVisibleFalse, click: editClick }) }),
            }),
          };
        }
        if (selector === ".el-dialog, [role=dialog]") {
          return {
            filter: () => ({
              count: vi.fn(async () => 1),
              nth: () => ({ isVisible: isVisibleTrue, ...waybillDialog }),
              last: () => waybillDialog,
            }),
          };
        }
        return { first: () => ({ isVisible: isVisibleFalse, innerText: vi.fn(async () => "") }) };
      }),
    } as unknown as Page;

    const automation = createBrowserLogisticsAutomation(singlePageBoundary(page));
    const results = await automation.syncShopmellWaybills!([
      {
        orderNo: "GSU1AD089000HP5",
        purchaseOrderNo: "3317046061274001095",
        previousTracking: "3317046061274001095",
        carrier: "韵达快递",
        tracking: "435477406611908",
      },
      {
        orderNo: "GSU1AD44B000QVE",
        purchaseOrderNo: "3317046061274001095",
        previousTracking: "3317046061274001095",
        carrier: "韵达快递",
        tracking: "435477406611908",
      },
      {
        orderNo: "GSU1AD25U002QST",
        purchaseOrderNo: "3317225988259010277",
        previousTracking: "3317225988259010277",
        carrier: "韵达快递",
        tracking: "435477394985593",
      },
    ]);

    expect(editClick).toHaveBeenCalledTimes(1);
    expect(confirmClick).toHaveBeenCalledTimes(1);
    expect(results).toEqual([
      {
        orderNo: "GSU1AD089000HP5",
        planNo: "SPF261208234262",
        status: "synced",
        detail: "已回写 ShopMell（SPF261208234262）：韵达快递 435477406611908",
      },
      {
        orderNo: "GSU1AD44B000QVE",
        planNo: "SPF261208234262",
        status: "synced",
        detail: "已回写 ShopMell（SPF261208234262）：韵达快递 435477406611908",
      },
      {
        orderNo: "GSU1AD25U002QST",
        planNo: "SPF261207349974",
        status: "synced",
        detail: "已回写 ShopMell（SPF261207349974）：韵达快递 435477394985593",
      },
    ]);
  });
});

function singlePageBoundary(page: Page): BrowserContextBoundary {
  const context = {
    pages: vi.fn(() => [page]),
    newPage: vi.fn(async () => page),
    close: vi.fn(async () => undefined),
  } as unknown as BrowserContext;
  return { open: vi.fn(async () => context) };
}

function createFakePage(options: {
  url: string | (() => string);
  onGoto?: (target: string) => Promise<void>;
  hasSelector?: (selector: string) => boolean;
  hasText?: (matcher: string | RegExp) => boolean;
  isClosed?: () => boolean;
  onPoll?: () => void;
}): Page {
  const readUrl = () => {
    options.onPoll?.();
    return typeof options.url === "function" ? options.url() : options.url;
  };
  return {
    url: vi.fn(readUrl),
    isClosed: vi.fn(() => options.isClosed?.() ?? false),
    bringToFront: vi.fn(async () => undefined),
    goto: vi.fn(async (target: string) => {
      await options.onGoto?.(target);
    }),
    locator: vi.fn((selector: string) => ({
      count: vi.fn(async () => (options.hasSelector?.(selector) ? 1 : 0)),
      first: () => ({
        isVisible: vi.fn(async () => false),
      }),
    })),
    getByText: vi.fn((matcher: string | RegExp) => ({
      first: () => ({
        count: vi.fn(async () => (options.hasText?.(matcher) ? 1 : 0)),
        isVisible: vi.fn(async () => false),
      }),
    })),
  } as unknown as Page;
}
