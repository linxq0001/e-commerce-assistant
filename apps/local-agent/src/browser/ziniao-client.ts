import { execFile } from "node:child_process";
import { promisify } from "node:util";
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
    const { stdout } = await this.execCommand(
      this.bin,
      [
        "market-analysis",
        "--store-id",
        options.externalStoreId,
        "--mode",
        options.mode,
        "--query",
        JSON.stringify(options.query),
        "--json",
      ],
      this.timeoutMs,
    );
    return tryParseJson(stdout) ?? { mode: options.mode, rawOutput: stdout.trim() };
  }
}
