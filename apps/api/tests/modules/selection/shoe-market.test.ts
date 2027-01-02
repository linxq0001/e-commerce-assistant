import { createSchemaDatabase } from "../../../src/db/schema-db.js";
import { processAutoSelectionRuns } from "../../../src/modules/selection/auto-selection-runner.js";
import { storeBoards } from "../../../src/modules/selection/radar/shoe-market-run.js";
import { expect, test, vi } from "vitest";
import { createApiApp } from "../../../src/app.js";
import { createIsolatedTestDatabase } from "../../helpers/test-db.js";
import { marketTrend, readBoards, rankShoes } from "../../../src/modules/selection/radar/shoe-market.js";

const words =
  "rank,original_search_term,search_popularity,search_growth_rate\n1,black ballet flats,100-200,+35%\n2,shoes,500,-6%";
const products =
  "rank,product_id,title,image_url,keywords\n" +
  Array.from(
    { length: 6 },
    (_, i) =>
      `${i + 1},9000000${i},Women ${i === 5 ? "Boots" : "Ballet Flats"},https://example.com/${i}.png,black ballet flats|shoes`,
  ).join("\n");
const board = (csv: string, total: number) => ({
  site: "US",
  category: "women_shoes",
  start: "2026-12-20",
  end: "2026-12-26",
  total,
  csv,
});
const bundle = {
  store: "鞋01",
  products: board(products, 6),
  popular: board(words, 2),
  rising: board(words, 2),
  target: 10,
};
const now = new Date("2026-12-28T02:00:00Z");

test("validates full boards, keeps signed intervals and credits a phrase only once", () => {
  for (const changes of [
    { site: "UK" },
    { category: "bags" },
    { start: "2026-12-19" },
    { total: 3 },
    { csv: words.replace("2,", "1,") },
  ]) {
    expect(() => readBoards({ ...bundle, rising: { ...bundle.rising, ...changes } }, now)).toThrow();
  }
  const current = readBoards(bundle, now);
  const first = rankShoes(current, [], new Map(), now)[0]!;
  expect(first.detail).toContain("100-200");
  expect(first.detail).toContain("+35%");
  expect(first.detail).toContain("-6%");
  expect(first.detail).toContain("出单待核");
  expect(first.detail).toContain("证据不足");
  expect(first.points.popular).toBeNull();
  expect(first.points.rising).toBe(20);
  expect(rankShoes(current, [], new Map([["flat_heel", 3]]), now)[0]!.points.orders).toBe(15);
});

test("trends require distinct comparable periods", () => {
  expect(marketTrend(1, [])).toBe("证据不足");
  expect(marketTrend(10, [null])).toBe("新入榜");
  expect(marketTrend(10, [42])).toBe("快速上升");
  expect(marketTrend(12, [11, 10])).toBe("持续下降");
  expect(marketTrend(10, [11, 12])).toBe("持续热销");
});

test("one shared daily run, cap four per shoe type and preserve previous on invalid input", async () => {
  const db = await createIsolatedTestDatabase("shoe_market_test");
  try {
    const app = createApiApp({ dbCtx: db.ctx, mediaDir: "/tmp", now: () => now });
    const post = (market: object) =>
      app.request("/api/selection/auto-selection/runs/import-competitors", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ category: "women_shoes", market }),
      });
    const first = await post(bundle);
    expect(first.status, await first.clone().text()).toBe(201);
    const { item } = (await first.json()) as { item: { runId: string; progress: { passedCompetitors: number } } };
    expect(item.progress.passedCompetitors).toBe(5);
    expect(await (await post({ ...bundle, store: "鞋07" })).json()).toMatchObject({ item: { runId: item.runId } });
    expect((await post({ ...bundle, popular: board(words, 3) })).status).toBe(400);
    expect((await post({ ...bundle, target: 21 })).status).toBe(400);
    expect((await post({ ...bundle, target: 11 })).status).toBe(409);
    const rows = await db.ctx.pool.query(
      "SELECT rank_signal FROM selection.auto_selection_candidates WHERE filter_status='passed'",
    );
    expect(rows.rows).toHaveLength(5);
    expect(rows.rows[0].rank_signal).toContain("鞋07");
    const search = vi.fn<(_: { imageUrl: string }) => Promise<never[]>>().mockResolvedValue([]);
    await processAutoSelectionRuns(
      createSchemaDatabase(db.ctx.pool, "selection"),
      now,
      {
        createBatch: vi.fn(),
        getBatch: vi.fn(),
        searchSheinCompetitors: vi.fn(),
        search1688ByImage: search,
      },
      { throttleMs: 0, candidateBatchSize: 1, vlmReviewer: null },
    );
    expect(search.mock.calls[0]?.[0].imageUrl).toBe("https://example.com/0.png");
  } finally {
    await db.cleanup();
  }
});

