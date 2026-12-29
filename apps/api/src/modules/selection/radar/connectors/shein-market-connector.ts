import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { SelectionStorePort } from "../../ports.js";
import type { NormalizedSignalItem, SignalConnector, SignalConnectorContext, SignalFetchResult } from "../connector-types.js";
import { parseCsvObjects, parseNumberOrRangeMid, parsePercentValue } from "./csv-utils.js";

export type SheinMarketRankingType = "popular" | "fast_growing" | "trending_products";

export function parseSheinSearchRankingCsv(
  csvText: string,
  rankingType: "popular" | "fast_growing",
): NormalizedSignalItem[] {
  const rows = parseCsvObjects(csvText);
  const items: NormalizedSignalItem[] = [];
  for (const row of rows) {
    const rawTerm = row.original_search_term || row.search_term || row.keyword || "";
    if (!rawTerm) continue;
    const translation = row.translation || rawTerm;
    const rank = parseNumberOrRangeMid(row.rank);
    const searchVolumeMid = parseNumberOrRangeMid(row.search_popularity);
    const growthRatePct = parsePercentValue(row.search_growth_rate);
    items.push({
      sourceType: "shein_market_analysis",
      signalKind: "keyword",
      sourceKey: `shein:${rankingType}:${rawTerm.toLowerCase()}`,
      rawTerm,
      normalizedTerm: translation.toLowerCase(),
      categoryPath: row.category || null,
      rank: rank !== null ? Math.trunc(rank) : null,
      searchVolumeMid,
      growthRatePct,
      metricsJson: {
        rankingType,
        translation,
        rawSearchPopularity: row.search_popularity || null,
        rawGrowthRate: row.search_growth_rate || null,
      },
    });
  }
  return items;
}

export function parseSheinTrendingProductsCsv(csvText: string): NormalizedSignalItem[] {
  const rows = parseCsvObjects(csvText);
  const items: NormalizedSignalItem[] = [];
  for (const row of rows) {
    const title = row.title || row.product_title || row.goods_name || "";
    const productId = row.product_id || row.goods_id || row.sku || row.rank || "";
    if (!title && !productId) continue;
    const rank = parseNumberOrRangeMid(row.rank);
    const priceUsd = parseNumberOrRangeMid(row.price_usd || row.price || row.sale_price);
    const reviewCount = parseNumberOrRangeMid(row.review_count || row.reviews);
    const keywords = (row.keywords || row.search_terms || "")
      .split(/[|;,]/)
      .map((item) => item.trim())
      .filter(Boolean);
    items.push({
      sourceType: "shein_market_analysis",
      signalKind: "product",
      sourceKey: `shein:trending:${productId || title.toLowerCase()}`,
      rawTerm: title || keywords[0] || productId,
      normalizedTerm: (keywords[0] || title).toLowerCase(),
      categoryPath: row.category || null,
      rank: rank !== null ? Math.trunc(rank) : null,
      priceUsd,
      imageUrl: row.main_image_url || row.image_url || null,
      detailUrl: row.product_url || row.url || null,
      metricsJson: {
        rankingType: "trending_products",
        productId,
        reviewCount,
        keywords,
        salesTrend: row.sales_trend || null,
      },
    });
  }
  return items;
}

export interface SheinMarketConnectorOptions {
  storeService?: SelectionStorePort;
  operationsDataDir?: string;
}

export function resolveDefaultOperationsDataDir(
  explicitDir?: string,
  cwd: string = process.cwd(),
): string {
  const trimmed = explicitDir?.trim();
  if (trimmed) return trimmed;

  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(cwd, "docs/operations/data"),
    resolve(cwd, "../../docs/operations/data"),
    resolve(moduleDir, "../../../../../docs/operations/data"),
    resolve(moduleDir, "../../../../docs/operations/data"),
    resolve(moduleDir, "../../../../../../docs/operations/data"),
    resolve(moduleDir, "../../../docs/operations/data"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0]!;
}

