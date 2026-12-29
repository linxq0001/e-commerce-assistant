import { describe, expect, test, vi } from "vitest";
import type { SchemaDatabase } from "../../../src/db/schema-db.js";
import { createInProcessSelectionPricingPort } from "../../../src/modules/selection/ports.js";

describe("createInProcessSelectionPricingPort", () => {
  test("backfills missing sourceProductId from collection source_products by productCode", async () => {
    const selectionDb = {
      query: vi.fn(async () => [
        {
          selectionId: "sel-1",
          productCode: "976133698596",
          sourceProductId: null,
          category: "women_shoes",
          decision: "selected",
          supplierPriceCny: 35,
          shippingCostCny: 6,
          weightKg: 0.65,
        },
        {
          selectionId: "sel-2",
          productCode: "861229452749",
          sourceProductId: "explicit-source-id",
          category: "women_shoes",
          decision: "selected",
          supplierPriceCny: 40,
          shippingCostCny: 5,
          weightKg: 0.7,
        },
      ]),
    } as unknown as SchemaDatabase;

    const collectionDb = {
      query: vi.fn(async () => [
        {
          platformProductId: "976133698596",
          sourceProductId: "5042e0d5-d796-41a9-af6e-096c58e7f96e",
        },
      ]),
    } as unknown as SchemaDatabase;

    const port = createInProcessSelectionPricingPort({ selectionDb, collectionDb });
    const items = await port.listSelectionPricing();

    expect(items).toEqual([
      expect.objectContaining({
        selectionId: "sel-1",
        productCode: "976133698596",
        sourceProductId: "5042e0d5-d796-41a9-af6e-096c58e7f96e",
      }),
      expect.objectContaining({
        selectionId: "sel-2",
        productCode: "861229452749",
        sourceProductId: "explicit-source-id",
      }),
    ]);
    expect(collectionDb.query).toHaveBeenCalledTimes(1);
    expect(collectionDb.query).toHaveBeenCalledWith(
      expect.stringContaining("FROM source_products"),
      [["976133698596"]],
    );
  });
});