test("bound store requires complete ranks and a dated matching period", async () => {
  const meta = {
    site: "US" as const,
    categoryLabel: "Women Shoes",
    statisticsPeriod: "2026/12/20 ~ 2026/12/26",
    collectedAt: now.toISOString(),
  };
  const makeWords = (rankingType: "popular" | "fast_growing") =>
    Array.from({ length: 200 }, (_, i) => ({
      rank: i + 1,
      keyword: "black shoes " + i,
      translation: "",
      category: "Women Shoes",
      searchPopularity: "12-40",
      searchGrowthRate: "-20%",
      rankingType,
    }));
  const items = makeWords("popular").map((w, i) => ({
    rank: i + 1,
    productId: String(8000000 + i),
    title: "Women Sneakers",
    mainImageUrl: "https://img.example.com/" + i,
    keywords: [w.keyword],
    category: "Women Shoes",
    priceUsd: null,
    productUrl: "",
    salesTrend: "",
    reviewCount: 0,
  }));
  const source = {
    listStores: vi.fn(),
    fetchSheinTrendingProducts: async () => ({ ...meta, items }),
    fetchSheinMarketKeywords: async () => ({
      ...meta,
      popular: makeWords("popular"),
      fastGrowing: makeWords("fast_growing"),
    }),
  };
  const db = await createIsolatedTestDatabase("shoe_market_store");
  try {
    const app = createApiApp({ dbCtx: db.ctx, mediaDir: "/tmp", selectionStorePort: source, now: () => now });
    const response = await app.request("/api/selection/auto-selection/runs/trending-products", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ category: "women_shoes", storeId: "鞋01", threeBoards: true, target: 15 }),
    });
    expect(response.status, await response.clone().text()).toBe(201);
    expect(await response.json()).toMatchObject({ item: { progress: { passedCompetitors: 4 } } });
  } finally {
    await db.cleanup();
  }
  const load = async () => readBoards(await storeBoards(source, "鞋01", 15, now), now);
  expect((await load()).items).toHaveLength(200);
  items[0]!.category = "Women Shoes / Shoe Accessories";
  await expect(load()).rejects.toThrow();
  items[0]!.category = "Women Shoes";
  meta.statisticsPeriod = "Current Window";
  await expect(load()).rejects.toThrow();
  meta.statisticsPeriod = "2026/12/20 ~ 2026/12/26";
  items.pop();
  await expect(load()).rejects.toThrow();
});

test("distinct daily windows and evidence exclusions", () => {
  const current = readBoards(bundle, now);
  const yesterday = { ...current, start: "2026-12-19", end: "2026-12-25" };
  const earlier = { ...yesterday, start: "2026-12-18", end: "2026-12-24" };
  const firstItem = current.items[0]!;
  const falling = { ...current, items: current.items.map((x, i) => (i === 0 ? { ...firstItem, rank: 3 } : x)) };
  const middle = { ...yesterday, items: yesterday.items.map((x, i) => (i === 0 ? { ...firstItem, rank: 2 } : x)) };
  expect(
    rankShoes(falling, [middle, middle, earlier], new Map(), now).find((r) => r.item.id === firstItem.id)?.trend,
  ).toBe("持续下降");
  expect(rankShoes(current, [current], new Map(), now)[0]?.trend).toBe("证据不足");
  expect(rankShoes(current, [yesterday], new Map(), now)[0]?.trend).toBe("持续热销");
  for (const term of ["shoes", "Nike shoes", "clearance boots"]) {
    const changed = readBoards(
      JSON.parse(JSON.stringify(bundle).replaceAll("black ballet flats", term + " for women")),
      now,
    );
    expect(rankShoes(changed, [], new Map(), now)[0]!.points).toMatchObject({ popular: null, rising: null });
  }
});