export function createSheinMarketConnector(options: SheinMarketConnectorOptions = {}): SignalConnector {
  const defaultDataDir = resolveDefaultOperationsDataDir(options.operationsDataDir);

  return {
    sourceType: "shein_market_analysis",
    displayName: "SHEIN 商机中心（热搜/飙升/热销榜）",
    async fetchSignals(context: SignalConnectorContext): Promise<SignalFetchResult> {
      let storeId = typeof context.options?.storeId === "string" ? context.options.storeId.trim() : "";
      const category = context.strategyPack.categoryCode;
      const mode = typeof context.options?.mode === "string" ? context.options.mode : (storeId ? "live_store" : "local_csv");

      if (mode === "live_store") {
        const liveAnalysis =
          context.options?.liveAnalysis
          && typeof context.options.liveAnalysis === "object"
          && !Array.isArray(context.options.liveAnalysis)
            ? (context.options.liveAnalysis as Record<string, unknown>)
            : undefined;
        if (liveAnalysis) {
          const items: NormalizedSignalItem[] = [];
          const toList = (value: unknown) =>
            Array.isArray(value)
              ? value.filter(
                  (entry): entry is Record<string, unknown> =>
                    Boolean(entry) && typeof entry === "object" && !Array.isArray(entry),
                )
              : [];
          const pushKeywordEntries = (
            entries: Array<Record<string, unknown>>,
            fallbackRanking: "popular" | "fast_growing",
          ) => {
            for (const entry of entries) {
              const keyword = typeof entry.keyword === "string" ? entry.keyword.trim() : "";
              if (!keyword) continue;
              const rankingType =
                entry.rankingType === "fast_growing" || entry.rankingType === "popular"
                  ? entry.rankingType
                  : fallbackRanking;
              const translation = typeof entry.translation === "string" ? entry.translation : undefined;
              const rawSearchPopularity =
                typeof entry.searchPopularity === "string" || typeof entry.searchPopularity === "number"
                  ? String(entry.searchPopularity)
                  : undefined;
              const rawGrowthRate =
                typeof entry.searchGrowthRate === "string" || typeof entry.searchGrowthRate === "number"
                  ? String(entry.searchGrowthRate)
                  : undefined;
              items.push({
                sourceType: "shein_market_analysis",
                signalKind: "keyword",
                sourceKey: `shein:${rankingType}:${keyword.toLowerCase()}`,
                rawTerm: keyword,
                normalizedTerm: (translation || keyword).toLowerCase(),
                categoryPath: typeof entry.category === "string" ? entry.category : null,
                rank: typeof entry.rank === "number" && Number.isFinite(entry.rank) ? entry.rank : null,
                searchVolumeMid: rawSearchPopularity ? parseNumberOrRangeMid(rawSearchPopularity) : null,
                growthRatePct: rawGrowthRate ? parsePercentValue(rawGrowthRate) : null,
                metricsJson: {
                  rankingType,
                  ...(translation ? { translation } : {}),
                  ...(rawSearchPopularity ? { rawSearchPopularity } : {}),
                  ...(rawGrowthRate ? { rawGrowthRate } : {}),
                },
              });
            }
          };
          pushKeywordEntries(toList(liveAnalysis.popular), "popular");
          pushKeywordEntries(toList(liveAnalysis.fastGrowing), "fast_growing");
          pushKeywordEntries(toList(liveAnalysis.items), "popular");
          return {
            sourceType: "shein_market_analysis",
            sourceLabel: "SHEIN 商机中心（本地紫鸟实时刷新）",
            status: items.length > 0 ? "completed" : "partial",
            items,
          };
        }
        if (!options.storeService) {
          return {
            sourceType: "shein_market_analysis",
            sourceLabel: "SHEIN 商机中心（实时刷新）",
            status: "failed",
            errorMessage: "未配置店铺服务，无法从紫鸟店铺实时拉取市场数据。",
            items: [],
          };
        }
        if (!storeId && options.storeService.listStores) {
          try {
            const stores = await options.storeService.listStores();
            storeId = stores.find((s) => s.connectionStatus === "connected")?.storeId ?? stores[0]?.storeId ?? "";
          } catch {
            // Fall through to missing-store error below
          }
        }
        if (!storeId) {
          return {
            sourceType: "shein_market_analysis",
            sourceLabel: "SHEIN 商机中心（实时刷新）",
            status: "failed",
            errorMessage: "未找到可用的已绑定紫鸟店铺，请先在店铺管理绑定并连接店铺。",
            items: [],
          };
        }
        try {
          const keywordsResult = await options.storeService.fetchSheinMarketKeywords(storeId, {
            category,
            site: "US",
            limit: 200,
          });
          const items: NormalizedSignalItem[] = [];
          for (const entry of [...keywordsResult.popular, ...keywordsResult.fastGrowing]) {
            items.push({
              sourceType: "shein_market_analysis",
              signalKind: "keyword",
              sourceKey: `shein:${entry.rankingType}:${entry.keyword.toLowerCase()}`,
              rawTerm: entry.keyword,
              normalizedTerm: (entry.translation || entry.keyword).toLowerCase(),
              categoryPath: entry.category || null,
              rank: entry.rank,
              searchVolumeMid: parseNumberOrRangeMid(entry.searchPopularity),
              growthRatePct: parsePercentValue(entry.searchGrowthRate),
              metricsJson: {
                rankingType: entry.rankingType,
                translation: entry.translation,
                rawSearchPopularity: entry.searchPopularity,
                rawGrowthRate: entry.searchGrowthRate,
              },
            });
          }

          if (options.storeService.fetchSheinTrendingProducts) {
            try {
              const trending = await options.storeService.fetchSheinTrendingProducts(storeId, {
                category,
                site: "US",
                limit: 200,
              });
              for (const entry of trending.items) {
                items.push({
                  sourceType: "shein_market_analysis",
                  signalKind: "product",
                  sourceKey: `shein:trending:${entry.productId}`,
                  rawTerm: entry.title,
                  normalizedTerm: (entry.keywords[0] || entry.title).toLowerCase(),
                  categoryPath: entry.category || null,
                  rank: entry.rank,
                  priceUsd: entry.priceUsd,
                  imageUrl: entry.mainImageUrl || null,
                  detailUrl: entry.productUrl || null,
                  metricsJson: {
                    rankingType: "trending_products",
                    productId: entry.productId,
                    reviewCount: entry.reviewCount,
                    keywords: entry.keywords,
                    salesTrend: entry.salesTrend,
                  },
                });
              }
            } catch {
              // Trending products failure degrades gracefully while preserving search rankings
            }
          }

          return {
            sourceType: "shein_market_analysis",
            sourceLabel: `SHEIN 商机中心 (${keywordsResult.categoryLabel})`,
            observedPeriod: keywordsResult.statisticsPeriod,
            status: "completed",
            items,
          };
        } catch (error) {
          return {
            sourceType: "shein_market_analysis",
            sourceLabel: "SHEIN 商机中心（实时刷新）",
            status: "failed",
            errorMessage: error instanceof Error ? error.message : String(error),
            items: [],
          };
        }
      }

      // Local validated CSV ingestion (works immediately out of the box)
      const slug = category === "women_shoes"
        ? "shein-us-women-shoes"
        : category === "women_apparel"
          ? "shein-us-women-apparel"
          : category === "women_bags"
            ? "shein-us-women-bags"
            : category === "women_brooches"
              ? "shein-us-women-brooches"
              : `shein-us-${category.replace(/_/g, "-")}`;
      const fileSpecs: Array<{ file: string; kind: SheinMarketRankingType }> = [
        { file: resolve(defaultDataDir, `${slug}-popular-searches.csv`), kind: "popular" },
        { file: resolve(defaultDataDir, `${slug}-fast-growing-searches.csv`), kind: "fast_growing" },
        { file: resolve(defaultDataDir, `${slug}-trending-products.csv`), kind: "trending_products" },
      ];

      const items: NormalizedSignalItem[] = [];
      const loadedFiles: string[] = [];
      for (const spec of fileSpecs) {
        if (!existsSync(spec.file)) continue;
        const text = await readFile(spec.file, "utf8");
        loadedFiles.push(spec.kind);
        if (spec.kind === "trending_products") {
          items.push(...parseSheinTrendingProductsCsv(text));
        } else {
          items.push(...parseSheinSearchRankingCsv(text, spec.kind));
        }
      }

      if (loadedFiles.length === 0) {
        return {
          sourceType: "shein_market_analysis",
          sourceLabel: `SHEIN 本地商机表 (${slug})`,
          status: "failed",
          errorMessage: `未在 ${defaultDataDir} 找到 ${slug}-*.csv 文件，请先刷新或导入商机表。`,
          items: [],
        };
      }

      return {
        sourceType: "shein_market_analysis",
        sourceLabel: `SHEIN 本地商机表 (${loadedFiles.join(", ")})`,
        observedPeriod: context.now.toISOString().slice(0, 10),
        status: loadedFiles.length === 3 ? "completed" : "partial",
        items,
      };
    },
  };
}
