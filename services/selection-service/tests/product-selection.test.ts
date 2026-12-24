import { openAsyncServiceDatabase, type AsyncServiceDatabase } from "@commerce/service-runtime";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  createForwarder,
  readForwarderDirectory,
  seedForwarderQuote,
  updateForwarder,
  type ForwarderRecord,
} from "../src/forwarders.js";
import { setPrimaryForwarderAndSelections, updateForwarderAndSelections } from "../src/forwarder-changes.js";
import {
  LEGACY_PRESET_65_10_PLAN_NAME,
  PRESET_65_10_COST_PLUS_MIGRATION_SEED_KEY,
  PRESET_65_10_DISCOUNT_RATE,
  PRESET_65_10_GROSS_MARGIN,
  PRESET_65_10_PLAN_NAME,
  PRESET_65_10_PLAN_SEED_KEY,
  PRESET_65_10_PROFIT_RATE,
  PRESET_65_10_RENAME_SEED_KEY,
  PRESET_75_10_DISCOUNT_RATE,
  PRESET_75_10_PLAN_NAME,
  PRESET_75_10_PLAN_SEED_KEY,
  PRESET_75_10_PROFIT_RATE,
  calculateQuoteUsdForProfitRate,
  calculateQuoteUsdForTargetMargin,
} from "../src/product-selection-pricing-plans.js";
import {
  changeProductSelectionPricingPlans,
  evaluateWithForwarder,
  evaluateProductSelection,
  getProductSelection,
  listProductSelections,
  listSelectedSupplierProductIds,
  migrateProductSelections,
  saveSelectedProduct,
  startProductSelectionCollection,
  updateProductSelectionBackupLinks,
  updateSelectedProduct,
} from "../src/product-selection.js";
import type { ProductSelectionEvaluation } from "../src/product-selection.js";
import type { CollectionServiceClient } from "../src/collection-service-client.js";

const databases: AsyncServiceDatabase[] = [];

afterEach(async () => {
  for (const database of databases.splice(0)) await database.close();
});