test("seven stores share one ranked queue, independent sources and a new comparable day", async () => {
  const db = await createIsolatedTestDatabase("shoe_market_days");
  try {
    let day = new Date(now);
    const app = createApiApp({
      dbCtx: db.ctx,
      mediaDir: "/tmp",
      now: () => day,
      selectionSettlementFeedbackPort: {
        fetchReturns: vi.fn(),
        fetchOrderProfits: async () => [
          { productCode: "ORDERED", orderCount: 3, revenueCny: 150, netProfitCny: 25, netMarginPct: 16 },
        ],
      },
    });
    const rows = ["Ballet Flats", "Sneakers", "Boots", "Sandals", "Slippers"].flatMap((type, index) =>
      Array.from({ length: 5 }, (_, j) =>
        [
          index * 5 + j + 1,
          index * 5 + j + 10000000,
          "Women " + type,
          "https://example.com/" + (index * 5 + j) + ".png",
          index === 4 && j === 4 ? "black ballet flats" : "shoes",
        ].join(","),
      ),
    );
    const csvText =
      "url,title,priceUsd,imageUrl,reviews,keyword\nhttps://us.shein.com/shoes-p-10000024.html,Women Slippers,999,https://example.com/a.png,15,platform\nhttps://us.shein.com/shoes-p-88888888.html,Women Boots,,https://example.com/b.png,15,winter";
    const post = (store: string, start = "2026-12-20", end = "2026-12-26") => {
      const dated = (b: typeof bundle.products) => ({ ...b, start, end });
      const market = {
        ...bundle,
        store,
        products: dated(board("rank,product_id,title,image_url,keywords\n" + rows.join("\n"), 25)),
        popular: dated(bundle.popular),
        rising: dated(bundle.rising),
      };
      return app.request("/api/selection/auto/runs/import-competitors", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ category: "women_shoes", market, csvText }),
      });
    };
    for (const response of await Promise.all(Array.from({ length: 7 }, (_, i) => post("鞋0" + (i + 1)))))
      expect(response.status).toBe(201);
    const first = await db.ctx.pool.query<{ rank_signal: string; run_id: string; competitor_product_id: string }>(
      "SELECT * FROM selection.auto_selection_candidates WHERE filter_status='passed' ORDER BY rank_signal",
    );
    expect(first.rows).toHaveLength(10);
    expect(new Set(first.rows.map((r) => r.run_id)).size).toBe(1);
    expect(first.rows[0]?.competitor_product_id).toBe("10000024");
    expect(first.rows[0]?.rank_signal).toContain("CSV platform");
    expect(first.rows[4]?.competitor_product_id).toBe("88888888");
    expect(first.rows[4]?.rank_signal).toContain("季节10/10");
    await db.ctx.pool.query(`INSERT INTO selection.product_selections
     (selection_id,category,product_code,supplier_product_url,supplier_price_cny,shipping_cost_cny,weight_kg,
      competitor_product_url,competitor_price_usd,parameters_json,calculations_json,recommendation_json,decision,idempotency_key,request_sha256,created_at,updated_at)
      VALUES ('prev','women_shoes','ORDERED','supplier',30,0,0.5,'competitor',25,'{}','{}','{}','selected','prev','prev','2026-12-01','2026-12-01')`);
    await db.ctx.pool.query(
      "UPDATE selection.auto_selection_candidates SET promoted_selection_id='prev',shoe_type='boot',review_status='promoted' WHERE competitor_product_id='88888888'",
    );
    day = new Date(day.getTime() + 86400000);
    expect((await post("鞋01", "2026-12-18", "2026-12-24")).status).toBe(409);
    expect((await post("鞋01", "2026-12-21", "2026-12-27")).status).toBe(201);
    expect(
      (
        await db.ctx.pool.query(
          "SELECT * FROM selection.auto_selection_candidates WHERE rank_signal LIKE '%同类 3 单%' AND rank_signal LIKE '%持续热销%'",
        )
      ).rowCount,
    ).toBeGreaterThan(0);
    expect(
      (await db.ctx.pool.query("SELECT * FROM selection.auto_selection_market_ranking_snapshots")).rowCount,
    ).toBe(2);
  } finally {
    await db.cleanup();
  }
});

