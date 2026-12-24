import type { NormalizedSignalItem, SignalSourceType } from "../connector-types.js";
import { parseCsvObjects, parseNumberOrRangeMid, parsePercentValue } from "./csv-utils.js";
import { parseSheinSearchRankingCsv, parseSheinTrendingProductsCsv } from "./shein-market-connector.js";

export type ThirdPartyImportFormat =
  | "auto"
  | "shein_popular_csv"
  | "shein_fast_growing_csv"
  | "shein_trending_csv"
  | "sellersprite_csv"
  | "kalodata_csv"
  | "fastmoss_csv"
  | "helium10_csv"
  | "supplier_1688_csv";

function firstNonEmpty(row: Record<string, string>, keys: readonly string[]): string {
  const lowerMap = new Map<string, string>();
  for (const [k, v] of Object.entries(row)) {
    lowerMap.set(k.toLowerCase().trim(), v);
  }
  for (const key of keys) {
    const val = lowerMap.get(key.toLowerCase());
    if (val && val.trim().length > 0) return val.trim();
  }
  return "";
}

export function detectThirdPartyFormat(headers: readonly string[]): ThirdPartyImportFormat {
  const joined = headers.map((h) => h.toLowerCase()).join("|");
  if (joined.includes("original_search_term") && joined.includes("search_growth_rate")) {
    return "shein_fast_growing_csv";
  }
  if (joined.includes("sellersprite") || joined.includes("aba") || joined.includes("月搜索量") || joined.includes("点击集中度")) {
    return "sellersprite_csv";
  }
  if (joined.includes("kalodata") || joined.includes("video_revenue") || joined.includes("creator_count") || joined.includes("达人数")) {
    return "kalodata_csv";
  }
  if (joined.includes("fastmoss") || joined.includes("tiktok_sales") || joined.includes("短视频销量")) {
    return "fastmoss_csv";
  }
  if (joined.includes("cerebro") || joined.includes("magnet") || joined.includes("helium") || joined.includes("cpr")) {
    return "helium10_csv";
  }
  if (joined.includes("1688") || joined.includes("offer_id") || joined.includes("供货价") || joined.includes("回头率")) {
    return "supplier_1688_csv";
  }
  return "sellersprite_csv";
}

export function parseThirdPartyCsvImport(
  csvText: string,
  requestedFormat: ThirdPartyImportFormat = "auto",
): { format: ThirdPartyImportFormat; sourceType: SignalSourceType; items: NormalizedSignalItem[] } {
  const rows = parseCsvObjects(csvText);
  if (rows.length === 0) {
    return { format: requestedFormat, sourceType: "third_party_import", items: [] };
  }
  const format = requestedFormat === "auto" ? detectThirdPartyFormat(Object.keys(rows[0]!)) : requestedFormat;

  if (format === "shein_popular_csv") {
    return { format, sourceType: "shein_market_analysis", items: parseSheinSearchRankingCsv(csvText, "popular") };
  }
  if (format === "shein_fast_growing_csv") {
    return { format, sourceType: "shein_market_analysis", items: parseSheinSearchRankingCsv(csvText, "fast_growing") };
  }
  if (format === "shein_trending_csv") {
    return { format, sourceType: "shein_market_analysis", items: parseSheinTrendingProductsCsv(csvText) };
  }

  const sourceType: SignalSourceType = format === "supplier_1688_csv" ? "supplier_1688_hot" : "third_party_import";
  const items: NormalizedSignalItem[] = [];

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    const rawTerm = firstNonEmpty(row, [
      "keyword", "search_term", "keyword phrase", "关键词", "搜索词",
      "title", "product_title", "product_name", "商品标题", "商品名称",
    ]);
    if (!rawTerm) continue;

    const translation = firstNonEmpty(row, ["translation", "english_term", "translated_keyword"]) || rawTerm;
    const rank = parseNumberOrRangeMid(firstNonEmpty(row, ["rank", "aba_rank", "排名", "bsr"]));
    const searchVolumeMid = parseNumberOrRangeMid(firstNonEmpty(row, [
      "search_volume", "monthly_search_volume", "search volume", "月搜索量", "searches", "search_popularity",
    ]));
    const growthRatePct = parsePercentValue(firstNonEmpty(row, [
      "growth_rate", "search_growth_rate", "growth", "月搜索量增长率", "增速", "gmv_growth_rate", "trend_pct",
    ]));
    const priceUsd = parseNumberOrRangeMid(firstNonEmpty(row, [
      "price", "price_usd", "avg_price", "售价", "均价", "sale_price",
    ]));
    const costCny = parseNumberOrRangeMid(firstNonEmpty(row, [
      "cost_cny", "unit_cost_cny", "supplier_price", "供货价", "采购价", "1688价格",
    ]));
    const topCoveragePct = parsePercentValue(firstNonEmpty(row, [
      "title_coverage", "top_competitor_coverage", "头部覆盖率", "title_density",
    ]));
    const brandConcentrationCr5 = parsePercentValue(firstNonEmpty(row, [
      "brand_concentration", "cr5", "品牌集中度", "click_share_top3",
    ]));
    const reviewCount = parseNumberOrRangeMid(firstNonEmpty(row, [
      "review_count", "reviews", "avg_reviews", "评论数",
    ]));
    const rating = parseNumberOrRangeMid(firstNonEmpty(row, ["rating", "avg_rating", "评分"]));
    const imageUrl = firstNonEmpty(row, ["image_url", "main_image_url", "主图", "image"]) || null;
    const detailUrl = firstNonEmpty(row, ["url", "product_url", "offer_url", "商品链接", "1688链接"]) || null;
    const categoryPath = firstNonEmpty(row, ["category", "category_path", "类目"]) || null;
    const offerId = firstNonEmpty(row, ["offer_id", "product_id", "asin", "goods_id"]) || `${format}-${index + 1}`;
    const moq = parseNumberOrRangeMid(firstNonEmpty(row, ["moq", "起订量"]));
    const repeatBuyerRate = parsePercentValue(firstNonEmpty(row, ["repeat_buyer_rate", "回头率"]));
    const shipWithinHours = parseNumberOrRangeMid(firstNonEmpty(row, ["ship_within_hours", "发货时效"]));
    const weightGrams = parseNumberOrRangeMid(firstNonEmpty(row, ["weight_grams", "重量g", "weight_g"]));
    const sizesRaw = firstNonEmpty(row, ["available_sizes", "sizes", "尺码"]);
    const availableSizes = sizesRaw ? sizesRaw.split(/[|;,/]/).map((s) => s.trim()).filter(Boolean) : [];

    const isSupplier = format === "supplier_1688_csv";
    const isProduct = !isSupplier && Boolean(detailUrl || imageUrl || priceUsd !== null);

    items.push({
      sourceType,
      signalKind: isSupplier ? "supplier_item" : (isProduct ? "product" : "keyword"),
      sourceKey: `${format}:${offerId}:${rawTerm.toLowerCase().slice(0, 64)}`,
      rawTerm,
      normalizedTerm: translation.toLowerCase(),
      categoryPath,
      rank: rank !== null ? Math.trunc(rank) : index + 1,
      searchVolumeMid,
      growthRatePct,
      priceUsd,
      costCny,
      imageUrl,
      detailUrl,
      metricsJson: {
        importFormat: format,
        offerId,
        topCompetitorCoveragePct: topCoveragePct,
        brandConcentrationCr5,
        reviewCount,
        rating,
        moq,
        repeatBuyerRate,
        shipWithinHours,
        weightGrams,
        availableSizes,
      },
    });
  }

  return { format, sourceType, items };
}
