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
import {
  parseSheinProductAnalyticsPayload,
  sheinProductAnalyticsScript,
  sheinProductAnalyticsUrl,
  type SheinProductAnalyticsResult,
} from "../scrapers/shein-product-analytics.js";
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

interface ZiniaoPageEntry {
  targetId: string;
  title?: string;
  url?: string;
  selected?: boolean;
}

export function isAuthChallengePage(url: string | undefined, title: string | undefined): boolean {
  const rawUrl = (url ?? "").trim();
  const combined = `${rawUrl} ${title ?? ""}`.toLowerCase();
  if (
    combined.includes("login")
    || combined.includes("signin")
    || combined.includes("passport")
    || combined.includes("captcha")
    || combined.includes("verify")
    || combined.includes("账号登录")
    || combined.includes("扫码登录")
    || combined.includes("安全验证")
  ) {
    return true;
  }
  if (rawUrl.toLowerCase().includes("sso.geiwohuo.com")) {
    const hasLoggedInRoute = /#\/(?:sbn|home|product|order|marketing|finance|data)\b/i.test(rawUrl);
    return !hasLoggedInRoute;
  }
  return false;
}

function hasExplicitSessionFlag(args: string[]): boolean {
  return args.includes("--session") || args.some((arg) => arg.startsWith("--session="));
}

function withSessionArgs(args: string[], sessionId?: string): string[] {
  if (!sessionId || args[0] === "session" || hasExplicitSessionFlag(args)) {
    return args;
  }
  return [...args, "--session", sessionId];
}

function isCliSessionRequiredError(error: unknown): boolean {
  const execErr = error as { stdout?: unknown; stderr?: unknown; message?: unknown };
  const stdoutText = typeof execErr?.stdout === "string" ? execErr.stdout : "";
  const stderrText = typeof execErr?.stderr === "string" ? execErr.stderr : "";
  const parsed = tryParseJson(stderrText) ?? tryParseJson(stdoutText);
  const zclawErr = parsed?.error && typeof parsed.error === "object"
    ? parsed.error as Record<string, unknown>
    : null;
  if (zclawErr) {
    if (zclawErr.reasonCode === "CLI_SESSION_REQUIRED" || zclawErr.type === "session_required") {
      return true;
    }
    if (typeof zclawErr.message === "string" && /需要\s*CLI\s*任务会话/.test(zclawErr.message)) {
      return true;
    }
  }
  const rawMsg = error instanceof Error ? error.message : String(error);
  const combined = `${stderrText}\n${stdoutText}\n${rawMsg}`;
  return /CLI_SESSION_REQUIRED|session_required|需要\s*CLI\s*任务会话/i.test(combined);
}

function isAuthErrorMessage(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /needs_login|unauth|login_required|captcha|账号登录|扫码登录|安全验证/i.test(message);
}

function formatZiniaoCliError(args: string[], error: unknown): Error {
  const execErr = error as { stdout?: unknown; stderr?: unknown; message?: unknown };
  const stdoutText = typeof execErr?.stdout === "string" ? execErr.stdout : "";
  const stderrText = typeof execErr?.stderr === "string" ? execErr.stderr : "";
  const parsed = tryParseJson(stdoutText) ?? tryParseJson(stderrText);
  const zclawErr = parsed?.error && typeof parsed.error === "object"
    ? parsed.error as Record<string, unknown>
    : null;
  const errMsg = typeof zclawErr?.message === "string" ? zclawErr.message.trim() : "";
  const cmdLabel = args.slice(0, 2).join(" ");
  if (errMsg) {
    return new Error(`ziniao-cli ${cmdLabel} failed: ${errMsg}`);
  }
  const rawMsg = error instanceof Error ? error.message : String(error);
  const sanitized = rawMsg.replace(/--base64\s+\S+/g, "--base64 <omitted>");
  return new Error(sanitized.length > 400 ? `${sanitized.slice(0, 400)}...` : sanitized);
}

