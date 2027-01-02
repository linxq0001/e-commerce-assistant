import { performanceReport,applyFeedback } from "../shoe-performance.js";
import { createHash } from "node:crypto";
import type { SchemaDatabase } from "../../../db/schema-db.js";
import {
  createSeededAutoSelectionRun,
  getAutoSelectionRun,
  parseCompetitorImportCsv,
  type ImportedCompetitorSeedInput,
} from "../auto-selection-store.js";
import { SelectionRequestError } from "../errors.js";
import type {
  SelectionStorePort,
  StoreMarketKeywordEntry,
  StoreMarketKeywordsResult,
  StoreTrendingProductsResult,
  SettlementFeedbackPort,
} from "../ports.js";
import { chinaDay, rankShoes, readBoards, type Boards } from "./shoe-market.js";

async function orderEvidence(database: SchemaDatabase, port?: SettlementFeedbackPort) {
  const result = new Map<string, number>();
  if (!port) return result;
  const codes = await database.query<{ code: string; type: string }>(`
    SELECT ps.product_code AS code,MIN(ac.shoe_type) AS type
    FROM auto_selection_candidates ac JOIN product_selections ps ON ps.selection_id=ac.promoted_selection_id
    WHERE ac.category='women_shoes' AND ac.shoe_type IS NOT NULL AND ac.shoe_type <> 'other'
    GROUP BY ps.product_code HAVING COUNT(DISTINCT ac.shoe_type)=1`);
  if (!codes.length) return result;
  const types = new Map(codes.map((row) => [row.code, row.type]));
  // 结算接口的已匹配历史订单，不把未匹配商品视作零单。
  for (const order of await port.fetchOrderProfits().catch(() => [])) {
    const type = types.get(order.productCode);
    if (type && order.orderCount > 0) result.set(type, (result.get(type) ?? 0) + order.orderCount);
  }
  return result;
}