describe("product selection service", () => {
  test("uses an 80% original product discount without applying the marketing discount", () => {
    const apparel = evaluateProductSelection(input({ category: "women_apparel" }));
    const shoes = evaluateProductSelection(input({ category: "women_shoes" }));

    expect(apparel.parameters.discountRate).toBe(0.8);
    expect(apparel.parameters.effectiveDiscountRate).toBe(1);
    expect(apparel.parameters.marketingDiscountRate).toBe(0.5);
    expect(apparel.calculations.suggestedListPriceCny).toBe(250);
    expect(shoes.parameters.discountRate).toBe(0.8);
    expect(shoes.calculations.suggestedListPriceCny).toBe(250);
  });

  test("defaults product code to the 1688 product id and evaluates margin", () => {
    const evaluation = evaluateProductSelection(input({ competitorPriceUsd: 28 }));
    expect(evaluation.input.productCode).toBe("1001");
    expect(evaluation.calculations).toMatchObject({
      competitorShippingSubsidyCny: 21,
      totalCostCny: 120,
      targetRevenueCny: 200,
      targetProductRevenueCny: 200,
      suggestedListPriceCny: 250,
      suggestedSalePriceUsd: 37.878788,
      competitorMargin: 0.41691,
    });
    expect(evaluation.parameters).toMatchObject({ discountRate: 0.8, effectiveDiscountRate: 1, marketingDiscountRate: 0.5 });
    expect(evaluation.recommendation).toEqual({ recommended: true, failedChecks: [] });

    const subsidized = evaluateProductSelection(input({ supplierPriceCny: 1, weightKg: 0.05 }));
    expect(subsidized.calculations.targetShippingSubsidyCny).toBe(21);
    expect(subsidized.calculations.targetProductRevenueCny).toBeCloseTo(
      subsidized.calculations.targetRevenueCny - subsidized.calculations.targetShippingSubsidyCny,
      5,
    );
    expect(subsidized.calculations.suggestedListPriceCny).toBeCloseTo(
      subsidized.calculations.targetProductRevenueCny / subsidized.parameters.discountRate,
      5,
    );
    expect(subsidized.calculations.suggestedSalePriceUsd).toBeCloseTo(
      subsidized.calculations.suggestedListPriceCny / subsidized.parameters.exchangeRateCnyPerUsd,
      5,
    );
    expect(subsidized.calculations.unsubsidizedSuggestedSalePriceUsd).toBeCloseTo(
      subsidized.calculations.targetRevenueCny
        / subsidized.parameters.discountRate
        / subsidized.parameters.effectiveDiscountRate
        / subsidized.parameters.exchangeRateCnyPerUsd,
      5,
    );
    expect(subsidized.calculations.unsubsidizedSuggestedSalePriceUsd)
      .toBeGreaterThan(subsidized.calculations.suggestedSalePriceUsd);
  });

  test("prices a PP size to break even with ordinary freight", () => {
    const evaluation = evaluateProductSelection(input({ category: "women_shoes" }));

    expect(evaluation.parameters.ppCodeInternationalFreightCnyPerKg).toBe(72);
    expect(evaluation.calculations).toMatchObject({
      ppCodeTotalCostCny: 108.6,
      ppCodeShippingSubsidyCny: 21,
      ppCodeBreakEvenPriceUsd: 26.55,
      ppCodeHalfPriceUsd: 18.94,
      ppCodeHalfPriceRevenueCny: 83.502,
      ppCodeHalfPriceProfitCny: -25.098,
      ppCodePriceUsd: 26.55,
    });

    const ppCodeRevenueCny = evaluation.calculations.ppCodeBreakEvenPriceUsd
      * evaluation.parameters.exchangeRateCnyPerUsd
      * evaluation.parameters.marketingDiscountRate
      + evaluation.calculations.ppCodeShippingSubsidyCny;
    expect(ppCodeRevenueCny).toBeGreaterThanOrEqual(evaluation.calculations.ppCodeTotalCostCny);
    expect(ppCodeRevenueCny - evaluation.calculations.ppCodeTotalCostCny).toBeLessThan(0.01 * 6.6 * 0.5);
  });

  test("calculates the PP break-even price from the ordinary-logistics cost without repeating the original discount", () => {
    const evaluation = evaluateProductSelection(input({
      category: "women_shoes",
      supplierPriceCny: 35,
      weightKg: 0.5,
    }));

    expect(evaluation.calculations.suggestedSalePriceUsd).toBe(43.244949);
    expect(evaluation.calculations.ppCodeTotalCostCny).toBe(118);
    expect(evaluation.calculations.ppCodeHalfPriceUsd).toBe(21.62);
    expect(evaluation.calculations.ppCodeBreakEvenPriceUsd).toBe(29.4);
    expect(evaluation.calculations.ppCodeHalfPriceProfitCny).toBe(-25.654);
    expect(evaluation.calculations.ppCodePriceUsd).toBe(29.4);
  });

  test("uses ordinary freight for the PP price shown in the product editor", () => {
    const evaluation = evaluateProductSelection(input({
      category: "women_shoes",
      supplierPriceCny: 69,
      weightKg: 1.1,
    }));

    expect(evaluation.calculations.suggestedSalePriceUsd).toBe(74.810606);
    expect(evaluation.calculations.ppCodeTotalCostCny).toBe(195.2);
    expect(evaluation.calculations.ppCodeHalfPriceUsd).toBe(37.41);
    expect(evaluation.calculations.ppCodeHalfPriceProfitCny).toBe(-50.747);
    expect(evaluation.calculations.ppCodeBreakEvenPriceUsd).toBe(59.16);
    expect(evaluation.calculations.ppCodePriceUsd).toBe(59.16);
  });

  test("only deducts target shipping subsidy below ¥150 target revenue", () => {
    const evaluation = evaluateProductSelection(input({ supplierPriceCny: 16, weightKg: 0.3 }));

    expect(evaluation.calculations.targetRevenueCny).toBe(160);
    expect(evaluation.calculations.targetShippingSubsidyCny).toBe(0);
    expect(evaluation.calculations.targetProductRevenueCny).toBe(160);
    expect(evaluation.calculations.suggestedSalePriceUsd).toBeCloseTo(30.30303, 5);
    expect(evaluation.calculations.unsubsidizedSuggestedSalePriceUsd)
      .toBeCloseTo(evaluation.calculations.suggestedSalePriceUsd, 5);
  });

  test("allows link-free previews and permits a competitor URL to be added later", async () => {
    const preview = evaluateProductSelection(input({
      productCode: "DRAFT-1",
      supplierProductUrl: "",
      competitorProductUrl: "",
    }));
    expect(preview.input).toMatchObject({
      productCode: "DRAFT-1",
      supplierProductUrl: "",
      competitorProductUrl: "",
    });

    const database = await createDatabase();
    await expect(saveSelectedProduct(database, input({
      productCode: "DRAFT-1",
      supplierProductUrl: "",
      competitorProductUrl: "",
    }), "links-required", new Date())).rejects.toThrow("1688 supplier product URL");

    const saved = await saveSelectedProduct(database, input({ competitorProductUrl: "" }), "competitor-url-later", new Date());
    expect(saved.item.input.competitorProductUrl).toBe("");
  });

  test("preserves explicit product code and searches it literally", async () => {
    const database = await createDatabase();
    await saveSelectedProduct(database, input({ productCode: "STYLE_001" }), "underscore", new Date());
    await saveSelectedProduct(database, input({ productCode: "STYLEA001" }), "letter", new Date());
    expect((await listProductSelections(database, { productCode: "style_" })).items).toHaveLength(1);
    expect((await listProductSelections(database, { productCode: "style_" })).items[0]?.input.productCode).toBe("STYLE_001");
    expect(evaluateProductSelection(input({ productCode: "STYLE-001" })).input.productCode).toBe("STYLE-001");
  });

  test("filters selected products by creation date", async () => {
    const database = await createDatabase();
    await saveSelectedProduct(database, input({ productCode: "DATE-1" }), "date-1", new Date("2026-08-27T23:30:00.000Z"));
    await saveSelectedProduct(database, input({ productCode: "DATE-2" }), "date-2", new Date("2026-08-28T01:00:00.000Z"));

    const page = await listProductSelections(database, { createdDate: "2026-08-28" });
    expect(page.page.total).toBe(1);
    expect(page.items[0]?.input.productCode).toBe("DATE-2");
  });

  test("keeps a requested page size of 200", async () => {
    const database = await createDatabase();
    await saveSelectedProduct(database, input(), "page-size", new Date());
    const page = await listProductSelections(database, { limit: 200 });
    expect(page.page.limit).toBe(200);
  });

  test("loads forwarder settings and pricing plans in batches for selection pages", async () => {
    const database = await createDatabase();
    const first = await saveSelectedProduct(database, input({ productCode: "BATCH-1" }), "batch-1", new Date());
    const second = await saveSelectedProduct(database, input({ productCode: "BATCH-2" }), "batch-2", new Date());
    const expected = await Promise.all([
      getProductSelection(database, first.item.selectionId),
      getProductSelection(database, second.item.selectionId),
    ]);
    const query = vi.spyOn(database, "query");
    const page = await listProductSelections(database, { limit: 200 });
    expect(page.items).toHaveLength(2);
    for (const item of page.items) {
      const detail = expected.find((entry) => entry?.selectionId === item.selectionId);
      expect(item.forwarderSettings).toEqual(detail?.forwarderSettings);
      expect(item.pricingPlans).toEqual(detail?.pricingPlans);
    }
    expect(query.mock.calls.filter(([sql]) => sql.includes("FROM product_selection_forwarder_settings settings"))).toHaveLength(1);
    expect(query.mock.calls.filter(([sql]) => sql.includes("FROM product_selection_pricing_plans"))).toHaveLength(1);
  });

  test("limits concurrent collection lookups when listing a large page", async () => {
    const database = await createDatabase();
    for (let index = 0; index < 12; index++) {
      const saved = await saveSelectedProduct(database, input({ productCode: `CONCURRENT-${index}` }), `concurrent-${index}`, new Date());
      await database.execute("UPDATE product_selections SET collection_batch_id = $1 WHERE selection_id = $2", [`batch-${index}`, saved.item.selectionId]);
    }
    let active = 0;
    let maximum = 0;
    const collection: CollectionServiceClient = {
      createBatch: async () => ({ batchId: "unused" }),
      getBatch: async (batchId) => {
        active++;
        maximum = Math.max(maximum, active);
        await new Promise((resolve) => setTimeout(resolve, 10));
        active--;
        return { batchId, status: "completed", items: [] };
      },
    };
    const page = await listProductSelections(database, { limit: 200 }, collection);
    expect(page.items).toHaveLength(12);
    expect(maximum).toBeLessThanOrEqual(8);
  });

  test("uses a bulk collection lookup when available", async () => {
    const database = await createDatabase();
    for (let index = 0; index < 2; index++) {
      const saved = await saveSelectedProduct(database, input({ productCode: `BULK-${index}` }), `bulk-${index}`, new Date());
      await database.execute("UPDATE product_selections SET collection_batch_id = $1 WHERE selection_id = $2", [`batch-${index}`, saved.item.selectionId]);
    }
    const getBatch = vi.fn(async () => undefined);
    const getBatches = vi.fn(async (ids: string[]) => ids.map((batchId) => ({
      batchId, status: "succeeded", items: [{ status: "succeeded", sourceProductId: `source-${batchId}` }],
    })));
    const page = await listProductSelections(database, { limit: 200 }, {
      createBatch: async () => ({ batchId: "unused" }), getBatch, getBatches,
    });
    expect(getBatches).toHaveBeenCalledOnce();
    expect(getBatch).not.toHaveBeenCalled();
    expect(page.items.map((item) => item.collection.sourceProductId)).toEqual(expect.arrayContaining(["source-batch-0", "source-batch-1"]));
  });

  test("lists the supplier product IDs of saved selections once each", async () => {
    const database = await createDatabase();
    expect(await listSelectedSupplierProductIds(database)).toEqual([]);
    await saveSelectedProduct(database, input(), "supplier-ids-1", new Date());
    await saveSelectedProduct(database, input({ supplierPriceCny: 41 }), "supplier-ids-2", new Date());
    await saveSelectedProduct(database, input({
      productCode: "MANUAL-9",
      supplierProductUrl: "https://detail.1688.com/offer/9001.html",
    }), "supplier-ids-3", new Date());

    expect(await listSelectedSupplierProductIds(database)).toEqual(["1001", "9001"]);
  });

  test("recalculates stored records with the current pricing formula", async () => {
    const database = await createDatabase();
    const saved = await saveSelectedProduct(database, input(), "recalculate", new Date());
    await database.execute(
      "UPDATE product_selections SET calculations_json = $1 WHERE selection_id = $2",
      [JSON.stringify({ suggestedSalePriceUsd: 21.058824 }), saved.item.selectionId],
    );

    await migrateProductSelections(database);

    const calculations = JSON.parse(
      ((await database.queryOne<{ calculationsJson: string }>(
        `SELECT calculations_json AS "calculationsJson" FROM product_selections WHERE selection_id = $1`,
        [saved.item.selectionId],
      ))!).calculationsJson,
    ) as { suggestedSalePriceUsd: number };
    expect(calculations.suggestedSalePriceUsd).toBe(37.878788);
  });

  test("updates marketing pricing without replacing the original evaluation", async () => {
    const database = await createDatabase();
    const saved = await saveSelectedProduct(database, input(), "editable-cost", new Date("2026-09-07T00:00:00Z"));

    const updated = await updateSelectedProduct(
      database,
      saved.item.selectionId,
      {
        supplierPriceCny: 55,
        weightKg: 0.5,
        competitorProductUrl: "https://us.shein.com/updated-example-p-3003.html",
        suggestedSalePriceUsd: 50,
        marketingDiscountRate: 0.9,
      },
      new Date("2026-09-07T01:00:00Z"),
    );

    expect(updated.input).toMatchObject({
      supplierPriceCny: 55,
      weightKg: 0.5,
      competitorProductUrl: "https://us.shein.com/product-p-3003.html",
    });
    expect(updated.calculations).toMatchObject({ internationalFreightCny: 55, totalCostCny: 157 });
    expect(updated.parameters).toMatchObject({ discountRate: 0.8, effectiveDiscountRate: 1, marketingDiscountRate: 0.5 });
    expect(updated.calculations.suggestedSalePriceUsd).toBe(49.558081);
    expect(updated.calculations.ppCodeBreakEvenPriceUsd).toBe(19.7);
    expect(updated.calculations.ppCodeHalfPriceUsd).toBe(25);
    expect(updated.calculations.ppCodeHalfPriceProfitCny).toBe(31.5);
    expect(updated.calculations.ppCodePriceUsd).toBe(25);
    expect(updated.calculations.targetProductRevenueCny).toBe(261.666667);
    expect(updated.calculations.targetGrossMargin).toBe(0.4);
    expect(updated.marketingPricing).toMatchObject({
      quoteUsd: 50,
      discountRate: 0.9,
      productRevenueCny: 297,
      shippingSubsidyCny: 0,
      grossProfitCny: 140,
      grossMargin: 0.89172,
    });
    expect(updated.recommendation.failedChecks).toEqual([]);
    expect(updated.updatedAt).toBe("2026-09-07T01:00:00.000Z");
    await migrateProductSelections(database);
    const persisted = JSON.parse(((await database.queryOne<{ calculationsJson: string }>(
      `SELECT calculations_json AS "calculationsJson" FROM product_selections WHERE selection_id = $1`,
      [saved.item.selectionId],
    ))!).calculationsJson) as ProductSelectionEvaluation["calculations"];
    expect(persisted.suggestedSalePriceUsd).toBe(49.558081);
    expect(persisted.targetProductRevenueCny).toBe(261.666667);
    await expect(getProductSelection(database, saved.item.selectionId)).resolves.toMatchObject({
      input: { competitorProductUrl: "https://us.shein.com/product-p-3003.html" },
      calculations: {
        targetGrossMargin: 0.4,
        ppCodeBreakEvenPriceUsd: 19.7,
        ppCodeHalfPriceUsd: 25,
        ppCodePriceUsd: 25,
      },
      marketingPricing: { quoteUsd: 50, discountRate: 0.9, grossProfitCny: 140 },
    });
    expect((await updateSelectedProduct(
      database,
      saved.item.selectionId,
      { supplierPriceCny: 55, weightKg: 0.5, suggestedSalePriceUsd: 50, marketingDiscountRate: 0.9 },
      new Date("2026-09-07T02:00:00Z"),
    )).input.competitorProductUrl).toBe("https://us.shein.com/product-p-3003.html");
    await expect(updateSelectedProduct(
      database,
      saved.item.selectionId,
      { supplierPriceCny: 0, weightKg: 0.5, suggestedSalePriceUsd: 50, marketingDiscountRate: 0.9 },
      new Date(),
    )).rejects.toThrow("positive supplier price");
  });

  test("creates one collection batch per selected product through the adapter", async () => {
    const database = await createDatabase();
    const saved = await saveSelectedProduct(database, input(), "selection-1", new Date("2026-08-27T12:00:00Z"));
    let createCalls = 0;
    const client: CollectionServiceClient = {
      async createBatch() {
        createCalls += 1;
        return { batchId: "batch-1" };
      },
      async getBatch() {
        return { batchId: "batch-1", status: "queued", items: [{ status: "queued" }] };
      },
    };
    const collected = await startProductSelectionCollection(database, saved.item.selectionId, new Date(), client);
    expect(collected?.collection).toMatchObject({ batchId: "batch-1", itemStatus: "queued" });
    await startProductSelectionCollection(database, saved.item.selectionId, new Date(), client);
    expect(createCalls).toBe(1);
    expect((await getProductSelection(database, saved.item.selectionId, client))?.collection.batchId).toBe("batch-1");
  });

  test("restarts collection when the prior task ended without a shared product", async () => {
    const database = await createDatabase();
    const saved = await saveSelectedProduct(database, input(), "selection-retry", new Date("2026-08-27T12:00:00Z"));
    let createCalls = 0;
    const client: CollectionServiceClient = {
      async createBatch() { return { batchId: `batch-${++createCalls}` }; },
      async getBatch(batchId) {
        return batchId === "batch-1"
          ? { batchId, status: "failed", items: [{ status: "failed", errorDetail: "Unavailable" }] }
          : { batchId, status: "queued", items: [{ status: "queued" }] };
      },
    };

    await startProductSelectionCollection(database, saved.item.selectionId, new Date("2026-08-27T12:00:00Z"), client);
    const retried = await startProductSelectionCollection(database, saved.item.selectionId, new Date("2026-08-27T12:01:00Z"), client);

    expect(createCalls).toBe(2);
    expect(retried?.collection.batchId).toBe("batch-2");
  });

  test("forces re-collection for an already-collected selection while avoiding duplicate in-flight batches", async () => {
    const database = await createDatabase();
    const saved = await saveSelectedProduct(database, input(), "selection-force", new Date("2026-08-27T12:00:00Z"));
    const createCalls: Array<{ urls: string[]; options?: { force?: boolean } }> = [];
    let currentBatchStatus = "succeeded";
    const client: CollectionServiceClient = {
      async createBatch(urls, _idempotencyKey, options) {
        createCalls.push({ urls, ...(options ? { options } : {}) });
        currentBatchStatus = "queued";
        return { batchId: `batch-${createCalls.length}` };
      },
      async getBatch(batchId) {
        return {
          batchId,
          status: currentBatchStatus,
          items: [{ status: currentBatchStatus, sourceProductId: "source-existing" }],
        };
      },
    };

    await startProductSelectionCollection(database, saved.item.selectionId, new Date("2026-08-27T12:00:00Z"), client);
    currentBatchStatus = "succeeded";

    const skipped = await startProductSelectionCollection(database, saved.item.selectionId, new Date("2026-08-27T12:01:00Z"), client);
    expect(createCalls).toHaveLength(1);
    expect(skipped?.collection.batchId).toBe("batch-1");

    const forced = await startProductSelectionCollection(database, saved.item.selectionId, new Date("2026-08-27T12:02:00Z"), client, { force: true });
    expect(createCalls).toHaveLength(2);
    expect(createCalls[1]?.options).toEqual({ force: true });
    expect(forced?.collection.batchId).toBe("batch-2");

    // While queued/collecting, even force: true does not enqueue a duplicate batch.
    const inFlight = await startProductSelectionCollection(database, saved.item.selectionId, new Date("2026-08-27T12:03:00Z"), client, { force: true });
    expect(createCalls).toHaveLength(2);
    expect(inFlight?.collection.batchId).toBe("batch-2");
  });

  test("adds the supplier shipping cost into the total cost", () => {
    const evaluation = evaluateProductSelection(input({ shippingCostCny: 8 }));

    expect(evaluation.input.shippingCostCny).toBe(8);
    expect(evaluation.calculations.totalCostCny).toBe(128);
    expect(evaluation.calculations.competitorMargin).toBeCloseTo((28 * 6.6 + 21 - 128) / (28 * 6.6 + 21), 5);
  });

  test("persists the shipping cost and keeps it when the cost editor omits it", async () => {
    const database = await createDatabase();
    const saved = await saveSelectedProduct(database, input({ shippingCostCny: 6 }), "shipping-cost", new Date());
    expect(saved.item.input.shippingCostCny).toBe(6);
    expect(saved.item.calculations.totalCostCny).toBe(126);

    const kept = await updateSelectedProduct(database, saved.item.selectionId, {
      supplierPriceCny: 45,
      weightKg: 0.3,
      suggestedSalePriceUsd: 50,
      marketingDiscountRate: 0.9,
    }, new Date());
    expect(kept.input.shippingCostCny).toBe(6);
    expect(kept.calculations.totalCostCny).toBe(131);

    const changed = await updateSelectedProduct(database, saved.item.selectionId, {
      supplierPriceCny: 45,
      shippingCostCny: 1.5,
      weightKg: 0.3,
      suggestedSalePriceUsd: 50,
      marketingDiscountRate: 0.9,
    }, new Date());
    expect(changed.input.shippingCostCny).toBe(1.5);
    expect(changed.calculations.totalCostCny).toBe(126.5);
  });

  test("backfills the shipping cost column for selections saved before it existed", async () => {
    const database = await createDatabase();
    const saved = await saveSelectedProduct(database, input({ shippingCostCny: 6 }), "shipping-backfill", new Date());
    await database.exec("ALTER TABLE product_selections DROP COLUMN shipping_cost_cny");

    await migrateProductSelections(database);

    const stored = await getProductSelection(database, saved.item.selectionId);
    expect(stored?.input.shippingCostCny).toBe(0);
    expect(stored?.calculations.totalCostCny).toBe(120);
  });

  test("stores normalized backup 1688 supplier links and drops the primary link", async () => {
    const database = await createDatabase();
    const saved = await saveSelectedProduct(database, input(), "backup-links", new Date());
    expect(saved.item.backupSupplierProductUrls).toEqual([]);

    const updated = await updateProductSelectionBackupLinks(database, saved.item.selectionId, {
      backupSupplierProductUrls: [
        "https://detail.1688.com/offer/2002.html?spm=a1",
        "https://m.1688.com/offer/2003.html",
        "https://detail.1688.com/offer/2002.html",
        "https://detail.1688.com/offer/1001.html",
      ],
    }, new Date());

    expect(updated.backupSupplierProductUrls).toEqual([
      "https://detail.1688.com/offer/2002.html",
      "https://detail.1688.com/offer/2003.html",
    ]);
    expect(updated.input.supplierProductUrl).toBe("https://detail.1688.com/offer/1001.html");
    expect((await updateProductSelectionBackupLinks(database, saved.item.selectionId, {
      backupSupplierProductUrls: [],
    }, new Date())).backupSupplierProductUrls).toEqual([]);
  });

  test("rejects backup links that are not 1688 product URLs", async () => {
    const database = await createDatabase();
    const saved = await saveSelectedProduct(database, input(), "backup-links-invalid", new Date());

    await expect(updateProductSelectionBackupLinks(database, saved.item.selectionId, {
      backupSupplierProductUrls: ["https://us.shein.com/example-p-2002.html"],
    }, new Date())).rejects.toThrow("1688 product detail URL");
    await expect(updateProductSelectionBackupLinks(database, saved.item.selectionId, {
      backupSupplierProductUrls: "https://detail.1688.com/offer/2002.html",
    }, new Date())).rejects.toThrow("backup supplier links as a list");
    await expect(updateProductSelectionBackupLinks(database, "missing-selection", {
      backupSupplierProductUrls: [],
    }, new Date())).rejects.toThrow("does not exist");
    await expect(updateProductSelectionBackupLinks(database, saved.item.selectionId, {
      backupSupplierProductUrls: Array.from({ length: 11 }, (_value, index) => `https://detail.1688.com/offer/30${index}.html`),
    }, new Date())).rejects.toThrow("at most 10 backup supplier links");
  });

  test("backfills the backup link column for selections saved before it existed", async () => {
    const database = await createDatabase();
    const saved = await saveSelectedProduct(database, input(), "backup-links-backfill", new Date());
    await updateProductSelectionBackupLinks(database, saved.item.selectionId, {
      backupSupplierProductUrls: ["https://detail.1688.com/offer/2002.html"],
    }, new Date());
    await database.exec("ALTER TABLE product_selections DROP COLUMN backup_supplier_product_urls_json");

    await migrateProductSelections(database);

    const stored = await getProductSelection(database, saved.item.selectionId);
    expect(stored?.backupSupplierProductUrls).toEqual([]);
  });

  test("includes the forwarder operation fee in the total cost", () => {
    const evaluation = evaluateWithForwarder(input(), forwarder({ operationFeeCny: 3 }));

    expect(evaluation.forwarder).toEqual({ forwarderId: "forwarder-1", name: "测试货代", isPrimary: false });
    expect(evaluation.parameters.operationFeeCny).toBe(3);
    expect(evaluation.calculations.totalCostCny).toBe(123);
  });

  test("keeps the pre-upgrade numbers on the seeded default forwarder", () => {
    const evaluation = evaluateProductSelection(input({
      category: "women_shoes",
      supplierPriceCny: 51,
      weightKg: 0.8,
      competitorPriceUsd: 34,
    }));

    expect(evaluation.calculations.totalCostCny).toBe(186);
    expect(evaluation.calculations.suggestedSalePriceUsd).toBe(58.712121);
    expect(evaluation.calculations.competitorMargin).toBe(0.171123);
    expect(evaluation.recommendation).toEqual({
      recommended: false,
      failedChecks: ["purchase_price", "competitor_margin"],
    });
  });

  test("bootstraps the default forwarder on an empty database", async () => {
    const database = await createDatabase();
    const directory = await readForwarderDirectory(database);

    expect(directory.items).toHaveLength(1);
    expect(directory.items[0]).toMatchObject({
      name: "默认货代",
      ...seedForwarderQuote,
      enabled: true,
      isPrimary: true,
    });
    expect(directory.primaryForwarderId).toBe(directory.items[0]!.forwarderId);
  });

  test("keeps stored numbers after the upgrade that introduced forwarders", async () => {
    const database = await createDatabase();
    const saved = await saveSelectedProduct(database, input({
      category: "women_shoes",
      supplierPriceCny: 51,
      weightKg: 0.8,
      competitorPriceUsd: 34,
    }), "forwarder-upgrade", new Date());
    const before = await getProductSelection(database, saved.item.selectionId);

    // 退回升级前的形态：没有货代表，选品记录也不带货代。
    await database.exec("DROP TABLE product_selection_forwarder_settings CASCADE");
    await database.exec("ALTER TABLE product_selections DROP COLUMN forwarder_id");
    await database.exec("DROP TABLE selection_settings CASCADE");
    await database.exec("DROP TABLE forwarders CASCADE");

    await migrateProductSelections(database, new Date("2026-09-21T00:00:00.000Z"));

    const after = await getProductSelection(database, saved.item.selectionId);
    expect(after?.forwarderId).toBeNull();
    expect(after?.forwarder).toMatchObject({ name: "默认货代", isPrimary: true });
    expect(after?.calculations).toEqual(before?.calculations);
    expect(after?.recommendation).toEqual(before?.recommendation);
  });

  test("validates forwarder names and quotes", async () => {
    const database = await createDatabase();
    const created = await createForwarder(database, {
      name: " 林小姐 ",
      internationalFreightCnyPerKg: 118,
      packingFeeCny: 5,
      operationFeeCny: 2,
      lastMileFeeCny: 45,
    }, new Date("2026-09-21T00:00:00.000Z"));
    expect(created).toMatchObject({ name: "林小姐", operationFeeCny: 2, enabled: true, isPrimary: false });

    await expect(createForwarder(database, {
      name: "林小姐",
      internationalFreightCnyPerKg: 100,
      packingFeeCny: 0,
      operationFeeCny: 0,
      lastMileFeeCny: 0,
    }, new Date())).rejects.toThrow("already exists");
    await expect(createForwarder(database, {
      name: " ",
      internationalFreightCnyPerKg: 100,
      packingFeeCny: 0,
      operationFeeCny: 0,
      lastMileFeeCny: 0,
    }, new Date())).rejects.toThrow("forwarder name");
    await expect(createForwarder(database, {
      name: "零运费",
      internationalFreightCnyPerKg: 0,
      packingFeeCny: 0,
      operationFeeCny: 0,
      lastMileFeeCny: 0,
    }, new Date())).rejects.toThrow("positive international freight per kilogram");
    await expect(createForwarder(database, {
      name: "负操作费",
      internationalFreightCnyPerKg: 100,
      packingFeeCny: 0,
      operationFeeCny: -1,
      lastMileFeeCny: 0,
    }, new Date())).rejects.toThrow("non-negative operation fee");
  });

  test("recalculates stored selections when a forwarder quote changes", async () => {
    const database = await createDatabase();
    const saved = await saveSelectedProduct(database, input(), "forwarder-recalc", new Date());
    const directory = await readForwarderDirectory(database);
    const primary = directory.items[0]!;
    expect(saved.item.forwarderId).toBeNull();
    expect(saved.item.calculations.totalCostCny).toBe(120);

    await updateForwarderAndSelections(database, primary.forwarderId, { internationalFreightCnyPerKg: 105 }, new Date());

    const recalculated = await getProductSelection(database, saved.item.selectionId);
    expect(recalculated?.calculations.totalCostCny).toBe(118.5);
    expect(recalculated?.parameters.internationalFreightCnyPerKg).toBe(105);
  });

  test("keeps separate product settings for every forwarder", async () => {
    const database = await createDatabase();
    const primary = (await readForwarderDirectory(database)).items[0]!;
    const saved = await saveSelectedProduct(database, input(), "forwarder-settings", new Date());
    await updateSelectedProduct(database, saved.item.selectionId, {
      supplierPriceCny: 36,
      shippingCostCny: 0,
      weightKg: 0.444,
      suggestedSalePriceUsd: 26.65,
      marketingDiscountRate: 0.7,
      forwarderId: null,
    }, new Date("2026-09-21T01:00:00.000Z"));
    const huanyu = await createForwarder(database, {
      name: "寰宇",
      internationalFreightCnyPerKg: 118,
      packingFeeCny: 2,
      operationFeeCny: 5,
      lastMileFeeCny: 42,
    }, new Date("2026-09-21T02:00:00.000Z"));
    await updateSelectedProduct(database, saved.item.selectionId, {
      supplierPriceCny: 40,
      shippingCostCny: 3,
      weightKg: 0.5,
      suggestedSalePriceUsd: 30,
      marketingDiscountRate: 0.6,
      forwarderId: huanyu.forwarderId,
    }, new Date("2026-09-21T03:00:00.000Z"));

    const stored = await getProductSelection(database, saved.item.selectionId) as unknown as {
      forwarderSettings: Array<{
        forwarderId: string;
        supplierPriceCny: number;
        shippingCostCny: number;
        weightKg: number;
        quoteUsd: number;
        marketingDiscountRate: number;
      }>;
    };
    expect(stored.forwarderSettings).toEqual([
      {
        forwarderId: primary.forwarderId,
        supplierPriceCny: 36,
        shippingCostCny: 0,
        weightKg: 0.444,
        quoteUsd: 26.65,
        marketingDiscountRate: 0.7,
      },
      {
        forwarderId: huanyu.forwarderId,
        supplierPriceCny: 40,
        shippingCostCny: 3,
        weightKg: 0.5,
        quoteUsd: 30,
        marketingDiscountRate: 0.6,
      },
    ]);

    await updateForwarderAndSelections(database, huanyu.forwarderId, { internationalFreightCnyPerKg: 105 }, new Date());
    const repriced = await getProductSelection(database, saved.item.selectionId) as unknown as {
      calculations: { totalCostCny: number };
      forwarderSettings: typeof stored.forwarderSettings;
    };
    expect(repriced.calculations.totalCostCny).toBe(144.5);
    expect(repriced.forwarderSettings).toEqual(stored.forwarderSettings);
  });

  test("rolls back a forwarder quote when stored selections cannot be recalculated", async () => {
    const database = await createDatabase();
    const primary = (await readForwarderDirectory(database)).items[0]!;
    await database.exec("DROP TABLE product_selections CASCADE;");

    await expect(updateForwarderAndSelections(
      database, primary.forwarderId, { internationalFreightCnyPerKg: 105 }, new Date(),
    )).rejects.toThrow();

    expect((await readForwarderDirectory(database)).items[0]?.internationalFreightCnyPerKg)
      .toBe(primary.internationalFreightCnyPerKg);
  });

  test("compares every enabled forwarder and marks the primary and effective rows", async () => {
    const database = await createDatabase();
    const saved = await saveSelectedProduct(database, input(), "forwarder-compare", new Date());
    const added = await createForwarder(database, {
      name: "林小姐",
      internationalFreightCnyPerKg: 118,
      packingFeeCny: 5,
      operationFeeCny: 2,
      lastMileFeeCny: 45,
    }, new Date("2026-09-21T01:00:00.000Z"));

    const listed = (await listProductSelections(database, {})).items[0]!;
    expect(listed.forwarderComparison).toHaveLength(2);
    expect(listed.forwarderComparison?.[0]).toMatchObject({
      name: "默认货代",
      isPrimary: true,
      isEffective: true,
      totalCostCny: 120,
      recommended: true,
      failedChecks: [],
    });
    expect(listed.forwarderComparison?.[1]).toMatchObject({
      forwarderId: added.forwarderId,
      name: "林小姐",
      isPrimary: false,
      isEffective: false,
      totalCostCny: 127.4,
    });

    const reassigned = await updateSelectedProduct(database, saved.item.selectionId, {
      supplierPriceCny: 40,
      weightKg: 0.3,
      suggestedSalePriceUsd: 50,
      marketingDiscountRate: 0.9,
      forwarderId: added.forwarderId,
    }, new Date());
    expect(reassigned.forwarderId).toBe(added.forwarderId);
    expect(reassigned.forwarder).toEqual({ forwarderId: added.forwarderId, name: "林小姐", isPrimary: false });
    expect(reassigned.calculations.totalCostCny).toBe(127.4);
    expect(reassigned.forwarderComparison?.map((entry) => entry.isEffective)).toEqual([false, true]);

    const following = await updateSelectedProduct(database, saved.item.selectionId, {
      supplierPriceCny: 40,
      weightKg: 0.3,
      suggestedSalePriceUsd: 50,
      marketingDiscountRate: 0.9,
      forwarderId: null,
    }, new Date());
    expect(following.forwarderId).toBeNull();
    expect(following.forwarder.name).toBe("默认货代");
    expect(following.calculations.totalCostCny).toBe(120);
  });

  test("rejects an unknown or disabled forwarder when a record picks one", async () => {
    const database = await createDatabase();
    const saved = await saveSelectedProduct(database, input(), "forwarder-validation", new Date());
    const added = await createForwarder(database, {
      name: "林小姐",
      internationalFreightCnyPerKg: 118,
      packingFeeCny: 5,
      operationFeeCny: 2,
      lastMileFeeCny: 45,
    }, new Date("2026-09-21T01:00:00.000Z"));
    await updateForwarder(database, added.forwarderId, { enabled: false }, new Date());
    const changes = { supplierPriceCny: 40, weightKg: 0.3, suggestedSalePriceUsd: 50, marketingDiscountRate: 0.9 };

    await expect(updateSelectedProduct(database, saved.item.selectionId, {
      ...changes,
      forwarderId: "missing-forwarder",
    }, new Date())).rejects.toThrow("Choose an enabled forwarder");
    await expect(updateSelectedProduct(database, saved.item.selectionId, {
      ...changes,
      forwarderId: added.forwarderId,
    }, new Date())).rejects.toThrow("Choose an enabled forwarder");
  });

  test("keeps a disabled forwarder's saved records calculable but out of the comparison", async () => {
    const database = await createDatabase();
    const added = await createForwarder(database, {
      name: "林小姐",
      internationalFreightCnyPerKg: 118,
      packingFeeCny: 5,
      operationFeeCny: 2,
      lastMileFeeCny: 45,
    }, new Date("2026-09-21T01:00:00.000Z"));
    const saved = await saveSelectedProduct(database, { ...input(), forwarderId: added.forwarderId }, "disabled-forwarder", new Date());
    expect(saved.item.calculations.totalCostCny).toBe(127.4);

    await updateForwarderAndSelections(database, added.forwarderId, { enabled: false }, new Date());

    const stored = (await listProductSelections(database, {})).items[0]!;
    expect(stored.forwarder).toEqual({ forwarderId: added.forwarderId, name: "林小姐", isPrimary: false });
    expect(stored.calculations.totalCostCny).toBe(127.4);
    expect(stored.forwarderComparison?.map((entry) => entry.name)).toEqual(["默认货代"]);
    const primaryId = (await readForwarderDirectory(database)).items[0]!.forwarderId;
    await expect(updateForwarder(database, primaryId, { enabled: false }, new Date()))
      .rejects.toThrow("primary forwarder cannot be disabled");
  });

  test("keeps forwarder plans independent and uses the new primary's current pricing", async () => {
    const database = await createDatabase();
    const now = new Date();
    const { item } = await saveSelectedProduct(database, input(), "pricing-forwarders", now);
    const { selectionId } = item;
    const primaryId = item.forwarder.forwarderId;
    const other = await createForwarder(database, {
      name: "另一个货代",
      internationalFreightCnyPerKg: 118,
      packingFeeCny: 5,
      operationFeeCny: 2,
      lastMileFeeCny: 45,
    }, now);

    await expect(changeProductSelectionPricingPlans(database, selectionId, other.forwarderId, {
      action: "create", name: "活动", quoteUsd: 71, discountRate: 0.65,
    }, now)).rejects.toThrow("请先保存该货代的商品调整");

    const otherSaved = await updateSelectedProduct(database, selectionId, {
      supplierPriceCny: 52, weightKg: 0.5, forwarderId: other.forwarderId,
      suggestedSalePriceUsd: 65, marketingDiscountRate: 0.7,
    }, now);
    expect(otherSaved.marketingPricing).toMatchObject({ quoteUsd: 65, discountRate: 0.7 });
    const original = await updateSelectedProduct(database, selectionId, {
      supplierPriceCny: 40, weightKg: 0.3, forwarderId: null,
    }, now);

    const offer = await changeProductSelectionPricingPlans(database, selectionId, other.forwarderId, {
      action: "create", name: "活动", quoteUsd: 71, discountRate: 0.65,
    }, now);
    const active = await changeProductSelectionPricingPlans(database, selectionId, other.forwarderId, {
      action: "activate", planId: offer.planId,
    }, now);
    expect(active.item.marketingPricing).toEqual(original.marketingPricing);
    expect(active.item.forwarder.forwarderId).toBe(primaryId);

    await setPrimaryForwarderAndSelections(database, other.forwarderId, now);
    const withNewPrimary = await getProductSelection(database, selectionId);
    expect(withNewPrimary?.input.supplierPriceCny).toBe(52);
    expect(withNewPrimary?.marketingPricing).toMatchObject({ quoteUsd: 71, discountRate: 0.65 });
    const withNewCosts = await updateSelectedProduct(database, selectionId, {
      supplierPriceCny: 54, weightKg: 0.5, forwarderId: null,
    }, now);
    expect(withNewCosts.marketingPricing).toMatchObject({ quoteUsd: 71, discountRate: 0.65 });
    expect(withNewCosts.marketingPricing?.grossProfitCny).toBeCloseTo(withNewPrimary!.marketingPricing!.grossProfitCny - 2);
    expect(withNewCosts.calculations.ppCodeTotalCostCny).toBeCloseTo(withNewPrimary!.calculations.ppCodeTotalCostCny + 2);
    expect(withNewCosts.pricingPlans).toEqual(withNewPrimary?.pricingPlans);

    await setPrimaryForwarderAndSelections(database, primaryId, now);
    expect((await getProductSelection(database, selectionId))?.marketingPricing).toEqual(original.marketingPricing);
  });

  test("migrates the legacy forwarder quote only once", async () => {
    const database = await createDatabase();
    const now = new Date();
    const { item } = await saveSelectedProduct(database, input(), "pricing-migration", now);
    await updateSelectedProduct(database, item.selectionId, {
      supplierPriceCny: 40, weightKg: 0.3, suggestedSalePriceUsd: 49.44, marketingDiscountRate: 0.65,
    }, now);
    await database.exec("DROP TABLE product_selection_pricing_plan_seeds; DROP TABLE product_selection_pricing_plans;");
    await migrateProductSelections(database, now);

    const migrated = await getProductSelection(database, item.selectionId);
    const expectedPresetQuote = calculateQuoteUsdForProfitRate(
      item.calculations.totalCostCny,
      item.parameters.exchangeRateCnyPerUsd,
      PRESET_65_10_DISCOUNT_RATE,
      PRESET_65_10_PROFIT_RATE,
    );
    expect(calculateQuoteUsdForTargetMargin(
      item.calculations.totalCostCny,
      item.parameters,
      PRESET_65_10_DISCOUNT_RATE,
      PRESET_65_10_GROSS_MARGIN,
    )).toBe(expectedPresetQuote);
    const expectedPreset75Quote = calculateQuoteUsdForProfitRate(
      item.calculations.totalCostCny,
      item.parameters.exchangeRateCnyPerUsd,
      PRESET_75_10_DISCOUNT_RATE,
      PRESET_75_10_PROFIT_RATE,
    );
    expect(migrated?.pricingPlans).toEqual([
      {
        planId: expect.any(String),
        name: "默认方案",
        forwarderId: item.forwarder.forwarderId,
        quoteUsd: 49.44,
        discountRate: 0.65,
        isCurrent: true,
      },
      {
        planId: expect.any(String),
        name: PRESET_65_10_PLAN_NAME,
        forwarderId: item.forwarder.forwarderId,
        quoteUsd: expectedPresetQuote,
        discountRate: PRESET_65_10_DISCOUNT_RATE,
        isCurrent: false,
      },
      {
        planId: expect.any(String),
        name: PRESET_75_10_PLAN_NAME,
        forwarderId: item.forwarder.forwarderId,
        quoteUsd: expectedPreset75Quote,
        discountRate: PRESET_75_10_DISCOUNT_RATE,
        isCurrent: false,
      },
    ]);
    expect(migrated?.marketingPricing).toMatchObject({ quoteUsd: 49.44, discountRate: 0.65 });

    await migrateProductSelections(database, now);
    expect((await getProductSelection(database, item.selectionId))?.pricingPlans).toEqual(migrated?.pricingPlans);
  });

  test("creates preset 65% 折扣 · 10% 毛利 plan for subsidized and unsubsidized products and additional forwarders", async () => {
    const database = await createDatabase();
    const now = new Date();
    const { item: subsidized } = await saveSelectedProduct(database, input({ supplierPriceCny: 40, weightKg: 0.3 }), "preset-sub", now);
    const { item: unsubsidized } = await saveSelectedProduct(
      database,
      input({ supplierProductUrl: "https://detail.1688.com/offer/1002.html", supplierPriceCny: 90, weightKg: 0.3 }),
      "preset-unsub",
      now,
    );

    const subsidizedPreset = subsidized.pricingPlans.find((plan) => plan.name === PRESET_65_10_PLAN_NAME);
    expect(subsidizedPreset).toMatchObject({
      name: PRESET_65_10_PLAN_NAME,
      forwarderId: subsidized.forwarder.forwarderId,
      quoteUsd: 30.77,
      discountRate: 0.65,
      isCurrent: true,
    });
    expect(subsidized.pricingPlans.find((plan) => plan.name === PRESET_75_10_PLAN_NAME)).toMatchObject({
      name: PRESET_75_10_PLAN_NAME,
      forwarderId: subsidized.forwarder.forwarderId,
      quoteUsd: 26.67,
      discountRate: 0.75,
      isCurrent: false,
    });
    expect(subsidized.pricingPlans.find((plan) => plan.name === "默认方案")).toMatchObject({
      name: "默认方案",
      quoteUsd: 40,
      discountRate: 0.5,
      isCurrent: false,
    });

    const unsubsidizedPreset = unsubsidized.pricingPlans.find((plan) => plan.name === PRESET_65_10_PLAN_NAME);
    expect(unsubsidizedPreset).toMatchObject({
      name: PRESET_65_10_PLAN_NAME,
      forwarderId: unsubsidized.forwarder.forwarderId,
      quoteUsd: 43.59,
      discountRate: 0.65,
      isCurrent: true,
    });
    expect(unsubsidized.pricingPlans.find((plan) => plan.name === PRESET_75_10_PLAN_NAME)).toMatchObject({
      name: PRESET_75_10_PLAN_NAME,
      forwarderId: unsubsidized.forwarder.forwarderId,
      quoteUsd: 37.78,
      discountRate: 0.75,
      isCurrent: false,
    });

    const other = await createForwarder(database, {
      name: "另一货代",
      internationalFreightCnyPerKg: 120,
      packingFeeCny: 6,
      operationFeeCny: 2,
      lastMileFeeCny: 48,
    }, now);
    const withOther = await updateSelectedProduct(database, subsidized.selectionId, {
      supplierPriceCny: 40,
      weightKg: 0.3,
      forwarderId: other.forwarderId,
    }, now);
    const otherPreset = withOther.pricingPlans.find(
      (plan) => plan.forwarderId === other.forwarderId && plan.name === PRESET_65_10_PLAN_NAME,
    );
    expect(otherPreset).toMatchObject({
      name: PRESET_65_10_PLAN_NAME,
      forwarderId: other.forwarderId,
      quoteUsd: calculateQuoteUsdForProfitRate(
        withOther.calculations.totalCostCny,
        withOther.parameters.exchangeRateCnyPerUsd,
        PRESET_65_10_DISCOUNT_RATE,
        PRESET_65_10_PROFIT_RATE,
      ),
      discountRate: 0.65,
      isCurrent: true,
    });
    expect(withOther.pricingPlans.find(
      (plan) => plan.forwarderId === other.forwarderId && plan.name === PRESET_75_10_PLAN_NAME,
    )).toMatchObject({
      name: PRESET_75_10_PLAN_NAME,
      forwarderId: other.forwarderId,
      quoteUsd: calculateQuoteUsdForProfitRate(
        withOther.calculations.totalCostCny,
        withOther.parameters.exchangeRateCnyPerUsd,
        PRESET_75_10_DISCOUNT_RATE,
        PRESET_75_10_PROFIT_RATE,
      ),
      discountRate: 0.75,
      isCurrent: false,
    });
  });

  test("backfills 65% 折扣 · 10% 毛利 once for existing selections without recreating user-deleted or existing same-name plans", async () => {
    const database = await createDatabase();
    const now = new Date();
    const { item } = await saveSelectedProduct(database, input(), "preset-backfill", now);
    const existingPreset = item.pricingPlans.find((plan) => plan.name === PRESET_65_10_PLAN_NAME)!;
    const defaultPlan = item.pricingPlans.find((plan) => plan.name === "默认方案")!;
    await changeProductSelectionPricingPlans(database, item.selectionId, item.forwarder.forwarderId, {
      action: "activate",
      planId: defaultPlan.planId,
    }, now);

    // Simulate an existing DB before the preset existed: only "默认方案" and no seed row.
    await database.execute("DELETE FROM product_selection_pricing_plans WHERE plan_id = $1", [existingPreset.planId]);
    await database.execute("DELETE FROM product_selection_pricing_plan_seeds WHERE selection_id = $1", [item.selectionId]);

    await migrateProductSelections(database, now);
    const backfilled = await getProductSelection(database, item.selectionId);
    const recreated = backfilled?.pricingPlans.find((plan) => plan.name === PRESET_65_10_PLAN_NAME);
    expect(recreated).toMatchObject({
      name: PRESET_65_10_PLAN_NAME,
      quoteUsd: existingPreset.quoteUsd,
      discountRate: 0.65,
      isCurrent: false,
    });

    // User deletes the preset plan; subsequent migrations must not recreate it.
    await changeProductSelectionPricingPlans(database, item.selectionId, item.forwarder.forwarderId, {
      action: "delete",
      planId: recreated!.planId,
    }, now);
    await migrateProductSelections(database, now);
    const afterDelete = await getProductSelection(database, item.selectionId);
    expect(afterDelete?.pricingPlans.some((plan) => plan.name === PRESET_65_10_PLAN_NAME)).toBe(false);

    // If a user already created a same-name plan before backfill, preserve it without error.
    await database.execute("DELETE FROM product_selection_pricing_plan_seeds WHERE selection_id = $1", [item.selectionId]);
    await changeProductSelectionPricingPlans(database, item.selectionId, item.forwarder.forwarderId, {
      action: "create",
      name: PRESET_65_10_PLAN_NAME,
      quoteUsd: 33.33,
      discountRate: 0.65,
    }, now);
    await migrateProductSelections(database, now);
    const preserved = await getProductSelection(database, item.selectionId);
    expect(preserved?.pricingPlans.filter((plan) => plan.name === PRESET_65_10_PLAN_NAME)).toEqual([
      expect.objectContaining({ name: PRESET_65_10_PLAN_NAME, quoteUsd: 33.33, discountRate: 0.65, isCurrent: false }),
    ]);
  });

  test("migrates legacy 65% 10利润 plans once to 65% 折扣 · 10% 毛利 at cost-plus 10% without subsidy and keeps subsequent user edits", async () => {
    const database = await createDatabase();
    const now = new Date("2026-10-01T00:00:00.000Z");
    const { item } = await saveSelectedProduct(database, input({ supplierPriceCny: 40, weightKg: 0.3 }), "cost-plus-migrate", now);
    const presetPlan = item.pricingPlans.find((plan) => plan.name === PRESET_65_10_PLAN_NAME)!;
    const customPlan = await changeProductSelectionPricingPlans(database, item.selectionId, item.forwarder.forwarderId, {
      action: "create",
      name: "自定义方案",
      quoteUsd: 35,
      discountRate: 0.5,
    }, now);

    // Simulate an older DB where "65% 10利润" was active with the old subsidized quote and only the old seed key existed.
    await changeProductSelectionPricingPlans(database, item.selectionId, item.forwarder.forwarderId, {
      action: "update",
      planId: presetPlan.planId,
      name: LEGACY_PRESET_65_10_PLAN_NAME,
      quoteUsd: 26.18,
      discountRate: 0.65,
    }, now);
    await changeProductSelectionPricingPlans(database, item.selectionId, item.forwarder.forwarderId, {
      action: "activate",
      planId: presetPlan.planId,
    }, now);
    await database.execute(
      "DELETE FROM product_selection_pricing_plan_seeds WHERE selection_id = $1 AND seed_key IN ($2, $3)",
      [item.selectionId, PRESET_65_10_COST_PLUS_MIGRATION_SEED_KEY, PRESET_65_10_RENAME_SEED_KEY],
    );
    await database.execute(
      "INSERT INTO product_selection_pricing_plan_seeds (selection_id, forwarder_id, seed_key) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
      [item.selectionId, item.forwarder.forwarderId, PRESET_65_10_PLAN_SEED_KEY],
    );

    const later = new Date("2026-10-02T00:00:00.000Z");
    await migrateProductSelections(database, later);
    const migrated = await getProductSelection(database, item.selectionId);
    expect(migrated?.pricingPlans.find((plan) => plan.planId === presetPlan.planId)).toMatchObject({
      name: PRESET_65_10_PLAN_NAME,
      quoteUsd: 30.77,
      discountRate: 0.65,
      isCurrent: true,
    });
    expect(migrated?.pricingPlans.find((plan) => plan.planId === customPlan.planId)).toMatchObject({
      name: "自定义方案",
      quoteUsd: 35,
      discountRate: 0.5,
      isCurrent: false,
    });
    expect(migrated?.marketingPricing).toMatchObject({
      quoteUsd: 30.77,
      discountRate: 0.65,
      shippingSubsidyCny: 0,
    });

    // Simulate a DB that already ran cost-plus migration under the old name: rename without overwriting user quote.
    await changeProductSelectionPricingPlans(database, item.selectionId, item.forwarder.forwarderId, {
      action: "update",
      planId: presetPlan.planId,
      name: LEGACY_PRESET_65_10_PLAN_NAME,
      quoteUsd: 32.5,
      discountRate: 0.65,
    }, later);
    await database.execute(
      "DELETE FROM product_selection_pricing_plan_seeds WHERE selection_id = $1 AND seed_key = $2",
      [item.selectionId, PRESET_65_10_RENAME_SEED_KEY],
    );
    await migrateProductSelections(database, later);
    const renamedOnly = await getProductSelection(database, item.selectionId);
    expect(renamedOnly?.pricingPlans.find((plan) => plan.planId === presetPlan.planId)).toMatchObject({
      name: PRESET_65_10_PLAN_NAME,
      quoteUsd: 32.5,
      isCurrent: true,
    });

    // Subsequent user edits/renames are preserved on future migrations.
    await changeProductSelectionPricingPlans(database, item.selectionId, item.forwarder.forwarderId, {
      action: "update",
      planId: presetPlan.planId,
      name: LEGACY_PRESET_65_10_PLAN_NAME,
      quoteUsd: 33.1,
      discountRate: 0.65,
    }, later);
    await migrateProductSelections(database, later);
    const afterUserEdit = await getProductSelection(database, item.selectionId);
    expect(afterUserEdit?.pricingPlans.find((plan) => plan.planId === presetPlan.planId)).toMatchObject({
      name: LEGACY_PRESET_65_10_PLAN_NAME,
      quoteUsd: 33.1,
      isCurrent: true,
    });
  });

  test("backfills missing 75% 折扣 · 10% 毛利 plans and recalculates legacy ones idempotently", async () => {
    const database = await createDatabase();
    const now = new Date("2026-10-01T00:00:00.000Z");
    const { item: missingItem } = await saveSelectedProduct(
      database,
      input({ supplierPriceCny: 40, weightKg: 0.3 }),
      "backfill-75-missing",
      now,
    );
    const missingPlan75 = missingItem.pricingPlans.find((plan) => plan.name === PRESET_75_10_PLAN_NAME)!;
    await database.execute("DELETE FROM product_selection_pricing_plans WHERE plan_id = $1", [missingPlan75.planId]);
    await database.execute(
      "DELETE FROM product_selection_pricing_plan_seeds WHERE selection_id = $1 AND seed_key = $2",
      [missingItem.selectionId, PRESET_75_10_PLAN_SEED_KEY],
    );

    const { item: legacyItem } = await saveSelectedProduct(
      database,
      input({ supplierProductUrl: "https://detail.1688.com/offer/1003.html", supplierPriceCny: 40, weightKg: 0.3 }),
      "backfill-75-legacy",
      now,
    );
    const legacyPlan75 = legacyItem.pricingPlans.find((plan) => plan.name === PRESET_75_10_PLAN_NAME)!;
    await changeProductSelectionPricingPlans(database, legacyItem.selectionId, legacyItem.forwarder.forwarderId, {
      action: "update",
      planId: legacyPlan75.planId,
      name: PRESET_75_10_PLAN_NAME,
      quoteUsd: 22.42,
      discountRate: 0.75,
    }, now);
    await changeProductSelectionPricingPlans(database, legacyItem.selectionId, legacyItem.forwarder.forwarderId, {
      action: "activate",
      planId: legacyPlan75.planId,
    }, now);
    await database.execute(
      "DELETE FROM product_selection_pricing_plan_seeds WHERE selection_id = $1 AND seed_key = $2",
      [legacyItem.selectionId, PRESET_75_10_PLAN_SEED_KEY],
    );

    const later = new Date("2026-10-02T00:00:00.000Z");
    await migrateProductSelections(database, later);

    const backfilled = await getProductSelection(database, missingItem.selectionId);
    expect(backfilled?.pricingPlans.find((plan) => plan.name === PRESET_75_10_PLAN_NAME)).toMatchObject({
      name: PRESET_75_10_PLAN_NAME,
      quoteUsd: 26.67,
      discountRate: 0.75,
      isCurrent: false,
    });

    const recalculated = await getProductSelection(database, legacyItem.selectionId);
    expect(recalculated?.pricingPlans.find((plan) => plan.planId === legacyPlan75.planId)).toMatchObject({
      name: PRESET_75_10_PLAN_NAME,
      quoteUsd: 26.67,
      discountRate: 0.75,
      isCurrent: true,
    });
    expect(recalculated?.marketingPricing).toMatchObject({
      quoteUsd: 26.67,
      discountRate: 0.75,
      shippingSubsidyCny: 0,
    });

    // User edits or deletes 75% plan afterwards; subsequent migrations must not overwrite.
    await changeProductSelectionPricingPlans(database, legacyItem.selectionId, legacyItem.forwarder.forwarderId, {
      action: "update",
      planId: legacyPlan75.planId,
      name: PRESET_75_10_PLAN_NAME,
      quoteUsd: 28.88,
      discountRate: 0.75,
    }, later);
    const recreated75 = backfilled!.pricingPlans.find((plan) => plan.name === PRESET_75_10_PLAN_NAME)!;
    await changeProductSelectionPricingPlans(database, missingItem.selectionId, missingItem.forwarder.forwarderId, {
      action: "delete",
      planId: recreated75.planId,
    }, later);
    await migrateProductSelections(database, later);

    expect((await getProductSelection(database, legacyItem.selectionId))?.pricingPlans.find((plan) => plan.planId === legacyPlan75.planId)).toMatchObject({
      quoteUsd: 28.88,
      isCurrent: true,
    });
    expect((await getProductSelection(database, missingItem.selectionId))?.pricingPlans.some((plan) => plan.name === PRESET_75_10_PLAN_NAME)).toBe(false);
  });

  test("follows a new primary forwarder for records without an explicit one", async () => {
    const database = await createDatabase();
    const saved = await saveSelectedProduct(database, input(), "primary-follow", new Date());
    const added = await createForwarder(database, {
      name: "林小姐",
      internationalFreightCnyPerKg: 118,
      packingFeeCny: 5,
      operationFeeCny: 2,
      lastMileFeeCny: 45,
    }, new Date("2026-09-21T01:00:00.000Z"));

    await setPrimaryForwarderAndSelections(database, added.forwarderId, new Date());

    const stored = await getProductSelection(database, saved.item.selectionId);
    expect(stored?.forwarderId).toBeNull();
    expect(stored?.forwarder).toEqual({ forwarderId: added.forwarderId, name: "林小姐", isPrimary: true });
    expect(stored?.calculations.totalCostCny).toBe(127.4);
  });
});

let selectionDbSeq = 0;

async function createDatabase(now = new Date("2026-09-21T00:00:00.000Z")) {
  selectionDbSeq += 1;
  const database = await openAsyncServiceDatabase(
    { serviceName: "selection-service-test", apiTitle: "Selection Test" },
    { dataDir: `/tmp/selection-test-${selectionDbSeq}` },
  );
  await migrateProductSelections(database, now);
  databases.push(database);
  return database;
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    category: "women_apparel",
    supplierProductUrl: "https://detail.1688.com/offer/1001.html",
    supplierPriceCny: 40,
    weightKg: 0.3,
    competitorProductUrl: "https://us.shein.com/example-p-2002.html",
    competitorPriceUsd: 28,
    ...overrides,
  };
}

function forwarder(overrides: Partial<ForwarderRecord> = {}): ForwarderRecord {
  return {
    forwarderId: "forwarder-1",
    name: "测试货代",
    ...seedForwarderQuote,
    enabled: true,
    isPrimary: false,
    createdAt: "2026-09-21T00:00:00.000Z",
    updatedAt: "2026-09-21T00:00:00.000Z",
    ...overrides,
  };
}
