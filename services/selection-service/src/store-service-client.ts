import { SelectionRequestError } from "./selection-errors.js";

export interface StoreMarketKeywordEntry {
  rank: number;
  keyword: string;
  translation: string;
  category: string;
  searchPopularity: string;
  searchGrowthRate: string;
  rankingType: "popular" | "fast_growing";
}

export interface StoreMarketKeywordsResult {
  site: "US";
  categoryLabel: string;
  statisticsPeriod: string;
  collectedAt: string;
  popular: StoreMarketKeywordEntry[];
  fastGrowing: StoreMarketKeywordEntry[];
}

export interface StoreTrendingProductEntry {
  rank: number;
  productId: string;
  productUrl: string;
  title: string;
  mainImageUrl: string;
  priceUsd: number | null;
  reviewCount: number;
  keywords: string[];
  category: string;
  salesTrend: string;
}

export interface StoreTrendingProductsResult {
  site: "US";
  categoryLabel: string;
  statisticsPeriod: string;
  collectedAt: string;
  items: StoreTrendingProductEntry[];
}

export interface StoreSummary {
  storeId: string;
  name: string;
  platform: string;
  platformStoreId: string;
  connectionStatus: string;
}

export interface StoreServiceClient {
  listStores?(): Promise<StoreSummary[]>;
  fetchSheinMarketKeywords(
    storeId: string,
    options?: { category?: string; site?: "US"; limit?: number },
  ): Promise<StoreMarketKeywordsResult>;
  fetchSheinTrendingProducts?(
    storeId: string,
    options?: { category?: string; site?: "US"; limit?: number },
  ): Promise<StoreTrendingProductsResult>;
}

export interface StoreServiceConnection {
  baseUrl: string;
  token: string;
  openApiBaseUrl?: string;
  internalToken?: string;
}

export function createStoreServiceClient(connection: StoreServiceConnection): StoreServiceClient {
  const baseUrl = connection.baseUrl.replace(/\/$/, "");
  const openApiBaseUrl = connection.openApiBaseUrl?.trim().replace(/\/$/, "") || baseUrl;
  const internalHeaders = connection.internalToken
    ? { "x-internal-token": connection.internalToken }
    : {};
  return {
    async listStores() {
      let response: Response;
      try {
        response = await fetch(`${openApiBaseUrl}/v1/stores`, {
          headers: {
            authorization: `Bearer ${connection.token}`,
            ...internalHeaders,
          },
          cache: "no-store",
        });
      } catch {
        throw new SelectionRequestError(
          "store_service_unavailable",
          "The configured store service could not be reached.",
          409,
        );
      }
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { detail?: unknown } | null;
        throw new SelectionRequestError(
          "store_service_unavailable",
          typeof body?.detail === "string"
            ? body.detail
            : `Store service returned ${response.status} when listing stores.`,
          409,
        );
      }
      const body = await response.json() as { items?: StoreSummary[] };
      return Array.isArray(body.items) ? body.items : [];
    },

    async fetchSheinMarketKeywords(storeId, options = {}) {
      let response: Response;
      try {
        response = await fetch(
          `${baseUrl}/v1/stores/${encodeURIComponent(storeId)}/market-analysis/keywords`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${connection.token}`,
              "content-type": "application/json",
              ...internalHeaders,
            },
            body: JSON.stringify(options),
            cache: "no-store",
          },
        );
      } catch {
        throw new SelectionRequestError(
          "store_service_unavailable",
          "The configured store service could not be reached.",
          409,
        );
      }
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { code?: unknown; detail?: unknown } | null;
        throw new SelectionRequestError(
          "store_market_keywords_failed",
          typeof body?.detail === "string"
            ? body.detail
            : `Store service returned ${response.status} when reading market keywords.`,
          response.status === 404 ? 404 : 409,
        );
      }
      return await response.json() as StoreMarketKeywordsResult;
    },

    async fetchSheinTrendingProducts(storeId, options = {}) {
      let response: Response;
      try {
        response = await fetch(
          `${baseUrl}/v1/stores/${encodeURIComponent(storeId)}/market-analysis/trending-products`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${connection.token}`,
              "content-type": "application/json",
              ...internalHeaders,
            },
            body: JSON.stringify(options),
            cache: "no-store",
          },
        );
      } catch {
        throw new SelectionRequestError(
          "store_service_unavailable",
          "The configured store service could not be reached.",
          409,
        );
      }
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { detail?: unknown } | null;
        throw new SelectionRequestError(
          "store_market_keywords_failed",
          typeof body?.detail === "string"
            ? body.detail
            : `Store service returned ${response.status} when reading trending products.`,
          response.status === 404 ? 404 : 409,
        );
      }
      return await response.json() as StoreTrendingProductsResult;
    },
  };
}
