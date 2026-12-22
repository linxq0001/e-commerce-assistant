import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { SelectionRadarWorkbench } from "../../src/components/selection-radar/selection-radar-workbench.js";
import type { ManagedStore } from "../../src/lib/store-service-client.js";

function makeStore(overrides: Partial<ManagedStore> = {}): ManagedStore {
  return {
    storeId: "store-1",
    name: "鞋06",
    platform: "shein-us-marketplace",
    platformStoreId: "1001",
    connectionStatus: "connected",
    proxyUrl: null,
    createdAt: "2026-12-18T00:00:00.000Z",
    ...overrides,
  };
}

describe("SelectionRadarWorkbench", () => {
  test("renders without requiring manual store ID text input", () => {
    const html = renderToStaticMarkup(
      <SelectionRadarWorkbench
        stores={[
          makeStore({ storeId: "store-disconnected", name: "鞋05", connectionStatus: "needs_login" }),
          makeStore({ storeId: "store-connected", name: "鞋06", connectionStatus: "connected" }),
        ]}
      />,
    );

    expect(html).toContain("智能选品工作台");
    expect(html).not.toContain("店铺 ID（可选）");
  });
});
