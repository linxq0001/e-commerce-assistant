import type { CategoryStrategyPack } from "./strategy-packs.js";

export type SignalSourceType =
  | "shein_market_analysis"
  | "external_google_trends"
  | "external_pinterest_trends"
  | "external_amazon_movers"
  | "external_tiktok_creative"
  | "supplier_1688_hot"
  | "supplier_1688_factory_new"
  | "third_party_import"
  | "mcp_realtime_feed";

export type SignalKind = "keyword" | "product" | "trend_topic" | "supplier_item";

export interface NormalizedSignalItem {
  sourceType: SignalSourceType;
  signalKind: SignalKind;
  sourceKey: string;
  rawTerm?: string | null;
  normalizedTerm?: string | null;
  categoryPath?: string | null;
  rank?: number | null;
  searchVolumeMid?: number | null;
  growthRatePct?: number | null;
  priceUsd?: number | null;
  costCny?: number | null;
  imageUrl?: string | null;
  detailUrl?: string | null;
  seasonality12m?: number[] | null;
  metricsJson: Record<string, unknown>;
}

export interface SignalFetchResult {
  sourceType: SignalSourceType;
  sourceLabel: string;
  observedPeriod?: string | null;
  status: "completed" | "partial" | "paused_auth" | "failed";
  errorMessage?: string | null;
  items: NormalizedSignalItem[];
}

export interface SignalConnectorContext {
  strategyPack: CategoryStrategyPack;
  now: Date;
  options?: Record<string, unknown>;
}

export interface SignalConnector {
  readonly sourceType: SignalSourceType;
  readonly displayName: string;
  fetchSignals(context: SignalConnectorContext): Promise<SignalFetchResult>;
}

export interface McpToolRequest {
  serverName: string;
  toolName: string;
  arguments: Record<string, unknown>;
}

export interface McpSignalTransport {
  callTool(request: McpToolRequest): Promise<unknown>;
}
