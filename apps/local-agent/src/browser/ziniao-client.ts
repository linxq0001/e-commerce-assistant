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

const DEFAULT_ZINIAO_SSO_URL = "https://sso.geiwohuo.com/";
const DEFAULT_SHEIN_SELLER_URL = "https://sellerhub.shein.com/";
const DEFAULT_SHEIN_PUBLISHING_URL = "https://sellerhub.shein.com/#/product/add";

export function resolveZiniaoCliArgs(args: string[]): string[] {
  if (
    args.includes("--request-timeout")
    || args.some((arg) => arg.startsWith("--request-timeout="))
  ) {
    return args;
  }
  const timeoutIndex = args.indexOf("--timeout");
  const requestedMs = timeoutIndex >= 0 ? Number(args[timeoutIndex + 1]) : NaN;
  if (!Number.isFinite(requestedMs) || requestedMs <= 60_000) {
    return args;
  }
  const requestTimeoutSec = Math.min(300, Math.ceil(requestedMs / 1000) + 15);
  return ["--request-timeout", `${requestTimeoutSec}s`, ...args];
}

function isAuthChallengePage(url: string | undefined, title: string | undefined): boolean {
  const combined = `${url ?? ""} ${title ?? ""}`.toLowerCase();
  return (
    combined.includes("sso.geiwohuo.com")
    || combined.includes("login")
    || combined.includes("signin")
    || combined.includes("passport")
    || combined.includes("captcha")
    || combined.includes("verify")
  );
}

function isAuthErrorMessage(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /auth|login|unauth|登录|验证码/i.test(message);
}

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

