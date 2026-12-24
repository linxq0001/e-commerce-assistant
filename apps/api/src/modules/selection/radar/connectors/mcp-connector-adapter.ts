import type {
  McpSignalTransport,
  SignalConnector,
  SignalConnectorContext,
  SignalFetchResult,
} from "../connector-types.js";
import { normalizeExternalPayloadEntries } from "./external-trend-connectors.js";

export interface McpSignalConnectorConfig {
  serverName: string;
  toolName: string;
  displayName?: string;
  transport: McpSignalTransport;
}

/**
 * Pluggable MCP real-time signal adapter (e.g. SellerSprite MCP / trendsapi-ai MCP).
 * Normalizes MCP tool outputs into strict NormalizedSignalItem records without hallucinating missing fields.
 */
export function createMcpSignalConnector(config: McpSignalConnectorConfig): SignalConnector {
  return {
    sourceType: "mcp_realtime_feed",
    displayName: config.displayName ?? `MCP (${config.serverName}/${config.toolName})`,
    async fetchSignals(context: SignalConnectorContext): Promise<SignalFetchResult> {
      try {
        const raw = await config.transport.callTool({
          serverName: config.serverName,
          toolName: config.toolName,
          arguments: {
            platform: context.strategyPack.platform,
            market: context.strategyPack.market,
            category: context.strategyPack.categoryCode,
            ...(context.options ?? {}),
          },
        });
        const entries = Array.isArray(raw)
          ? raw
          : (raw && typeof raw === "object" && Array.isArray((raw as { items?: unknown }).items)
            ? (raw as { items: unknown[] }).items
            : []);
        const items = normalizeExternalPayloadEntries("mcp_realtime_feed", entries);
        return {
          sourceType: "mcp_realtime_feed",
          sourceLabel: config.displayName ?? `${config.serverName}:${config.toolName}`,
          observedPeriod: context.now.toISOString().slice(0, 10),
          status: "completed",
          items,
        };
      } catch (error) {
        return {
          sourceType: "mcp_realtime_feed",
          sourceLabel: config.displayName ?? `${config.serverName}:${config.toolName}`,
          status: "failed",
          errorMessage: error instanceof Error ? error.message : String(error),
          items: [],
        };
      }
    },
  };
}
