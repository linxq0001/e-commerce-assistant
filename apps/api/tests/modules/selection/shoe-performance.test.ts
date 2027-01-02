import { expect, test } from "vitest";
import { createIsolatedTestDatabase } from "../../helpers/test-db.js";
import { createSchemaDatabase } from "../../../src/db/schema-db.js";
import { saveSelectedProduct } from "../../../src/modules/selection/product-selection.js";
import { shoeFlow } from "../../../src/modules/selection/shoe-publishing.js";
import {
  performanceReport,
  savePerformance,
  applyFeedback,
} from "../../../src/modules/selection/shoe-performance.js";
test("seven stores deduplicate daily facts, protect small samples and retain auditable feedback", async () => {
  const handle = await createIsolatedTestDatabase("shoe_performance");
  try {
    const db = createSchemaDatabase(handle.ctx.pool, "selection"),
      now = new Date("2027-01-02T03:00:00Z");
    const { item } = await saveSelectedProduct(
      db,
      {
        forwarderId: "forwarder-default",
        category: "women_shoes",
        productCode: "BOOT",
        supplierProductUrl: "https://detail.1688.com/offer/88001122.html",
        supplierPriceCny: 38,
        shippingCostCny: 0,
        weightKg: 0.48,
        competitorProductUrl: "https://us.shein.com/Boots-p-77889900.html",
        competitorPriceUsd: 27.99,
      },
      "local5",
      now,
    );
    const selectionId = item.selectionId,
      stores = Array.from({ length: 7 }, (_, i) => ({ storeId: "s" + i, status: "published", draftId: "d" + i }));
    await db.execute("UPDATE product_selections SET publishing_result_json=$1 WHERE selection_id=$2", [
      JSON.stringify({ ...shoeFlow(item, "黑色36"), stores, templateId: "master" }),
      selectionId,
    ]);
    const rows = stores.map(({ storeId }) => ({
      storeId,
      selectionId,
      date: "2027-01-02",
      listed: "2026-12-01",
      supplier: "factory",
      style: "boot",
      views: 1000,
      clicks: 100,
      carts: 20,
      orders: 6,
      units: 8,
      returns: 1,
      revenue: 1400,
      purchase: 320,
      logistics: 800,
      loss: 20,
    }));
    const save = (body: object) => savePerformance(db, body, now);
    const read = (days = 7) => performanceReport(db, days, false, now);
    await expect(save({ rows: [rows[0], { ...rows[1], storeId: "foreign" }] })).rejects.toThrow();
    expect((await read()).items[0]?.total.days).toBe(0);
    await save({ rows });
    await save({ rows });
    await save({ rows: [{ ...rows[0], date: "2026-12-26" }] });
    const report = await read(30),
      product = (await read()).items[0]!;
    expect(product.total).toMatchObject({
      views: 7000,
      orders: 42,
      profit: 1820,
      ctr: 0.1,
      conversion: 0.06,
      level: "潜力款",
    });
    expect(product.total.delta).toBeCloseTo(1820 - item.calculations.targetGrossProfitCny * 56);
    expect((await read(14)).items[0]?.total.views).toBe(8000);
    expect(
      applyFeedback(
        [
          { type: "flat_heel", score: 20, detail: "a" },
          { type: "boot", score: 19, detail: "b" },
        ],
        report.groups,
      )[0],
    ).toMatchObject({ type: "boot", detail: expect.stringContaining("原始") });
    const { createShoeMarketRun } = await import("../../../src/modules/selection/radar/shoe-market-run.js");
    const board = (csv: string) => ({
      site: "US",
      category: "women_shoes",
      start: "2026-12-25",
      end: "2026-12-31",
      total: 2,
      csv,
    });
    const words = board(
      "rank,original_search_term,search_popularity,search_growth_rate\n1,black ballet flats,100-200,+35%\n2,shoes,500,-6%",
    );
    const products = board(
      "rank,product_id,title,image_url,keywords\n1,90000001,Women Ballet Flats,https://example.com/1.png,shoes\n2,90000002,Women Boots,https://example.com/2.png,shoes",
    );
    await createShoeMarketRun(
      db,
      {
        category: "women_shoes",
        market: { store: "shoe01", target: 10, products, popular: words, rising: words },
      },
      now,
    );
    const signals = await db.query<{ signal: string }>(
      "SELECT rank_signal AS signal FROM auto_selection_candidates ORDER BY rank_signal",
    );
    expect(signals[0]?.signal).toContain("同鞋型反馈 +4");
    await save({ rules: { ...report.rules, age: 90 } });
    expect((await read()).items[0]?.total.level).toBe("观察中");
    await save({ rules: report.rules });
    await save({ selectionId, action: "重点跟进", note: "核对库存" });
    expect((await read()).items[0]?.history[0]?.note).toBe("核对库存");
    await save({ rows: rows.map((r) => ({ ...r, revenue: 1, listed: r.date })) });
    expect((await read()).items[0]?.total.level).toBe("观察中");
    await save({ rows: rows.map((r) => ({ ...r, revenue: 1 })) });
    expect((await read()).items[0]?.total.level).toBe("淘汰预警");
    await save({ simulate: true, selectionId });
    expect((await read()).items[0]?.total.revenue).toBe(7);
  } finally {
    await handle.cleanup();
  }
});
