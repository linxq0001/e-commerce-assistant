import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  parseSheinMarketKeywordsPayload,
  parseSheinTrendingProductsPayload,
  sheinMarketAnalysisScript,
  sheinMarketAnalysisUrl,
  sheinTrendingProductsScript,
  sheinTrendingProductsUrl,
  type SheinMarketKeywordsOptions,
} from "../scrapers/shein-market-analysis.js";
import type { ZiniaoBridge, ZiniaoSessionResult } from "../types.js";

const execFileAsync = promisify(execFile);

export type CommandExecutor = (
  bin: string,
  args: string[],
  timeoutMs: number,
) => Promise<{ stdout: string; stderr: string }>;

const defaultCommandExecutor: CommandExecutor = async (bin, args, timeoutMs) => {
  const { stdout, stderr } = await execFileAsync(bin, args, {
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
  });
  return { stdout: String(stdout), stderr: String(stderr) };
};

function tryParseJson(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function findStringProperty(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const obj = value as Record<string, unknown>;
  if (typeof obj[key] === "string" && obj[key].trim().length > 0) {
    return obj[key].trim();
  }
  for (const nested of Object.values(obj)) {
    if (nested && typeof nested === "object") {
      const found = findStringProperty(nested, key);
      if (found) return found;
    }
  }
  return undefined;
}

function parsePageExecResult(stdout: string): Record<string, unknown> | undefined {
  const outer = tryParseJson(stdout);
  if (!outer) return undefined;
  const resultStr = findStringProperty(outer, "result");
  if (resultStr) {
    return tryParseJson(resultStr) ?? undefined;
  }
  return outer;
}

export class CliZiniaoBridge implements ZiniaoBridge {
  private readonly bin: string;
  private readonly execCommand: CommandExecutor;
  private readonly timeoutMs: number;

  constructor(options: {
    bin: string;
    execCommand?: CommandExecutor;
    timeoutMs?: number;
  }) {
    this.bin = options.bin;
    this.execCommand = options.execCommand ?? defaultCommandExecutor;
    this.timeoutMs = options.timeoutMs ?? 60_000;
  }

  async openStore(options: {
    externalStoreId: string;
    storeId: string;
  }): Promise<ZiniaoSessionResult> {
    const { stdout } = await this.execCommand(
      this.bin,
      ["open", "--store-id", options.externalStoreId, "--json"],
      this.timeoutMs,
    );
    const parsed = tryParseJson(stdout);
    const cdpUrl = typeof parsed?.cdpUrl === "string" ? parsed.cdpUrl : undefined;
    const connected = parsed?.connected === true || Boolean(cdpUrl);
    const detailCode = typeof parsed?.detailCode === "string" ? parsed.detailCode : undefined;
    return {
      externalStoreId: options.externalStoreId,
      connected,
      ...(cdpUrl ? { cdpUrl } : {}),
      ...(detailCode ? { detailCode } : {}),
      rawOutput: stdout.trim(),
    };
  }

  async verifyStoreConnection(options: {
    externalStoreId: string;
    storeId: string;
  }): Promise<ZiniaoSessionResult> {
    const { stdout } = await this.execCommand(
      this.bin,
      ["status", "--store-id", options.externalStoreId, "--json"],
      this.timeoutMs,
    );
    const parsed = tryParseJson(stdout);
    const connected = parsed?.connected === true || parsed?.status === "connected";
    const cdpUrl = typeof parsed?.cdpUrl === "string" ? parsed.cdpUrl : undefined;
    const detailCode = typeof parsed?.detailCode === "string" ? parsed.detailCode : undefined;
    return {
      externalStoreId: options.externalStoreId,
      connected,
      ...(cdpUrl ? { cdpUrl } : {}),
      ...(detailCode ? { detailCode } : {}),
      rawOutput: stdout.trim(),
    };
  }

  async openPublishingPage(options: {
    externalStoreId: string;
    storeId: string;
    title: string;
  }): Promise<{ opened: boolean; url?: string; detailCode?: string }> {
    const { stdout } = await this.execCommand(
      this.bin,
      [
        "open-publishing",
        "--store-id",
        options.externalStoreId,
        "--title",
        options.title,
        "--json",
      ],
      this.timeoutMs,
    );
    const parsed = tryParseJson(stdout);
    const url = typeof parsed?.url === "string" ? parsed.url : undefined;
    const detailCode = typeof parsed?.detailCode === "string" ? parsed.detailCode : undefined;
    return {
      opened: parsed?.opened !== false,
      ...(url ? { url } : {}),
      ...(detailCode ? { detailCode } : {}),
    };
  }

  async confirmAuthorization(options: {
    externalStoreId: string;
    storeId: string;
    challengeId: string;
  }): Promise<{ confirmed: boolean; detailCode?: string }> {
    const { stdout } = await this.execCommand(
      this.bin,
      [
        "confirm-auth",
        "--store-id",
        options.externalStoreId,
        "--challenge-id",
        options.challengeId,
        "--json",
      ],
      this.timeoutMs,
    );
    const parsed = tryParseJson(stdout);
    const detailCode = typeof parsed?.detailCode === "string" ? parsed.detailCode : undefined;
    return {
      confirmed: parsed?.confirmed === true,
      ...(detailCode ? { detailCode } : {}),
    };
  }

  async runMarketAnalysis(options: {
    externalStoreId: string;
    storeId: string;
    mode: "keywords" | "trending_products";
    query: Record<string, unknown>;
  }): Promise<Record<string, unknown>> {
    const url = options.mode === "trending_products"
      ? sheinTrendingProductsUrl
      : sheinMarketAnalysisUrl;
    const queryOptions: SheinMarketKeywordsOptions = {
      ...(typeof options.query.category === "string" ? { category: options.query.category } : {}),
      ...(options.query.site === "US" ? { site: "US" } : {}),
      ...(typeof options.query.limit === "number" ? { limit: options.query.limit } : {}),
    };
    const script = options.mode === "trending_products"
      ? sheinTrendingProductsScript(queryOptions)
      : sheinMarketAnalysisScript(queryOptions);

    // Ensure the store window is open (ignore if already open).
    await this.execCommand(
      this.bin,
      ["store", "open", "--id", options.externalStoreId],
      this.timeoutMs,
    ).catch(() => undefined);

    await this.execCommand(
      this.bin,
      [
        "page",
        "visit",
        "--store-id",
        options.externalStoreId,
        "--url",
        url,
        "--wait-until",
        "domcontentloaded",
        "--timeout",
        "30000",
      ],
      this.timeoutMs,
    );

    const scriptBase64 = Buffer.from(script, "utf8").toString("base64");
    const execTimeoutMs = Math.max(this.timeoutMs, 180_000);
    const { stdout } = await this.execCommand(
      this.bin,
      [
        "page",
        "exec",
        "--store-id",
        options.externalStoreId,
        "--base64",
        scriptBase64,
        "--request-timeout",
        "180s",
      ],
      execTimeoutMs,
    );

    const parsed = parsePageExecResult(stdout);
    const limit = typeof options.query.limit === "number" ? options.query.limit : undefined;
    if (options.mode === "trending_products") {
      return parseSheinTrendingProductsPayload(parsed, {
        ...(limit !== undefined ? { limit } : {}),
      }) as unknown as Record<string, unknown>;
    }
    return parseSheinMarketKeywordsPayload(parsed, {
      ...(limit !== undefined ? { limit } : {}),
    }) as unknown as Record<string, unknown>;
  }
}