test("shoe decisions persist independently of candidates, protect held items and count only choices", async () => {
  const db = await createIsolatedTestDatabase("shoe_review");
  try {
    const app = createApiApp({ dbCtx: db.ctx, mediaDir: "/tmp", now: () => now });
    const post = (path: string, body: object) =>
      app.request("/api/selection/auto/" + path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    await post("runs/import-competitors", { category: "women_shoes", market: bundle });
    const today = async () => (await app.request("/api/selection/auto/shoe-day")).json();
    expect(await today()).toMatchObject({ target: 10, selected: 0, remaining: 10 });
    const ids = await db.ctx.pool.query(
      "SELECT candidate_id FROM selection.auto_selection_candidates ORDER BY competitor_product_id",
    );
    const path = (i: number) => "candidates/" + ids.rows[i].candidate_id;
    expect((await post(path(0) + "/reject", { reason: "craft_unsupported" })).status).toBe(400);
    const blocked = await post(path(0) + "/reject", { reason: "infringement", confirmed: true });
    expect(await blocked.json()).toMatchObject({ item: { shoeBlocked: true, rejectionReason: "infringement" } });
    expect(
      (
        await db.ctx.pool.query(
          "SELECT count(*)::int AS n FROM selection.auto_selection_candidates WHERE rejection_reason='infringement'",
        )
      ).rows[0].n,
    ).toBe(0);
    expect((await post(path(1) + "/reject", { reason: "temporary" })).status).toBe(200);
    expect(await (await post(path(2) + "/hold", { note: "需核对尺码" })).json()).toMatchObject({
      item: { shoeReviewNote: "需核对尺码", reviewStatus: "pending" },
    });
    expect((await post(path(2) + "/reject", { batch: true })).status).toBe(409);
    await db.ctx.pool.query("DELETE FROM selection.auto_selection_candidates");
    const result = await post("runs/import-competitors", {
      category: "women_shoes",
      csvText:
        "url,title,imageUrl,reviews\n" +
        [0, 1]
          .map(
            (i) =>
              "https://us.shein.com/shoe-p-9000000" +
              i +
              ".html,Women Ballet Flats,https://example.com/" +
              i +
              ".png,20",
          )
          .join("\n"),
    });
    expect(await result.json()).toMatchObject({ item: { progress: { passedCompetitors: 1 } } });
  } finally {
    await db.cleanup();
  }
});

test("Beijing daily target deduplicates promoted styles and survives clearing linked runs", async () => {
  const db = await createIsolatedTestDatabase("shoe_choices");
  try {
    const app = createApiApp({ dbCtx: db.ctx, mediaDir: "/tmp", now: () => now });
    const response = await app.request("/api/selection/auto/runs/import-competitors", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ category: "women_shoes", market: bundle }),
    });
    expect(response.status).toBe(201);
    const selection = createSchemaDatabase(db.ctx.pool, "selection");
    const { migrateShoeReview, shoeDay } = await import("../../../src/modules/selection/shoe-review.js");
    await selection.execute(`UPDATE auto_selection_candidates SET review_status='promoted', promoted_selection_id=candidate_id,
      product_relation_id='same-style', updated_at='2026-12-28T15:59:59.000Z'`);
    await migrateShoeReview(selection);
    await selection.execute("DELETE FROM auto_selection_candidates");
    expect(await shoeDay(selection, now)).toMatchObject({ selected: 1, remaining: 9 });
    expect(await shoeDay(selection, new Date("2026-12-28T16:00:00Z"))).toMatchObject({
      selected: 0,
      target: null,
    });
  } finally {
    await db.cleanup();
  }
});
