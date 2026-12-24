import type {
  NormalizedSignalItem,
  SignalConnector,
  SignalConnectorContext,
  SignalFetchResult,
  SignalSourceType,
} from "../connector-types.js";
import { parseNumberOrRangeMid, parsePercentValue } from "./csv-utils.js";

export type ExternalFeedFetcher = (url: string, init?: RequestInit) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

export interface ExternalTrendConnectorOptions {
  fetcher?: ExternalFeedFetcher;
  timeoutMs?: number;
}

async function safeFetchText(
  fetcher: ExternalFeedFetcher,
  url: string,
  timeoutMs: number,
  headers: Record<string, string> = {},
): Promise<{ ok: true; body: string } | { ok: false; status: number; reason: string; authOrCaptcha: boolean }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher(url, {
      method: "GET",
      headers: {
        "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        accept: "text/html,application/json,application/xml;q=0.9,*/*;q=0.8",
        ...headers,
      },
      signal: controller.signal,
    });
    const text = await response.text();
    if (response.status === 401 || response.status === 403 || response.status === 429) {
      return { ok: false, status: response.status, reason: `HTTP ${response.status} rate-limited or blocked`, authOrCaptcha: true };
    }
    if (/captcha|verify you are human|robot check/i.test(text.slice(0, 4000))) {
      return { ok: false, status: response.status, reason: "Encountered anti-bot challenge; paused without bypass.", authOrCaptcha: true };
    }
    if (!response.ok) {
      return { ok: false, status: response.status, reason: `HTTP ${response.status}`, authOrCaptcha: false };
    }
    return { ok: true, body: text };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      reason: error instanceof Error ? error.message : String(error),
      authOrCaptcha: false,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Parses Google Trends RSS daily/realtime feed XML for fashion/footwear related trends.
 * Any missing numeric field stays null (strict no-hallucination).
 */
export function parseGoogleTrendsRss(xml: string, categoryKeywords: readonly string[]): NormalizedSignalItem[] {
  const items: NormalizedSignalItem[] = [];
  const itemMatches = xml.matchAll(/<item>([\s\S]*?)<\/item>/gi);
  let rank = 0;
  for (const match of itemMatches) {
    const block = match[1] ?? "";
    const title = /<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i.exec(block)?.[1]?.trim() ?? "";
    if (!title) continue;
    const trafficRaw = /<ht:approx_traffic>([\s\S]*?)<\/ht:approx_traffic>/i.exec(block)?.[1]?.trim() ?? "";
    const combinedLower = block.toLowerCase();
    const relevant = categoryKeywords.length === 0 || categoryKeywords.some((kw) => combinedLower.includes(kw.toLowerCase()));
    if (!relevant) continue;
    rank += 1;
    items.push({
      sourceType: "external_google_trends",
      signalKind: "trend_topic",
      sourceKey: `google-trends:${title.toLowerCase()}`,
      rawTerm: title,
      normalizedTerm: title.toLowerCase(),
      rank,
      searchVolumeMid: parseNumberOrRangeMid(trafficRaw),
      metricsJson: { approxTrafficRaw: trafficRaw || null },
    });
  }
  return items;
}

/**
 * Normalizes manually provided or JSON-fetched external trend entries
 * (Google Trends 12m series, Pinterest Trends, Amazon Movers & Shakers, TikTok Creative Center).
 */
export function normalizeExternalPayloadEntries(
  sourceType: SignalSourceType,
  rawEntries: unknown[],
): NormalizedSignalItem[] {
  const items: NormalizedSignalItem[] = [];
  for (let i = 0; i < rawEntries.length; i += 1) {
    const entry = rawEntries[i];
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const rawTerm = String(obj.term ?? obj.keyword ?? obj.hashtag ?? obj.title ?? "").trim();
    if (!rawTerm) continue;
    const seasonalityRaw = Array.isArray(obj.seasonality12m)
      ? obj.seasonality12m.map((v) => Number(v)).filter((v) => Number.isFinite(v))
      : null;

    items.push({
      sourceType,
      signalKind: obj.productUrl || obj.detailUrl ? "product" : "trend_topic",
      sourceKey: `${sourceType}:${String(obj.id ?? rawTerm.toLowerCase())}`,
      rawTerm,
      normalizedTerm: String(obj.normalizedTerm ?? rawTerm).toLowerCase(),
      categoryPath: typeof obj.category === "string" ? obj.category : null,
      rank: parseNumberOrRangeMid(obj.rank) !== null ? Math.trunc(parseNumberOrRangeMid(obj.rank)!) : i + 1,
      searchVolumeMid: parseNumberOrRangeMid(obj.searchVolume ?? obj.searchVolumeMid ?? obj.views),
      growthRatePct: parsePercentValue(obj.growthRatePct ?? obj.growth ?? obj.rankJumpPct),
      priceUsd: parseNumberOrRangeMid(obj.priceUsd ?? obj.price),
      imageUrl: typeof obj.imageUrl === "string" ? obj.imageUrl : null,
      detailUrl: typeof obj.detailUrl === "string" ? obj.detailUrl : (typeof obj.productUrl === "string" ? obj.productUrl : null),
      seasonality12m: seasonalityRaw && seasonalityRaw.length === 12 ? seasonalityRaw : null,
      metricsJson: {
        consecutiveDaysOnChart: parseNumberOrRangeMid(obj.consecutiveDaysOnChart),
        reviewCount: parseNumberOrRangeMid(obj.reviewCount),
        rating: parseNumberOrRangeMid(obj.rating),
        creatorCount: parseNumberOrRangeMid(obj.creatorCount),
      },
    });
  }
  return items;
}

export function createExternalTrendConnector(
  sourceType: Extract<
    SignalSourceType,
    "external_google_trends" | "external_pinterest_trends" | "external_amazon_movers" | "external_tiktok_creative"
  >,
  options: ExternalTrendConnectorOptions = {},
): SignalConnector {
  const fetcher: ExternalFeedFetcher = options.fetcher ?? ((url, init) => fetch(url, init));
  const timeoutMs = options.timeoutMs ?? 12_000;

  const meta: Record<typeof sourceType, { label: string; endpoint: string }> = {
    external_google_trends: {
      label: "Google Trends US",
      endpoint: "https://trends.google.com/trending/rss?geo=US",
    },
    external_pinterest_trends: {
      label: "Pinterest Trends US",
      endpoint: "https://trends.pinterest.com/metrics/",
    },
    external_amazon_movers: {
      label: "Amazon Movers & Shakers US",
      endpoint: "https://www.amazon.com/gp/movers-and-shakers/fashion",
    },
    external_tiktok_creative: {
      label: "TikTok Creative Center US",
      endpoint: "https://ads.tiktok.com/business/creativecenter/inspiration/popular/hashtag/pc/en",
    },
  };

  return {
    sourceType,
    displayName: meta[sourceType].label,
    async fetchSignals(context: SignalConnectorContext): Promise<SignalFetchResult> {
      // Allow direct structured payload injection (e.g. from scheduled script or user JSON upload)
      if (Array.isArray(context.options?.entries)) {
        const items = normalizeExternalPayloadEntries(sourceType, context.options.entries);
        return {
          sourceType,
          sourceLabel: `${meta[sourceType].label} (结构化同步)`,
          observedPeriod: context.now.toISOString().slice(0, 10),
          status: "completed",
          items,
        };
      }

      const targetUrl = typeof context.options?.endpointUrl === "string" && context.options.endpointUrl.trim()
        ? context.options.endpointUrl.trim()
        : meta[sourceType].endpoint;

      const response = await safeFetchText(fetcher, targetUrl, timeoutMs);
      if (!response.ok) {
        return {
          sourceType,
          sourceLabel: meta[sourceType].label,
          observedPeriod: context.now.toISOString().slice(0, 10),
          status: response.authOrCaptcha ? "paused_auth" : "failed",
          errorMessage: `${response.reason}（已自动降级，不影响主链路）`,
          items: [],
        };
      }

      if (sourceType === "external_google_trends") {
        const scopeHints = context.strategyPack.categoryScope?.includeTerms ?? [];
        const categoryHints = scopeHints.length > 0
          ? scopeHints
          : (context.strategyPack.categoryCode === "women_shoes"
            ? ["shoe", "boot", "heel", "sandal", "sneaker", "loafer", "slipper", "clog", "flat", "mule"]
            : ["dress", "skirt", "jacket", "coat", "sweater", "jeans", "top", "hoodie", "fashion", "outfit"]);
        const items = parseGoogleTrendsRss(response.body, categoryHints);
        return {
          sourceType,
          sourceLabel: meta[sourceType].label,
          observedPeriod: context.now.toISOString().slice(0, 10),
          status: "completed",
          items,
        };
      }

      // Attempt JSON parsing when endpoint returns structured JSON (e.g. user-configured mirror/API)
      try {
        const parsed = JSON.parse(response.body) as unknown;
        const list = Array.isArray(parsed)
          ? parsed
          : (parsed && typeof parsed === "object" && Array.isArray((parsed as { items?: unknown }).items)
            ? (parsed as { items: unknown[] }).items
            : []);
        const items = normalizeExternalPayloadEntries(sourceType, list);
        return {
          sourceType,
          sourceLabel: meta[sourceType].label,
          observedPeriod: context.now.toISOString().slice(0, 10),
          status: items.length > 0 ? "completed" : "partial",
          items,
        };
      } catch {
        return {
          sourceType,
          sourceLabel: meta[sourceType].label,
          observedPeriod: context.now.toISOString().slice(0, 10),
          status: "partial",
          errorMessage: "该站外页面未返回可直接解析的结构化数据，建议通过第三方导入或 MCP 连接器喂数。",
          items: [],
        };
      }
    },
  };
}