function extractPagesFromListOutput(stdout: string): ZiniaoPageEntry[] {
  const outer = tryParseJson(stdout);
  if (!outer) return [];
  const data = outer.data && typeof outer.data === "object" ? outer.data as Record<string, unknown> : outer;
  const inner = data.data && typeof data.data === "object" ? data.data as Record<string, unknown> : data;
  const pages = inner.pages;
  if (!Array.isArray(pages)) return [];
  return pages
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item) => ({
      targetId: typeof item.targetId === "string" ? item.targetId.trim() : "",
      ...(typeof item.title === "string" ? { title: item.title } : {}),
      ...(typeof item.url === "string" ? { url: item.url } : {}),
      ...(typeof item.selected === "boolean" ? { selected: item.selected } : {}),
    }))
    .filter((item) => item.targetId.length > 0);
}

function pickPreferredPage(pages: ZiniaoPageEntry[], preferredUrl?: string): ZiniaoPageEntry | undefined {
  if (pages.length === 0) return undefined;
  if (preferredUrl) {
    const exact = pages.find((p) => p.url && p.url.includes(preferredUrl));
    if (exact) return exact;
    const baseKey = preferredUrl.split("?")[0];
    if (baseKey) {
      const samePath = pages.find((p) => p.url && p.url.includes(baseKey));
      if (samePath) return samePath;
    }
  }
  return pages.find((p) => p.selected) ?? pages.find((p) => p.url && /shein|geiwohuo/i.test(p.url)) ?? pages[0];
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

const TARGET_CACHE_TTL_MS = 60_000;

interface CachedStoreTarget {
  targetId?: string;
  cdpUrl?: string;
  cachedAt: number;
}

export class CliZiniaoBridge implements ZiniaoBridge {
  private readonly bin: string;
  private readonly execCommand: CommandExecutor;
  private readonly timeoutMs: number;
  private cliSessionId: string | undefined;
  private sessionStartPromise: Promise<string> | null = null;
  private readonly targetCache = new Map<string, CachedStoreTarget>();

  constructor(options: {
    bin: string;
    execCommand?: CommandExecutor;
    timeoutMs?: number;
    sessionId?: string;
  }) {
    this.bin = options.bin;
    this.execCommand = options.execCommand ?? defaultCommandExecutor;
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.cliSessionId = options.sessionId?.trim() || undefined;
  }

  private async ensureCliSession(failedSessionId?: string): Promise<string> {
    if (this.cliSessionId && this.cliSessionId !== failedSessionId) {
      return this.cliSessionId;
    }
    if (failedSessionId !== undefined && this.cliSessionId === failedSessionId) {
      this.cliSessionId = undefined;
    }
    if (this.sessionStartPromise) {
      return this.sessionStartPromise;
    }
    const promise = (async () => {
      const { stdout } = await this.execCommand(
        this.bin,
        [
          "session",
          "start",
          "--agent",
          "e-commerce-assistant",
          "--model",
          "other",
          "--summary",
          "local-agent ziniao browser automation",
        ],
        Math.min(this.timeoutMs, 30_000),
      );
      const parsed = tryParseJson(stdout);
      const sessionId =
        findStringProperty(parsed, "cli_session_id") ?? findStringProperty(parsed, "session_id");
      if (!sessionId) {
        throw new Error("ziniao-cli session start succeeded without returning a cli_session_id");
      }
      this.cliSessionId = sessionId;
      return sessionId;
    })();
    this.sessionStartPromise = promise;
    try {
      return await promise;
    } finally {
      if (this.sessionStartPromise === promise) {
        this.sessionStartPromise = null;
      }
    }
  }

  private async runCli(args: string[], timeoutMs = this.timeoutMs): Promise<{ stdout: string; stderr: string }> {
    const usedSessionId = this.cliSessionId;
    const effectiveArgs = withSessionArgs(args, usedSessionId);
    try {
      return await this.execCommand(this.bin, resolveZiniaoCliArgs(effectiveArgs), timeoutMs);
    } catch (error) {
      if (
        args[0] !== "session"
        && !hasExplicitSessionFlag(args)
        && isCliSessionRequiredError(error)
      ) {
        const sessionId = await this.ensureCliSession(usedSessionId);
        const retryArgs = withSessionArgs(args, sessionId);
        try {
          return await this.execCommand(this.bin, resolveZiniaoCliArgs(retryArgs), timeoutMs);
        } catch (retryError) {
          throw formatZiniaoCliError(args, retryError);
        }
      }
      throw formatZiniaoCliError(args, error);
    }
  }

  async close(): Promise<void> {
    const sessionId = this.cliSessionId;
    if (!sessionId) return;
    this.cliSessionId = undefined;
    try {
      await this.execCommand(
        this.bin,
        ["session", "end", sessionId],
        Math.min(this.timeoutMs, 10_000),
      );
    } catch {
      // Best-effort cleanup on shutdown.
    }
  }

  private async listPages(externalStoreId: string): Promise<ZiniaoPageEntry[]> {
    const { stdout } = await this.runCli(["page", "list", "--store-id", externalStoreId], Math.min(this.timeoutMs, 20_000));
    return extractPagesFromListOutput(stdout);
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
    args.push("--url", DEFAULT_ZINIAO_SSO_URL, "--request-timeout", "120s");

    try {
      const { stdout } = await this.runCli(args, Math.max(this.timeoutMs, 135_000));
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

  private getCachedTarget(externalStoreId: string): CachedStoreTarget | undefined {
    const cached = this.targetCache.get(externalStoreId);
    if (!cached) return undefined;
    if (Date.now() - cached.cachedAt > TARGET_CACHE_TTL_MS) {
      this.targetCache.delete(externalStoreId);
      return undefined;
    }
    return cached;
  }

  private setCachedTarget(externalStoreId: string, entry: { targetId?: string; cdpUrl?: string }): void {
    this.targetCache.set(externalStoreId, {
      ...(entry.targetId ? { targetId: entry.targetId } : {}),
      ...(entry.cdpUrl ? { cdpUrl: entry.cdpUrl } : {}),
      cachedAt: Date.now(),
    });
  }

  async verifyStoreConnection(options: {
    externalStoreId: string;
    storeId: string;
  }): Promise<ZiniaoSessionResult> {
    const probeScript = "JSON.stringify({ href: location.href, title: document.title })";
    const runProbe = async (targetId: string | undefined) => {
      return await this.runCli([
        "page",
        "exec",
        "--store-id",
        options.externalStoreId,
        ...(targetId ? ["--target-id", targetId] : []),
        "--script",
        probeScript,
        "--timeout",
        "15000",
      ]);
    };

    try {
      const cached = this.getCachedTarget(options.externalStoreId);
      let targetId = cached?.targetId;
      let stdout: string;

      if (targetId) {
        try {
          ({ stdout } = await runProbe(targetId));
        } catch {
          this.targetCache.delete(options.externalStoreId);
          targetId = undefined;
          try {
            const pages = await this.listPages(options.externalStoreId);
            targetId = pickPreferredPage(pages)?.targetId;
          } catch {
            targetId = undefined;
          }
          ({ stdout } = await runProbe(targetId));
        }
      } else {
        try {
          const pages = await this.listPages(options.externalStoreId);
          targetId = pickPreferredPage(pages)?.targetId;
        } catch {
          targetId = undefined;
        }
        ({ stdout } = await runProbe(targetId));
      }

      const parsed = parsePageExecResult(stdout);
      const href = findStringProperty(parsed, "href") ?? findStringProperty(parsed, "url");
      const title = findStringProperty(parsed, "title");
      const cdpUrl =
        findStringProperty(parsed, "cdpUrl") ?? findStringProperty(parsed, "wsEndpoint");
      if (targetId || cdpUrl) {
        this.setCachedTarget(options.externalStoreId, {
          ...(targetId ? { targetId } : {}),
          ...(cdpUrl ? { cdpUrl } : {}),
        });
      }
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
      this.targetCache.delete(options.externalStoreId);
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
    await this.runCli(
      [
        "store",
        "open",
        "--id",
        options.externalStoreId,
        "--url",
        DEFAULT_SHEIN_SELLER_URL,
        "--request-timeout",
        "120s",
      ],
      Math.max(this.timeoutMs, 135_000),
    ).catch(() => undefined);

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
    let targetId: string | undefined;
    try {
      const pages = await this.listPages(options.externalStoreId);
      targetId = pickPreferredPage(pages)?.targetId;
    } catch {
      targetId = undefined;
    }
    const { stdout } = await this.runCli([
      "page",
      "exec",
      "--store-id",
      options.externalStoreId,
      ...(targetId ? ["--target-id", targetId] : []),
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

    let pages: ZiniaoPageEntry[] = [];
    try {
      pages = await this.listPages(options.externalStoreId);
    } catch {
      pages = [];
    }

    let targetPage: ZiniaoPageEntry | undefined;
    if (pages.length === 0) {
      await this.runCli(
        [
          "store",
          "open",
          "--id",
          options.externalStoreId,
          "--url",
          url,
          "--request-timeout",
          "120s",
        ],
        Math.max(this.timeoutMs, 135_000),
      );
      pages = await this.listPages(options.externalStoreId).catch(() => []);
      targetPage = pickPreferredPage(pages, url);
    } else {
      targetPage = pickPreferredPage(pages, url);
      if (!targetPage?.url || !targetPage.url.includes(url)) {
        await this.runCli([
          "page",
          "visit",
          "--store-id",
          options.externalStoreId,
          ...(targetPage?.targetId ? ["--target-id", targetPage.targetId] : []),
          "--url",
          url,
          "--wait-until",
          "domcontentloaded",
          "--timeout",
          "30000",
        ]);
      }
    }

    const scriptBase64 = Buffer.from(script, "utf8").toString("base64");
    const execTimeoutMs = Math.max(this.timeoutMs, 210_000);
    const { stdout } = await this.runCli(
      [
        "page",
        "exec",
        "--store-id",
        options.externalStoreId,
        ...(targetPage?.targetId ? ["--target-id", targetPage.targetId] : []),
        "--base64",
        scriptBase64,
        "--timeout",
        "180000",
        "--request-timeout",
        "195s",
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

  async runProductAnalytics(options: {
    externalStoreId: string;
    storeId: string;
    maxPages?: number;
  }): Promise<SheinProductAnalyticsResult> {
    const url = sheinProductAnalyticsUrl;
    const script = sheinProductAnalyticsScript({
      ...(options.maxPages !== undefined ? { maxPages: options.maxPages } : {}),
    });

    let pages: ZiniaoPageEntry[] = [];
    try {
      pages = await this.listPages(options.externalStoreId);
    } catch {
      pages = [];
    }

    let targetPage: ZiniaoPageEntry | undefined;
    if (pages.length === 0) {
      await this.runCli(
        [
          "store",
          "open",
          "--id",
          options.externalStoreId,
          "--url",
          url,
          "--request-timeout",
          "120s",
        ],
        Math.max(this.timeoutMs, 135_000),
      );
      pages = await this.listPages(options.externalStoreId).catch(() => []);
      targetPage = pickPreferredPage(pages, url);
    } else {
      targetPage = pickPreferredPage(pages, url);
      if (!targetPage?.url || !targetPage.url.includes("#/sbn/merchandise/details")) {
        await this.runCli([
          "page",
          "visit",
          "--store-id",
          options.externalStoreId,
          ...(targetPage?.targetId ? ["--target-id", targetPage.targetId] : []),
          "--url",
          url,
          "--wait-until",
          "domcontentloaded",
          "--timeout",
          "30000",
        ]);
      }
    }

    const scriptBase64 = Buffer.from(script, "utf8").toString("base64");
    const execTimeoutMs = Math.max(this.timeoutMs, 210_000);
    const { stdout } = await this.runCli(
      [
        "page",
        "exec",
        "--store-id",
        options.externalStoreId,
        ...(targetPage?.targetId ? ["--target-id", targetPage.targetId] : []),
        "--base64",
        scriptBase64,
        "--timeout",
        "180000",
        "--request-timeout",
        "195s",
      ],
      execTimeoutMs,
    );

    const parsed = parsePageExecResult(stdout);
    return parseSheinProductAnalyticsPayload(parsed);
  }

  async execPageScript(options: {
    externalStoreId: string;
    script: string;
    timeoutMs?: number;
    targetId?: string;
  }): Promise<Record<string, unknown> | undefined> {
    const timeoutMs = options.timeoutMs ?? 60_000;
    const timeoutSeconds = Math.min(300, Math.max(60, Math.ceil(timeoutMs / 1000) + 15));
    const scriptBase64 = Buffer.from(options.script, "utf8").toString("base64");
    const { stdout } = await this.runCli(
      [
        "page",
        "exec",
        "--store-id",
        options.externalStoreId,
        ...(options.targetId ? ["--target-id", options.targetId] : []),
        "--base64",
        scriptBase64,
        "--timeout",
        String(timeoutMs),
        "--request-timeout",
        `${timeoutSeconds}s`,
      ],
      Math.max(this.timeoutMs, timeoutMs + 15_000),
    );
    return parsePageExecResult(stdout);
  }
}
