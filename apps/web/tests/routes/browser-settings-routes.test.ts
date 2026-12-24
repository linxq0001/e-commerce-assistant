import { beforeEach, describe, expect, test, vi } from "vitest";

const storeServiceFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/store-service-client", () => ({ storeServiceFetch }));

import { POST as switchProvider } from "../../src/app/api/settings/browser-provider/route.js";
import { POST as bindStore } from "../../src/app/api/publishing/stores/[storeId]/browser-binding/route.js";
import { POST as saveStoreProxy } from "../../src/app/api/publishing/stores/[storeId]/proxy/route.js";
import { POST as cancelRecovery } from "../../src/app/api/publishing/stores/[storeId]/cancel-recovery/route.js";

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

    const cancelled = await cancelRecovery(
      new Request("http://web.local/api/publishing/stores/store-1/cancel-recovery?returnTo=/stores", { method: "POST" }),
      { params: Promise.resolve({ storeId: "store-1" }) },
    );
    expect(cancelled.status).toBe(303);
    expect(decodeURIComponent(cancelled.headers.get("location")!)).toContain("已取消等待店铺登录");
    expect(storeServiceFetch).toHaveBeenLastCalledWith("/v1/stores/store-1/connection-recovery", { method: "DELETE" });

    storeServiceFetch.mockResolvedValueOnce(new Response(JSON.stringify({
      code: "store_proxy_already_bound",
      detail: "This proxy is already assigned to another store.",
    }), { status: 409, headers: { "content-type": "application/json" } }));
    const duplicateProxy = await saveStoreProxy(formRequest("http://web.local/api/publishing/stores/store-1/proxy", {
      proxyUrl: "http://127.0.0.1:7901",
    }), { params: Promise.resolve({ storeId: "store-1" }) });
    const location = decodeURIComponent(duplicateProxy.headers.get("location")!.replaceAll("+", " "));
    expect(location).toContain("已被其他店铺占用");
    expect(location).not.toContain("This proxy is already assigned");
  });

  test("redirects with a relative path when invoked behind a localhost upstream origin", async () => {
    storeServiceFetch.mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const response = await switchProvider(formRequest("http://localhost:3005/api/settings/browser-provider", {
      activeProvider: "ziniao",
    }));
    expect(response.status).toBe(303);
    const location = response.headers.get("location") ?? "";
    expect(decodeURIComponent(location)).toMatch(/^\/settings\?success=/);
    expect(location).not.toContain("localhost:3005");
  });
});

function formRequest(url: string, values: Record<string, string>) {
  const form = new FormData();
  for (const [key, value] of Object.entries(values)) form.set(key, value);
  return new Request(url, { method: "POST", body: form });
}
