import { beforeEach, describe, expect, test, vi } from "vitest";

const selectionServiceFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/selection-service-client", () => ({ selectionServiceFetch }));

import { loadSelectedSupplierProductIds } from "../../src/lib/product-selection-service-client.js";

beforeEach(() => {
  selectionServiceFetch.mockReset();
});

describe("selected supplier product lookups", () => {
  test("reads the saved supplier product IDs without loading whole selection records", async () => {
    selectionServiceFetch.mockResolvedValue(Response.json({ productIds: ["1001", "manual-style-9"] }));

    await expect(loadSelectedSupplierProductIds()).resolves.toEqual(["1001", "manual-style-9"]);
    expect(selectionServiceFetch).toHaveBeenCalledWith("/v1/selected-supplier-product-ids");
  });

  test("returns nothing when the selection service is unavailable", async () => {
    selectionServiceFetch.mockRejectedValue(new Error("offline"));

    await expect(loadSelectedSupplierProductIds()).resolves.toEqual([]);
  });
});