function candidates(current: Boards, history: Boards[], orders: Map<string, number>, now: Date, csv: string, groups:Awaited<ReturnType<typeof performanceReport>>["groups"]) {
  const list: { seed: ImportedCompetitorSeedInput; sources: Set<string>; detail: string; score: number }[] = [];
  const ids = new Map<string, (typeof list)[number]>();
  function add(seed: ImportedCompetitorSeedInput, source: string, detail: string, score: number) {
    const keys = [
      "id:" + seed.productId?.toLowerCase(),
      "url:" + seed.canonicalUrl.split("?")[0],
      "image:" + seed.mainImageUrl.split("?")[0],
    ];
    if (seed.productRelationId) keys.push("spu:" + seed.productRelationId);
    const existing = keys.map((key) => ids.get(key)).find(Boolean);
    const entry = existing ?? { seed, sources: new Set<string>(), detail, score };
    entry.sources.add(source);
    for (const key of keys) ids.set(key, entry);
    if (!existing) list.push(entry);
  }
  for (const { item, detail, score } of applyFeedback(rankShoes(current, history, orders, now),groups)) {
    add(
      {
        productId: item.id,
        canonicalUrl: item.url,
        mainImageUrl: item.image,
        title: item.title,
        productRelationId: item.relation,
        reviewCount: item.reviews,
        priceUsd: item.price && item.price > 0 ? item.price : 25,
        priceEstimated: !(item.price && item.price > 0),
        sourceKeyword: "channel:market_ranking",
      },
      "商品榜 #" + item.rank + " " + item.id,
      detail,
      score,
    );
  }
  const extra = csv.trim() ? parseCompetitorImportCsv(csv, true) : [];
  if (csv.trim() && !extra.length)
    throw new SelectionRequestError("invalid_request", "补充竞品 CSV 无有效行", 400);
  const extraItems: Boards["items"] = extra.map((seed) => ({
    id: seed.productId!,
    title: seed.title,
    rank: 0,
    url: seed.canonicalUrl,
    image: seed.mainImageUrl,
    price: null,
    reviews: seed.reviewCount ?? 0,
    relation: "",
    terms: seed.sourceKeyword ? [seed.sourceKeyword] : [],
  }));
  const extraSeeds = new Map(extraItems.map((item, i) => [item, extra[i]!]));
  for (const { item, score, detail } of applyFeedback(rankShoes({ ...current, items: extraItems }, [], orders, now),groups)) {
    const seed = extraSeeds.get(item)!;
    if (!/^https:\/\/us\.shein\.com\//i.test(seed.canonicalUrl))
      throw new SelectionRequestError("invalid_request", "补充竞品需为美国站", 400);
    add(
      {
        ...seed,
        priceEstimated: !seed.priceUsd,
        priceUsd: seed.priceUsd || 25,
        sourceKeyword: seed.sourceKeyword || "csv-import",
      },
      "CSV " + (seed.sourceKeyword || seed.productId),
      detail,
      score,
    );
  }
  // 每五席留一席给补充来源。任何一路不足均由其余队列补足。
  const primary = list.filter((x) => x.seed.sourceKeyword === "channel:market_ranking"),
    other = list.filter((x) => x.seed.sourceKeyword !== "channel:market_ranking");
  const queue: typeof list = [];
  while (primary.length || other.length) queue.push(...primary.splice(0, 4), ...other.splice(0, 1));
  return queue.map(({ seed, sources, score, detail }, i) => ({
    ...seed,
    rankSignal:
      "shoe:" +
      String(i + 1).padStart(5, "0") +
      "|机会 " +
      score +
      "/100 · " +
      detail +
      " · 来源 " +
      [...sources].join("、") +
      " · 店铺 " +
      current.stores.join("、"),
  }));
}

export async function createShoeMarketRun(
  database: SchemaDatabase,
  body: Record<string, unknown>,
  now: Date,
  port?: SettlementFeedbackPort,
) {
  if (body.category !== "women_shoes")
    throw new SelectionRequestError("invalid_request", "仅适用于美国站女鞋", 400);
  const current = readBoards(body.market, now);
  const key = "shoe-us:" + chinaDay(now);
  const orders = await orderEvidence(database, port);
  const csv = typeof body.csvText === "string" ? body.csvText : "";
  const supplement = createHash("sha256").update(csv.trim()).digest("hex");
  return database.transaction(async (tx, client) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('shoe-us-daily'))");
    // 让现有入池及任务操作使用同一连接，失败时连同当日快照一起回滚。
    const scoped: SchemaDatabase = { ...database, ...tx, transaction: (fn) => fn(tx, client) };
    const rows = await tx.query<{ id: string; data: string }>(
      `
      SELECT snapshot_id AS id,items_json AS data FROM auto_selection_market_ranking_snapshots
      WHERE category='women_shoes' AND snapshot_id LIKE 'shoe-us:%' AND snapshot_id <= $1
      ORDER BY snapshot_id DESC LIMIT 30`,
      [key],
    );
    const history: Boards[] = [];
    for (const row of rows) {
      const saved = JSON.parse(row.data) as { boards: Boards; runId: string; supplement: string };
      if (row.id !== key) {
        history.push(saved.boards);
        continue;
      }
      const old = saved.boards;
      if (
        saved.supplement !== supplement ||
        JSON.stringify({ ...old, stores: [] }) !== JSON.stringify({ ...current, stores: [] })
      )
        throw new SelectionRequestError("conflict", "今日已锁定有效快照，榜单、补充竞品或目标不同，未覆盖", 409);
      const run = await getAutoSelectionRun(scoped, saved.runId);
      if (!run) throw new SelectionRequestError("conflict", "今日批次已清理，不重复寻源", 409);
      const store = current.stores[0]!;
      if (!old.stores.includes(store)) {
        old.stores.push(store);
        await tx.execute("UPDATE auto_selection_market_ranking_snapshots SET items_json=$1 WHERE snapshot_id=$2", [
          JSON.stringify(saved),
          key,
        ]);
        await tx.execute("UPDATE auto_selection_candidates SET rank_signal=rank_signal || $1 WHERE run_id=$2", [
          "、" + store,
          saved.runId,
        ]);
      }
      return run;
    }
    if (history.some((h) => h.end > current.end))
      throw new SelectionRequestError("conflict", "统计期早于已接收快照，未创建任务", 409);
    const seeds = candidates(current, history, orders, now, csv,(await performanceReport(scoped,30,false,now)).groups);
    const run = await createSeededAutoSelectionRun(
      scoped,
      {
        sourceKeywordDefault: "channel:market_ranking",
        rankingTypeDefault: "manual",
        configBody: {
          ...body,
          maxCompetitors: current.target,
          keywords: [],
          channels: [],
          scheduleConfig: { enabled: false },
        },
        seeds,
      },
      now,
    );
    await tx.execute(
      `INSERT INTO auto_selection_market_ranking_snapshots
      (snapshot_id,category,statistics_period,items_json,created_at) VALUES ($1,'women_shoes',$2,$3,$4)`,
      [
        key,
        current.start + "/" + current.end,
        JSON.stringify({ boards: current, runId: run.runId, supplement }),
        now.toISOString(),
      ],
    );
    return run;
  });
}