function findObjectProperty(value: unknown, key: string): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object") return undefined;
  const obj = value as Record<string, unknown>;
  const direct = obj[key];
  if (direct && typeof direct === "object" && !Array.isArray(direct)) {
    return direct as Record<string, unknown>;
  }
  for (const nested of Object.values(obj)) {
    if (nested && typeof nested === "object") {
      const found = findObjectProperty(nested, key);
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
  const resultObj = findObjectProperty(outer, "result");
  if (resultObj) {
    return resultObj;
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

  private async runCli(args: string[], timeoutMs = this.timeoutMs): Promise<{ stdout: string; stderr: string }> {
    return await this.execCommand(this.bin, resolveZiniaoCliArgs(args), timeoutMs);
  }

  async openStore(options: {
    externalStoreId: string;
    storeId: string;
    externalStoreName?: string;
  }): Promise<ZiniaoSessionResult> {
    const args = ["store", "open", "--id", options.externalStoreId];
    if (options.externalStoreName) {
      args.push("--expected-name", options.externalStoreName);
    }
    args.push("--url", DEFAULT_ZINIAO_SSO_URL);

    try {
      const { stdout } = await this.runCli(args);
      const parsed = tryParseJson(stdout);
      const cdpUrl =
        findStringProperty(parsed, "cdpUrl") ?? findStringProperty(parsed, "wsEndpoint");
      const currentUrl = findStringProperty(parsed, "url") ?? findStringProperty(parsed, "href");
      const currentTitle = findStringProperty(parsed, "title");
      const detailCode = findStringProperty(parsed, "detailCode");
      const explicitDisconnected = parsed?.connected === false || parsed?.ok === false;
      const loginRequired = isAuthChallengePage(currentUrl, currentTitle);
      const connected = !explicitDisconnected && !loginRequired;
      return {
        externalStoreId: options.externalStoreId,
        connected,
        ...(cdpUrl ? { cdpUrl } : {}),
        ...(detailCode
          ? { detailCode }
          : !connected
            ? { detailCode: "ziniao_login_required" }
            : {}),
        rawOutput: stdout.trim(),
      };
    } catch (error) {
      if (isAuthErrorMessage(error)) {
        return {
          externalStoreId: options.externalStoreId,
          connected: false,
          detailCode: "ziniao_login_required",
          rawOutput: error instanceof Error ? error.message : String(error),
        };
      }
      throw error;
    }
  }

  async verifyStoreConnection(options: {
    externalStoreId: string;
    storeId: string;
  }): Promise<ZiniaoSessionResult> {
    const probeScript = "JSON.stringify({ href: location.href, title: document.title })";
    try {
      const { stdout } = await this.runCli([
        "page",
        "exec",
        "--store-id",
        options.externalStoreId,
        "--script",
        probeScript,
        "--timeout",
        "15000",
      ]);
      const parsed = parsePageExecResult(stdout);
      const href = findStringProperty(parsed, "href") ?? findStringProperty(parsed, "url");
      const title = findStringProperty(parsed, "title");
      const cdpUrl =
        findStringProperty(parsed, "cdpUrl") ?? findStringProperty(parsed, "wsEndpoint");
      if (isAuthChallengePage(href, title)) {
        return {
          externalStoreId: options.externalStoreId,
          connected: false,
          ...(cdpUrl ? { cdpUrl } : {}),
          detailCode: "ziniao_login_required",
          rawOutput: stdout.trim(),
        };
      }
      return {
        externalStoreId: options.externalStoreId,
        connected: true,
        ...(cdpUrl ? { cdpUrl } : {}),
        rawOutput: stdout.trim(),
      };
    } catch (error) {
      if (isAuthErrorMessage(error)) {
        return {
          externalStoreId: options.externalStoreId,
          connected: false,
          detailCode: "ziniao_login_required",
          rawOutput: error instanceof Error ? error.message : String(error),
        };
      }
      // Fall back to `store list` to verify CLI/Bridge health when store window is closed.
      const { stdout } = await this.runCli(["store", "list"]);
      return {
        externalStoreId: options.externalStoreId,
        connected: false,
        detailCode: "ziniao_store_not_open",
        rawOutput: stdout.trim(),
      };
    }
  }

  async openPublishingPage(options: {
    externalStoreId: string;
    storeId: string;
    title: string;
  }): Promise<{ opened: boolean; url?: string; detailCode?: string }> {
    await this.runCli([
      "store",
      "open",
      "--id",
      options.externalStoreId,
      "--url",
      DEFAULT_SHEIN_SELLER_URL,
    ]).catch(() => undefined);

    const { stdout } = await this.runCli([
      "page",
      "visit",
      "--store-id",
      options.externalStoreId,
      "--url",
      DEFAULT_SHEIN_PUBLISHING_URL,
      "--wait-until",
      "domcontentloaded",
      "--timeout",
      "30000",
    ]);
    const parsed = tryParseJson(stdout);
    const url = findStringProperty(parsed, "url") ?? DEFAULT_SHEIN_PUBLISHING_URL;
    const detailCode = findStringProperty(parsed, "detailCode");
    return {
      opened: parsed?.ok !== false && parsed?.opened !== false,
      url,
      ...(detailCode ? { detailCode } : {}),
    };
  }

  async confirmAuthorization(options: {
    externalStoreId: string;
    storeId: string;
    challengeId: string;
  }): Promise<{ confirmed: boolean; detailCode?: string }> {
    const probeScript = "JSON.stringify({ href: location.href, title: document.title })";
    const { stdout } = await this.runCli([
      "page",
      "exec",
      "--store-id",
      options.externalStoreId,
      "--script",
      probeScript,
      "--timeout",
      "15000",
    ]);
    const parsed = parsePageExecResult(stdout);
    const href = findStringProperty(parsed, "href") ?? findStringProperty(parsed, "url");
    const title = findStringProperty(parsed, "title");
    const authPending = isAuthChallengePage(href, title);
    return {
      confirmed: !authPending,
      ...(authPending ? { detailCode: "ziniao_auth_pending" } : {}),
    };
  }

  async runMarketAnalysis(options: {
    externalStoreId: string;
    storeId: string;
    mode: "keywords" | "trending_products";
    query: Record<string, unknown>;
  }): Promise<Record<string, unknown>> {
    const url =
      options.mode === "trending_products"
        ? sheinTrendingProductsUrl
        : sheinMarketAnalysisUrl;
    const queryOptions: SheinMarketKeywordsOptions = {
      ...(typeof options.query.category === "string" ? { category: options.query.category } : {}),
      ...(options.query.site === "US" ? { site: "US" } : {}),
      ...(typeof options.query.limit === "number" ? { limit: options.query.limit } : {}),
    };
    const script =
      options.mode === "trending_products"
        ? sheinTrendingProductsScript(queryOptions)
        : sheinMarketAnalysisScript(queryOptions);

    // Ensure the store window is open (ignore if already open).
    await this.runCli(["store", "open", "--id", options.externalStoreId]).catch(() => undefined);

    await this.runCli([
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
    ]);

    const scriptBase64 = Buffer.from(script, "utf8").toString("base64");
    const execTimeoutMs = Math.max(this.timeoutMs, 180_000);
    const { stdout } = await this.runCli(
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

  async execPageScript(options: {
    externalStoreId: string;
    script: string;
    timeoutMs?: number;
  }): Promise<Record<string, unknown> | undefined> {
    const timeoutMs = options.timeoutMs ?? 60_000;
    const timeoutSeconds = Math.max(30, Math.ceil(timeoutMs / 1000) + 15);
    const scriptBase64 = Buffer.from(options.script, "utf8").toString("base64");
    const { stdout } = await this.runCli(
      [
        "page",
        "exec",
        "--store-id",
        options.externalStoreId,
        "--base64",
        scriptBase64,
        "--request-timeout",
        `${timeoutSeconds}s`,
      ],
      Math.max(this.timeoutMs, timeoutMs + 15_000),
    );
    return parsePageExecResult(stdout);
  }
}
