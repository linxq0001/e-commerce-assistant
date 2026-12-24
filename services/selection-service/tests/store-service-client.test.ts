import { afterEach, describe, expect, test, vi } from "vitest";
import { createStoreServiceClient } from "../src/store-service-client.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("selection-service store client routing", () => {
  test("listStores uses openApiBaseUrl with X-Internal-Token while market analysis stays on local baseUrl", async () => {
    const calls: Array<{ url: string; internalToken: string | null }> = [];
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({ url: String(input), internalToken: headers.get("x-internal-token") });
      if (String(input).endsWith("/v1/stores")) {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ popular: [], fastGrowing: [] }), { status: 200 });
    }) as typeof fetch;

    const client = createStoreServiceClient({
      baseUrl: "http://local-store:4104",
      openApiBaseUrl: "http://cloud-store:4104",
      token: "svc-tok",
      internalToken: "int-tok",
    });

    await client.listStores?.();
    await client.fetchSheinMarketKeywords("store-1");
    await client.fetchSheinTrendingProducts?.("store-1");

    expect(calls).toEqual([
      { url: "http://cloud-store:4104/v1/stores", internalToken: "int-tok" },
      { url: "http://local-store:4104/v1/stores/store-1/market-analysis/keywords", internalToken: "int-tok" },
      { url: "http://local-store:4104/v1/stores/store-1/market-analysis/trending-products", internalToken: "int-tok" },
    ]);
  });
});
