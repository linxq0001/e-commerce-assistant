import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, test } from "vitest";
import {
  createForwarder,
  readForwarderDirectory,
  seedForwarderQuote,
  setPrimaryForwarder,
  updateForwarder,
  type ForwarderRecord,
} from "../src/forwarders.js";
import {
  evaluateWithForwarder,
  evaluateProductSelection,
  getProductSelection,
  listProductSelections,
  listSelectedSupplierProductIds,
  migrateProductSelections,
  recalculateStoredSelections,
  saveSelectedProduct,
  startProductSelectionCollection,
  updateProductSelectionBackupLinks,
  updateSelectedProduct,
} from "../src/product-selection.js";
import type { ProductSelectionEvaluation } from "../src/product-selection.js";
import type { CollectionServiceClient } from "../src/collection-service-client.js";

const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe("product selection service", () => {
  test("uses category-specific original product discounts", () => {
    const apparel = evaluateProductSelection(input({ category: "women_apparel" }));
    const shoes = evaluateProductSelection(input({ category: "women_shoes" }));

    expect(apparel.parameters.discountRate).toBe(0.6);
    expect(apparel.calculations.suggestedListPriceCny).toBe(333.333333);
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
      suggestedListPriceCny: 333.333333,
      suggestedSalePriceUsd: 49.019608,
      competitorMargin: 0.432356,
    });
    expect(evaluation.parameters).toMatchObject({ discountRate: 0.6, marketingDiscountRate: 0.5 });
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
  });

  test("only deducts target shipping subsidy below ¥150 target revenue", () => {
    const evaluation = evaluateProductSelection(input({ supplierPriceCny: 16, weightKg: 0.3 }));

    expect(evaluation.calculations.targetRevenueCny).toBe(160);
    expect(evaluation.calculations.targetShippingSubsidyCny).toBe(0);
    expect(evaluation.calculations.targetProductRevenueCny).toBe(160);
    expect(evaluation.calculations.suggestedSalePriceUsd).toBeCloseTo(39.215686, 5);
  });

  test("allows link-free previews and permits a competitor URL to be added later", () => {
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

    const database = createDatabase();
    expect(() => saveSelectedProduct(database, input({
      productCode: "DRAFT-1",
      supplierProductUrl: "",
      competitorProductUrl: "",
    }), "links-required", new Date())).toThrow("1688 supplier product URL");

    const saved = saveSelectedProduct(database, input({ competitorProductUrl: "" }), "competitor-url-later", new Date());
    expect(saved.item.input.competitorProductUrl).toBe("");
  });

  test("preserves explicit product code and searches it literally", async () => {
    const database = createDatabase();
    saveSelectedProduct(database, input({ productCode: "STYLE_001" }), "underscore", new Date());
    saveSelectedProduct(database, input({ productCode: "STYLEA001" }), "letter", new Date());
    expect((await listProductSelections(database, { productCode: "style_" })).items).toHaveLength(1);
    expect((await listProductSelections(database, { productCode: "style_" })).items[0]?.input.productCode).toBe("STYLE_001");
    expect(evaluateProductSelection(input({ productCode: "STYLE-001" })).input.productCode).toBe("STYLE-001");
  });

  test("filters selected products by creation date", async () => {
    const database = createDatabase();
    saveSelectedProduct(database, input({ productCode: "DATE-1" }), "date-1", new Date("2026-08-27T23:30:00.000Z"));
    saveSelectedProduct(database, input({ productCode: "DATE-2" }), "date-2", new Date("2026-08-28T01:00:00.000Z"));

    const page = await listProductSelections(database, { createdDate: "2026-08-28" });
    expect(page.page.total).toBe(1);
    expect(page.items[0]?.input.productCode).toBe("DATE-2");
  });

  test("keeps a requested page size of 200", async () => {
    const database = createDatabase();
    saveSelectedProduct(database, input(), "page-size", new Date());
    const page = await listProductSelections(database, { limit: 200 });
    expect(page.page.limit).toBe(200);
  });

  test("lists the supplier product IDs of saved selections once each", () => {
    const database = createDatabase();
    expect(listSelectedSupplierProductIds(database)).toEqual([]);
    saveSelectedProduct(database, input(), "supplier-ids-1", new Date());
    saveSelectedProduct(database, input({ supplierPriceCny: 41 }), "supplier-ids-2", new Date());
    saveSelectedProduct(database, input({
      productCode: "MANUAL-9",
      supplierProductUrl: "https://detail.1688.com/offer/9001.html",
    }), "supplier-ids-3", new Date());

    expect(listSelectedSupplierProductIds(database)).toEqual(["1001", "9001"]);
  });

  test("recalculates stored records with the current pricing formula", () => {
    const database = createDatabase();
    const saved = saveSelectedProduct(database, input(), "recalculate", new Date());
    database.prepare("UPDATE product_selections SET calculations_json = ? WHERE selection_id = ?")
      .run(JSON.stringify({ suggestedSalePriceUsd: 21.058824 }), saved.item.selectionId);

    migrateProductSelections(database);

    const calculations = JSON.parse(
      (database.prepare("SELECT calculations_json AS calculationsJson FROM product_selections WHERE selection_id = ?")
        .get(saved.item.selectionId) as { calculationsJson: string }).calculationsJson,
    ) as { suggestedSalePriceUsd: number };
    expect(calculations.suggestedSalePriceUsd).toBe(49.019608);
  });

  test("updates marketing pricing without replacing the original evaluation", async () => {
    const database = createDatabase();
    const saved = saveSelectedProduct(database, input(), "editable-cost", new Date("2026-09-07T00:00:00Z"));

    const updated = updateSelectedProduct(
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
    expect(updated.parameters).toMatchObject({ discountRate: 0.6, marketingDiscountRate: 0.5 });
    expect(updated.calculations.suggestedSalePriceUsd).toBe(64.133987);
    expect(updated.calculations.targetProductRevenueCny).toBe(261.666667);
    expect(updated.calculations.targetGrossMargin).toBe(0.4);
    expect(updated.marketingPricing).toMatchObject({
      quoteUsd: 50,
      discountRate: 0.9,
      productRevenueCny: 306,
      grossProfitCny: 149,
    });
    expect(updated.recommendation.failedChecks).toEqual([]);
    expect(updated.updatedAt).toBe("2026-09-07T01:00:00.000Z");
    migrateProductSelections(database);
    const persisted = JSON.parse((database.prepare(
      "SELECT calculations_json AS calculationsJson FROM product_selections WHERE selection_id = ?",
    ).get(saved.item.selectionId) as { calculationsJson: string }).calculationsJson) as ProductSelectionEvaluation["calculations"];
    expect(persisted.suggestedSalePriceUsd).toBe(64.133987);
    expect(persisted.targetProductRevenueCny).toBe(261.666667);
    await expect(getProductSelection(database, saved.item.selectionId)).resolves.toMatchObject({
      input: { competitorProductUrl: "https://us.shein.com/product-p-3003.html" },
      calculations: { targetGrossMargin: 0.4 },
      marketingPricing: { quoteUsd: 50, discountRate: 0.9, grossProfitCny: 149 },
    });
    expect(updateSelectedProduct(
      database,
      saved.item.selectionId,
      { supplierPriceCny: 55, weightKg: 0.5, suggestedSalePriceUsd: 50, marketingDiscountRate: 0.9 },
      new Date("2026-09-07T02:00:00Z"),
    ).input.competitorProductUrl).toBe("https://us.shein.com/product-p-3003.html");
    expect(() => updateSelectedProduct(
      database,
      saved.item.selectionId,
      { supplierPriceCny: 0, weightKg: 0.5, suggestedSalePriceUsd: 50, marketingDiscountRate: 0.9 },
      new Date(),
    )).toThrow("positive supplier price");
  });

  test("creates one collection batch per selected product through the adapter", async () => {
    const database = createDatabase();
    const saved = saveSelectedProduct(database, input(), "selection-1", new Date("2026-08-27T12:00:00Z"));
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
    const database = createDatabase();
    const saved = saveSelectedProduct(database, input(), "selection-retry", new Date("2026-08-27T12:00:00Z"));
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

  test("adds the supplier shipping cost into the total cost", () => {
    const evaluation = evaluateProductSelection(input({ shippingCostCny: 8 }));

    expect(evaluation.input.shippingCostCny).toBe(8);
    expect(evaluation.calculations.totalCostCny).toBe(128);
    expect(evaluation.calculations.competitorMargin).toBeCloseTo((28 * 6.8 + 21 - 128) / (28 * 6.8 + 21), 5);
  });

  test("persists the shipping cost and keeps it when the cost editor omits it", () => {
    const database = createDatabase();
    const saved = saveSelectedProduct(database, input({ shippingCostCny: 6 }), "shipping-cost", new Date());
    expect(saved.item.input.shippingCostCny).toBe(6);
    expect(saved.item.calculations.totalCostCny).toBe(126);

    const kept = updateSelectedProduct(database, saved.item.selectionId, {
      supplierPriceCny: 45,
      weightKg: 0.3,
      suggestedSalePriceUsd: 50,
      marketingDiscountRate: 0.9,
    }, new Date());
    expect(kept.input.shippingCostCny).toBe(6);
    expect(kept.calculations.totalCostCny).toBe(131);

    const changed = updateSelectedProduct(database, saved.item.selectionId, {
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
    const database = createDatabase();
    const saved = saveSelectedProduct(database, input({ shippingCostCny: 6 }), "shipping-backfill", new Date());
    database.exec("ALTER TABLE product_selections DROP COLUMN shipping_cost_cny");

    migrateProductSelections(database);

    const stored = await getProductSelection(database, saved.item.selectionId);
    expect(stored?.input.shippingCostCny).toBe(0);
    expect(stored?.calculations.totalCostCny).toBe(120);
  });

  test("stores normalized backup 1688 supplier links and drops the primary link", () => {
    const database = createDatabase();
    const saved = saveSelectedProduct(database, input(), "backup-links", new Date());
    expect(saved.item.backupSupplierProductUrls).toEqual([]);

    const updated = updateProductSelectionBackupLinks(database, saved.item.selectionId, {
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
    expect(updateProductSelectionBackupLinks(database, saved.item.selectionId, {
      backupSupplierProductUrls: [],
    }, new Date()).backupSupplierProductUrls).toEqual([]);
  });

  test("rejects backup links that are not 1688 product URLs", () => {
    const database = createDatabase();
    const saved = saveSelectedProduct(database, input(), "backup-links-invalid", new Date());

    expect(() => updateProductSelectionBackupLinks(database, saved.item.selectionId, {
      backupSupplierProductUrls: ["https://us.shein.com/example-p-2002.html"],
    }, new Date())).toThrow("1688 product detail URL");
    expect(() => updateProductSelectionBackupLinks(database, saved.item.selectionId, {
      backupSupplierProductUrls: "https://detail.1688.com/offer/2002.html",
    }, new Date())).toThrow("backup supplier links as a list");
    expect(() => updateProductSelectionBackupLinks(database, "missing-selection", {
      backupSupplierProductUrls: [],
    }, new Date())).toThrow("does not exist");
    expect(() => updateProductSelectionBackupLinks(database, saved.item.selectionId, {
      backupSupplierProductUrls: Array.from({ length: 11 }, (_value, index) => `https://detail.1688.com/offer/30${index}.html`),
    }, new Date())).toThrow("at most 10 backup supplier links");
  });

  test("backfills the backup link column for selections saved before it existed", async () => {
    const database = createDatabase();
    const saved = saveSelectedProduct(database, input(), "backup-links-backfill", new Date());
    updateProductSelectionBackupLinks(database, saved.item.selectionId, {
      backupSupplierProductUrls: ["https://detail.1688.com/offer/2002.html"],
    }, new Date());
    database.exec("ALTER TABLE product_selections DROP COLUMN backup_supplier_product_urls_json");

    migrateProductSelections(database);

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
    expect(evaluation.calculations.suggestedSalePriceUsd).toBe(56.985294);
    expect(evaluation.calculations.competitorMargin).toBe(0.195502);
    expect(evaluation.recommendation).toEqual({
      recommended: false,
      failedChecks: ["purchase_price", "competitor_margin"],
    });
  });

  test("bootstraps the default forwarder on an empty database", () => {
    const database = createDatabase();
    const directory = readForwarderDirectory(database);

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
    const database = createDatabase();
    const saved = saveSelectedProduct(database, input({
      category: "women_shoes",
      supplierPriceCny: 51,
      weightKg: 0.8,
      competitorPriceUsd: 34,
    }), "forwarder-upgrade", new Date());
    const before = await getProductSelection(database, saved.item.selectionId);

    // 退回升级前的形态：没有货代表，选品记录也不带货代。
    database.exec("ALTER TABLE product_selections DROP COLUMN forwarder_id");
    database.exec("DROP TABLE selection_settings");
    database.exec("DROP TABLE forwarders");

    migrateProductSelections(database, new Date("2026-09-21T00:00:00.000Z"));

    const after = await getProductSelection(database, saved.item.selectionId);
    expect(after?.forwarderId).toBeNull();
    expect(after?.forwarder).toMatchObject({ name: "默认货代", isPrimary: true });
    expect(after?.calculations).toEqual(before?.calculations);
    expect(after?.recommendation).toEqual(before?.recommendation);
  });

  test("validates forwarder names and quotes", () => {
    const database = createDatabase();
    const created = createForwarder(database, {
      name: " 林小姐 ",
      internationalFreightCnyPerKg: 118,
      packingFeeCny: 5,
      operationFeeCny: 2,
      lastMileFeeCny: 45,
    }, new Date("2026-09-21T00:00:00.000Z"));
    expect(created).toMatchObject({ name: "林小姐", operationFeeCny: 2, enabled: true, isPrimary: false });

    expect(() => createForwarder(database, {
      name: "林小姐",
      internationalFreightCnyPerKg: 100,
      packingFeeCny: 0,
      operationFeeCny: 0,
      lastMileFeeCny: 0,
    }, new Date())).toThrow("already exists");
    expect(() => createForwarder(database, {
      name: " ",
      internationalFreightCnyPerKg: 100,
      packingFeeCny: 0,
      operationFeeCny: 0,
      lastMileFeeCny: 0,
    }, new Date())).toThrow("forwarder name");
    expect(() => createForwarder(database, {
      name: "零运费",
      internationalFreightCnyPerKg: 0,
      packingFeeCny: 0,
      operationFeeCny: 0,
      lastMileFeeCny: 0,
    }, new Date())).toThrow("positive international freight per kilogram");
    expect(() => createForwarder(database, {
      name: "负操作费",
      internationalFreightCnyPerKg: 100,
      packingFeeCny: 0,
      operationFeeCny: -1,
      lastMileFeeCny: 0,
    }, new Date())).toThrow("non-negative operation fee");
  });

  test("recalculates stored selections when a forwarder quote changes", async () => {
    const database = createDatabase();
    const saved = saveSelectedProduct(database, input(), "forwarder-recalc", new Date());
    const directory = readForwarderDirectory(database);
    const primary = directory.items[0]!;
    expect(saved.item.forwarderId).toBeNull();
    expect(saved.item.calculations.totalCostCny).toBe(120);

    updateForwarder(database, primary.forwarderId, { internationalFreightCnyPerKg: 105 }, new Date());
    recalculateStoredSelections(database);

    const recalculated = await getProductSelection(database, saved.item.selectionId);
    expect(recalculated?.calculations.totalCostCny).toBe(118.5);
    expect(recalculated?.parameters.internationalFreightCnyPerKg).toBe(105);
  });

  test("compares every enabled forwarder and marks the primary and effective rows", async () => {
    const database = createDatabase();
    const saved = saveSelectedProduct(database, input(), "forwarder-compare", new Date());
    const added = createForwarder(database, {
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

    const reassigned = updateSelectedProduct(database, saved.item.selectionId, {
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

    const following = updateSelectedProduct(database, saved.item.selectionId, {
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

  test("rejects an unknown or disabled forwarder when a record picks one", () => {
    const database = createDatabase();
    const saved = saveSelectedProduct(database, input(), "forwarder-validation", new Date());
    const added = createForwarder(database, {
      name: "林小姐",
      internationalFreightCnyPerKg: 118,
      packingFeeCny: 5,
      operationFeeCny: 2,
      lastMileFeeCny: 45,
    }, new Date("2026-09-21T01:00:00.000Z"));
    updateForwarder(database, added.forwarderId, { enabled: false }, new Date());
    const changes = { supplierPriceCny: 40, weightKg: 0.3, suggestedSalePriceUsd: 50, marketingDiscountRate: 0.9 };

    expect(() => updateSelectedProduct(database, saved.item.selectionId, {
      ...changes,
      forwarderId: "missing-forwarder",
    }, new Date())).toThrow("Choose an enabled forwarder");
    expect(() => updateSelectedProduct(database, saved.item.selectionId, {
      ...changes,
      forwarderId: added.forwarderId,
    }, new Date())).toThrow("Choose an enabled forwarder");
  });

  test("keeps a disabled forwarder's saved records calculable but out of the comparison", async () => {
    const database = createDatabase();
    const added = createForwarder(database, {
      name: "林小姐",
      internationalFreightCnyPerKg: 118,
      packingFeeCny: 5,
      operationFeeCny: 2,
      lastMileFeeCny: 45,
    }, new Date("2026-09-21T01:00:00.000Z"));
    const saved = saveSelectedProduct(database, { ...input(), forwarderId: added.forwarderId }, "disabled-forwarder", new Date());
    expect(saved.item.calculations.totalCostCny).toBe(127.4);

    updateForwarder(database, added.forwarderId, { enabled: false }, new Date());
    recalculateStoredSelections(database);

    const stored = (await listProductSelections(database, {})).items[0]!;
    expect(stored.forwarder).toEqual({ forwarderId: added.forwarderId, name: "林小姐", isPrimary: false });
    expect(stored.calculations.totalCostCny).toBe(127.4);
    expect(stored.forwarderComparison?.map((entry) => entry.name)).toEqual(["默认货代"]);
    expect(() => updateForwarder(database, readForwarderDirectory(database).items[0]!.forwarderId, { enabled: false }, new Date()))
      .toThrow("primary forwarder cannot be disabled");
  });

  test("follows a new primary forwarder for records without an explicit one", async () => {
    const database = createDatabase();
    const saved = saveSelectedProduct(database, input(), "primary-follow", new Date());
    const added = createForwarder(database, {
      name: "林小姐",
      internationalFreightCnyPerKg: 118,
      packingFeeCny: 5,
      operationFeeCny: 2,
      lastMileFeeCny: 45,
    }, new Date("2026-09-21T01:00:00.000Z"));

    setPrimaryForwarder(database, added.forwarderId, new Date());
    recalculateStoredSelections(database);

    const stored = await getProductSelection(database, saved.item.selectionId);
    expect(stored?.forwarderId).toBeNull();
    expect(stored?.forwarder).toEqual({ forwarderId: added.forwarderId, name: "林小姐", isPrimary: true });
    expect(stored?.calculations.totalCostCny).toBe(127.4);
  });
});

function createDatabase(now = new Date("2026-09-21T00:00:00.000Z")) {
  const database = new DatabaseSync(":memory:");
  migrateProductSelections(database, now);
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
