import { describe, expect, it, vi } from "vitest";
import type { BrowserContext } from "playwright-core";
import {
  clickBindDialogControl,
  confirmShopmellBinding,
  createBrowserLogisticsAutomation,
} from "../../src/logistics/browser-automation.js";

describe("ShopMell binding confirmation", () => {
  it("activates the button directly once even when scrolling shifts the dialog", () => {
    const click = vi.fn();
    const selected = { getAttribute: () => "pink_41" };
    const dialog = { querySelector: () => selected };
    const button = { click, closest: () => dialog } as unknown as HTMLButtonElement;

    confirmShopmellBinding(button, "pink_41");
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("does not submit if another SKU is selected", () => {
    const click = vi.fn();
    const selected = { getAttribute: () => "black_41" };
    const dialog = { querySelector: () => selected };
    const button = { click, closest: () => dialog } as unknown as HTMLButtonElement;

    expect(() => confirmShopmellBinding(button, "pink_41")).toThrow("pink_41");
    expect(click).not.toHaveBeenCalled();
  });

  it("clicks bind dialog controls directly via DOM evaluate to avoid stability check failures", async () => {
    const domClick = vi.fn();
    const locatorClick = vi.fn();
    const waitFor = vi.fn().mockResolvedValue(undefined);
    const control = {
      waitFor,
      click: locatorClick,
      evaluate: (fn: (el: object, label: string) => void, label: string) => fn({
        isConnected: true,
        getClientRects: () => [1],
        matches: () => false,
        click: domClick,
      }, label),
    } as unknown as Parameters<typeof clickBindDialogControl>[0];

    await clickBindDialogControl(control, "搜索");
    expect(waitFor).toHaveBeenCalledWith({ state: "visible", timeout: 4_000 });
    expect(domClick).toHaveBeenCalledTimes(1);
    expect(locatorClick).not.toHaveBeenCalled();
  });

  it("throws a clear error without clicking when a bind dialog control is detached or disabled", async () => {
    const domClick = vi.fn();
    const detachedControl = {
      waitFor: vi.fn().mockResolvedValue(undefined),
      evaluate: (fn: (el: object, label: string) => void, label: string) => fn({
        isConnected: false,
        getClientRects: () => [1],
        matches: () => false,
        click: domClick,
      }, label),
    } as unknown as Parameters<typeof clickBindDialogControl>[0];
    const disabledControl = {
      waitFor: vi.fn().mockResolvedValue(undefined),
      evaluate: (fn: (el: object, label: string) => void, label: string) => fn({
        isConnected: true,
        getClientRects: () => [1],
        matches: () => true,
        click: domClick,
      }, label),
    } as unknown as Parameters<typeof clickBindDialogControl>[0];

    await expect(clickBindDialogControl(detachedControl, "搜索")).rejects.toThrow("搜索");
    await expect(clickBindDialogControl(disabledControl, "搜索类型")).rejects.toThrow("搜索类型");
    expect(domClick).not.toHaveBeenCalled();
  });
});

it("isolates stale waybill rows, reports progress and never edits ambiguous plans", async () => {
  const click = vi.fn();
  const tab = {
    waitFor: vi.fn(),
    evaluate: (fn: (el: object) => void) => fn({
      isConnected: true, getClientRects: () => [1], matches: () => false, click,
    }),
  };
  const hidden = { isVisible: async () => false };
  const page = {
    goto: vi.fn(), isClosed: () => false, waitForTimeout: vi.fn(),
    getByText: () => ({ first: () => tab }),
    locator: () => ({ first: () => hidden, filter: () => ({ last: () => hidden }) }),
    evaluate: vi.fn()
      .mockRejectedValueOnce(new Error("Element lost after scrolling into view"))
      .mockResolvedValueOnce([{ planNo: "SPF1" }, { planNo: "SPF2" }])
      .mockResolvedValueOnce([{ planNo: "SPF3", text: "SPF3 韵达快递 123" }]),
  };
  const automation = createBrowserLogisticsAutomation({
    open: async () => ({ pages: () => [page], close: async () => {} }) as unknown as BrowserContext,
  }, { shopmellBindVisible: false });
  const progress = vi.fn();
  const results = await automation.syncShopmellWaybills!(
    ["A", "B", "C"].map((orderNo) => ({ orderNo, carrier: "韵达快递", tracking: "123" })), progress,
  );
  expect(click).toHaveBeenCalledOnce();
  expect(progress.mock.calls).toEqual([[0], [1], [2]]);
  expect(results.map((item) => item.status)).toEqual(["failed", "ambiguous", "synced"]);
  expect(page.evaluate).toHaveBeenCalledTimes(3);
});