// 店铺端口未返回展示总数，短榜只能走人工核对总数的 CSV 入口。
export async function storeBoards(port: SelectionStorePort, store: unknown, target: unknown, now: Date) {
  if (typeof store !== "string" || !store.trim() || !port.fetchSheinTrendingProducts)
    throw new SelectionRequestError("invalid_request", "请选择已绑定店铺", 400);
  const options = { category: "women_shoes", site: "US" as const, limit: 200 };
  const goods = await port.fetchSheinTrendingProducts(store, options);
  const terms = await port.fetchSheinMarketKeywords(store, options);
  function meta(result: StoreMarketKeywordsResult | StoreTrendingProductsResult) {
    const dates = result.statisticsPeriod.match(/\d{4}[-/]\d{2}[-/]\d{2}/g);
    const collected = new Date(result.collectedAt);
    if (
      !dates ||
      dates.length !== 2 ||
      !/^(Women Shoes|女士鞋子)$/i.test(result.categoryLabel.trim()) ||
      !Number.isFinite(collected.getTime()) ||
      chinaDay(collected) !== chinaDay(now)
    )
      throw new SelectionRequestError("invalid_request", "店铺榜单缺少可比统计期、当日采集时间或女鞋类目", 400);
    return {
      site: result.site,
      category: "women_shoes",
      start: dates[0]!.replaceAll("/", "-"),
      end: dates[1]!.replaceAll("/", "-"),
      total: 200,
    };
  }
  function words(rows: StoreMarketKeywordEntry[], kind: StoreMarketKeywordEntry["rankingType"]) {
    if (rows.some((w) => w.rankingType !== kind))
      throw new SelectionRequestError("invalid_request", "词榜类型错误", 400);
    return {
      ...meta(terms),
      csv: rows.map((w) => ({
        rank: String(w.rank),
        original_search_term: w.keyword,
        category: w.category,
        search_popularity: w.searchPopularity,
        search_growth_rate: w.searchGrowthRate,
      })),
    };
  }
  return {
    store,
    target,
    products: {
      ...meta(goods),
      csv: goods.items.map((i) => ({
        rank: String(i.rank),
        product_id: i.productId,
        title: i.title,
        image_url: i.mainImageUrl,
        product_url: i.productUrl,
        keywords: i.keywords.join("|"),
        price_usd: String(i.priceUsd ?? ""),
        review_count: String(i.reviewCount),
        category: i.category,
      })),
    },
    popular: words(terms.popular, "popular"),
    rising: words(terms.fastGrowing, "fast_growing"),
  };
}
