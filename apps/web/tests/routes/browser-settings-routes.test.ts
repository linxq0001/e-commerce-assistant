import { beforeEach, describe, expect, test, vi } from "vitest";

const storeServiceFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/store-service-client", () => ({ storeServiceFetch }));

import { POST as switchProvider } from "../../src/app/api/settings/browser-provider/route.js";
import { POST as bindStore } from "../../src/app/api/publishing/stores/[storeId]/browser-binding/route.js";
import { POST as saveStoreProxy } from "../../src/app/api/publishing/stores/[storeId]/proxy/route.js";

beforeEach(() => storeServiceFetch.mockReset());

describe("browser setting web routes", () => {
  test("forwards explicit provider changes and Ziniao bindings through the server", async () => {
    storeServiceFetch.mockResolvedValue(new Response("{}", { status: 200 }));
    await switchProvider(formRequest("http://web.local/api/settings/browser-provider", {
      activeProvider: "ziniao",
    }));
    expect(storeServiceFetch).toHaveBeenLastCalledWith("/v1/browser-settings", expect.objectContaining({
      method: "PUT", body: JSON.stringify({ activeProvider: "ziniao" }),
    }));

    await bindStore(formRequest("http://web.local/api/publishing/stores/store-1/browser-binding", {
      externalStoreId: "zn-1",
    }), { params: Promise.resolve({ storeId: "store-1" }) });
    expect(storeServiceFetch).toHaveBeenLastCalledWith(
      "/v1/stores/store-1/browser-bindings/ziniao",
      expect.objectContaining({ method: "PUT", body: JSON.stringify({ externalStoreId: "zn-1" }) }),
    );

    await saveStoreProxy(formRequest("http://web.local/api/publishing/stores/store-1/proxy", {
      proxyUrl: "http://127.0.0.1:7901",
    }), { params: Promise.resolve({ storeId: "store-1" }) });
    expect(storeServiceFetch).toHaveBeenLastCalledWith(
      "/v1/stores/store-1/proxy",
      expect.objectContaining({ method: "PUT", body: JSON.stringify({ proxyUrl: "http://127.0.0.1:7901" }) }),
    );
  });
});

function formRequest(url: string, values: Record<string, string>) {
  const form = new FormData();
  for (const [key, value] of Object.entries(values)) form.set(key, value);
  return new Request(url, { method: "POST", body: form });
}
