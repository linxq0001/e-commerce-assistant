import { afterEach, describe, expect, test, vi } from "vitest";
import { createSelectionPricingClient } from "../src/selection-pricing.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("selection pricing client", () => {
  test("loads multiple pages over a connection taking more than ten seconds", async () => {
    vi.useFakeTimers();
    vi.spyOn(AbortSignal, "timeout").mockImplementation((duration) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), duration);
      return controller.signal;
    });
    const item = { selectionId: "selection", input: { productCode: "SKU" } };
    let requests = 0;
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => {
        requests++;
        resolve(new Response(JSON.stringify({ items: requests < 3 ? Array(200).fill(item) : [] }), { status: 200 }));
      }, 4_000);
      init.signal?.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("timed out")); });
    })));
    const result = createSelectionPricingClient({ baseUrl: "http://selection", token: "token" }).listSelectionPricing();
    const assertion = expect(result).resolves.toHaveLength(400);
    await vi.advanceTimersByTimeAsync(12_000);
    await assertion;
  });
});
