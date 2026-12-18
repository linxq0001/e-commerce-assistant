import { expect, test, vi } from "vitest";
import { createStoreCommerceClient } from "../src/store-commerce-client.js";

test("订单与退货同步仅在 API 可用时忽略浏览器恢复状态", async () => {
  const store = { name: "店铺", connectionStatus: "disconnected", connectionRecovery: {} };
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ items: [
    { ...store, storeId: "api", openApiReady: true },
    { ...store, storeId: "browser", openApiReady: false },
  ] }));
  try {
    const client = createStoreCommerceClient({ baseUrl: "http://store.test", token: "test" });
    expect(await client.listStores()).toMatchObject([
      { storeId: "api", connectionStatus: "connected", connectionRecoveryActive: false },
      { storeId: "browser", connectionStatus: "disconnected", connectionRecoveryActive: true },
    ]);
  } finally {
    fetchSpy.mockRestore();
  }
});
