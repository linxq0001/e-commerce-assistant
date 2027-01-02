import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { FatalJobError } from "../errors.js";
import {
  parseSheinMarketKeywordsPayload,
  parseSheinTrendingProductsPayload,
  sheinMarketAnalysisScript,
  sheinMarketAnalysisUrl,
  sheinTrendingProductsScript,
  sheinTrendingProductsUrl,
  type SheinMarketKeywordsOptions,
} from "../scrapers/shein-market-analysis.js";
import type {
  MarketingExecuteDiscountJobPayload,
  MarketingExecuteDiscountJobResult,
  MarketingInspectJobResult,
} from "@commerce/contracts";
import { runSheinDiscountExecution } from "../marketing/shein-discount-executor.js";
import { buildCaptchaProbeScript, isCaptchaChallengeResult } from "../marketing/shein-marketing-common.js";
import { runSheinMarketingInspect } from "../marketing/shein-marketing-inspect.js";
import {
  parseSheinProductAnalyticsPayload,
  sheinProductAnalyticsScript,
  sheinProductAnalyticsUrl,
  type SheinProductAnalyticsResult,
} from "../scrapers/shein-product-analytics.js";
import type { ZiniaoBridge, ZiniaoPageDriver, ZiniaoSessionResult } from "../types.js";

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

export interface SheinAutoLoginResult {
  attempted: boolean;
  loggedIn: boolean;
  reason: string;
  href?: string;
  title?: string;
}

/**
 * Builds a browser script for the SHEIN SSO login page that waits briefly for
 * Ziniao's autofill to populate account + password, clicks the primary login
 * button automatically, and waits for post-login redirect. Bails out safely
 * if credentials are empty or a captcha/2FA challenge appears.
 */
export function buildSheinAutoLoginScript(): string {
  return `(async () => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const isStillLoginPage = () => {
      const href = String(location.href || "");
      if (/#\\/login\\b|\\/login\\b|passport/i.test(href)) return true;
      if (href.toLowerCase().includes("geiwohuo.com")) {
        return !/#\\/(?:sbn|home|product|order|marketing|finance|data)\\b/i.test(href);
      }
      return false;
    };
    const isVisible = (el) => {
      if (!el || typeof el.getBoundingClientRect !== "function") return false;
      const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
      if (style && (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0)) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const isFilled = (el) => {
      if (!el) return false;
      if (typeof el.value === "string" && el.value.trim().length > 0) return true;
      try {
        if (el.matches(":-webkit-autofill")) return true;
      } catch {}
      try {
        if (el.matches(":autofill")) return true;
      } catch {}
      return false;
    };
    const hasBlockingChallenge = () => {
      const text = String((document.body && document.body.innerText) || "");
      if (/请完成安全验证|拖动滑块|滑动验证|图形验证码|短信验证码|手机验证|二次验证|密码错误|账号或密码错误|账号不存在/i.test(text)) {
        return true;
      }
      const captchaEl = document.querySelector("[class*='captcha' i], [id*='captcha' i], [class*='nc_wrapper' i], iframe[src*='captcha' i]");
      return Boolean(captchaEl && isVisible(captchaEl));
    };
    const findCredentialInputs = () => {
      const passwordInputs = Array.from(document.querySelectorAll("input[type='password']")).filter(isVisible);
      const passwordInput = passwordInputs[0] || null;
      const accountInputs = Array.from(
        document.querySelectorAll("input[type='text'], input:not([type]), input[type='tel'], input[type='email']"),
      ).filter((el) => isVisible(el) && el !== passwordInput);
      const accountInput = accountInputs[0] || null;
      return { accountInput, passwordInput };
    };
    const findLoginButton = (passwordInput) => {
      const matchBtn = (el) => {
        if (!isVisible(el)) return false;
        if (el.disabled || el.getAttribute("aria-disabled") === "true") return false;
        const raw = el.tagName === "INPUT" ? el.value : el.textContent;
        const label = String(raw || "").replace(/\\s+/g, "").trim();
        return /^(登录(?:登录)?|signin|login)$/i.test(label);
      };
      const scope = (passwordInput && (passwordInput.closest("form") || passwordInput.closest("[class*='login' i]"))) || document;
      const scoped = Array.from(scope.querySelectorAll("button, [role='button'], input[type='submit']")).find(matchBtn);
      if (scoped) return scoped;
      return Array.from(document.querySelectorAll("button, [role='button'], input[type='submit']")).find(matchBtn) || null;
    };

    if (location.origin !== "https://sso.geiwohuo.com") {
      return { attempted: false, loggedIn: false, reason: "unexpected_origin" };
    }
    if (!isStillLoginPage()) {
      return { attempted: false, loggedIn: true, reason: "already_logged_in", href: location.href, title: document.title };
    }

    // Wait up to 4.5s for Ziniao's password manager to autofill account & password.
    const fillDeadline = Date.now() + 4500;
    let accountInput = null;
    let passwordInput = null;
    while (Date.now() < fillDeadline) {
      if (!isStillLoginPage()) {
        return { attempted: false, loggedIn: true, reason: "already_logged_in", href: location.href, title: document.title };
      }
      if (hasBlockingChallenge()) {
        return { attempted: false, loggedIn: false, reason: "captcha_or_challenge", href: location.href, title: document.title };
      }
      ({ accountInput, passwordInput } = findCredentialInputs());
      if (isFilled(accountInput) && isFilled(passwordInput)) {
        break;
      }
      await sleep(250);
    }

    if (!isStillLoginPage()) {
      return { attempted: false, loggedIn: true, reason: "already_logged_in", href: location.href, title: document.title };
    }
    if (hasBlockingChallenge()) {
      return { attempted: false, loggedIn: false, reason: "captcha_or_challenge", href: location.href, title: document.title };
    }
    if (!isFilled(accountInput) || !isFilled(passwordInput)) {
      return { attempted: false, loggedIn: false, reason: "credentials_empty", href: location.href, title: document.title };
    }

    const loginBtn = findLoginButton(passwordInput);
    if (!loginBtn) {
      return { attempted: false, loggedIn: false, reason: "login_button_not_found", href: location.href, title: document.title };
    }

    try { loginBtn.focus(); } catch {}
    loginBtn.click();

    // Wait up to 12s for SSO redirect to complete.
    const navDeadline = Date.now() + 12000;
    while (Date.now() < navDeadline) {
      await sleep(300);
      if (!isStillLoginPage()) {
        await sleep(600);
        return { attempted: true, loggedIn: true, reason: "auto_login_succeeded", href: location.href, title: document.title };
      }
      if (hasBlockingChallenge()) {
        return { attempted: true, loggedIn: false, reason: "challenge_after_click", href: location.href, title: document.title };
      }
    }

    return { attempted: true, loggedIn: false, reason: "login_timeout", href: location.href, title: document.title };
  })()`;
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

const analyticsTab = z.object({
  externalStoreId: z.string().min(1),
  targetId: z.string().min(1),
  seller: z.string().min(1),
});

const TARGET_CACHE_TTL_MS = 60_000;

interface CachedStoreTarget {
  targetId?: string;
  cdpUrl?: string;
  cachedAt: number;
}

export class CliZiniaoBridge implements ZiniaoBridge {
  private readonly analyticsTabsFile: string;
  private readonly bin: string;
  private readonly execCommand: CommandExecutor;
  private readonly timeoutMs: number;
  private cliSessionId: string | undefined;
  private sessionStartPromise: Promise<string> | null = null;
  private readonly targetCache = new Map<string, CachedStoreTarget>();

  constructor(options: {
    bin: string;
    analyticsTabsFile?: string;
    execCommand?: CommandExecutor;
    timeoutMs?: number;
    sessionId?: string;
  }) {
    this.bin = options.bin;
    this.analyticsTabsFile = options.analyticsTabsFile ?? join(homedir(), ".eca-local-agent", "product-analytics-tabs.json");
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

  private async tryAutoSubmitLogin(
    externalStoreId: string,
    targetId?: string,
  ): Promise<SheinAutoLoginResult> {
    try {
      let resolvedTargetId = targetId;
      if (!resolvedTargetId) {
        const pages = await this.listPages(externalStoreId).catch(() => []);
        resolvedTargetId = pickPreferredPage(pages)?.targetId;
      }
      const scriptBase64 = Buffer.from(buildSheinAutoLoginScript(), "utf8").toString("base64");
      const { stdout } = await this.runCli(
        [
          "page",
          "exec",
          "--store-id",
          externalStoreId,
          ...(resolvedTargetId ? ["--target-id", resolvedTargetId] : []),
          "--base64",
          scriptBase64,
          "--timeout",
          "25000",
        ],
        Math.min(this.timeoutMs, 40_000),
      );
      const parsed = parsePageExecResult(stdout);
      const loggedIn = parsed?.loggedIn === true;
      const attempted = parsed?.attempted === true;
      const reason = typeof parsed?.reason === "string" ? parsed.reason : loggedIn ? "auto_login_succeeded" : "not_logged_in";
      const href = findStringProperty(parsed, "href");
      const title = findStringProperty(parsed, "title");
      return {
        attempted,
        loggedIn,
        reason,
        ...(href ? { href } : {}),
        ...(title ? { title } : {}),
      };
    } catch {
      return { attempted: false, loggedIn: false, reason: "auto_login_exec_error" };
    }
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
      let loginRequired = isAuthChallengePage(currentUrl, currentTitle);
      if (!explicitDisconnected && loginRequired) {
        const autoLogin = await this.tryAutoSubmitLogin(options.externalStoreId);
        if (autoLogin.loggedIn) {
          loginRequired = false;
        }
      }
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
        const autoLogin = await this.tryAutoSubmitLogin(options.externalStoreId, targetId);
        if (!autoLogin.loggedIn) {
          return {
            externalStoreId: options.externalStoreId,
            connected: false,
            ...(cdpUrl ? { cdpUrl } : {}),
            detailCode: "ziniao_login_required",
            rawOutput: stdout.trim(),
          };
        }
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
    let authPending = isAuthChallengePage(href, title);
    if (authPending) {
      const autoLogin = await this.tryAutoSubmitLogin(options.externalStoreId, targetId);
      if (autoLogin.loggedIn) {
        authPending = false;
      }
    }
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
    const runAnalysisScript = async () => {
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
      return parsePageExecResult(stdout);
    };

    let parsed = await runAnalysisScript();
    if (parsed?.ok === false && parsed?.code === "needs_login") {
      const autoLogin = await this.tryAutoSubmitLogin(options.externalStoreId, targetPage?.targetId);
      if (autoLogin.loggedIn) {
        if (!autoLogin.href || !autoLogin.href.includes(url)) {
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
        parsed = await runAnalysisScript();
      }
    }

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
    dateUs?: string;
  }): Promise<SheinProductAnalyticsResult> {
    const { storeId, externalStoreId, dateUs } = options;
    const config = await readFile(this.analyticsTabsFile, "utf8").catch(() => "");
    const tab = analyticsTab.safeParse(tryParseJson(config)?.[storeId]);
    if (!dateUs || !tab.success || tab.data.externalStoreId !== externalStoreId) {
      throw new FatalJobError("traffic_tab_unbound", "已跳过，缺少目标日或本店未绑定商品明细专用页。");
    }
    const { targetId, seller } = tab.data;
    const checkTab = async () => {
      const { stdout } = await this.runCli(["page", "list", "--store-id", externalStoreId]);
      const list = tryParseJson(stdout);
      if (list?.ok !== true || findObjectProperty(list, "data")?.storeId !== externalStoreId) {
        throw new FatalJobError("traffic_wrong_store", "已跳过，紫鸟店铺身份与绑定不符。");
      }
      const pages = extractPagesFromListOutput(stdout);
      const pinned = pages.find((page) => page.targetId === targetId);
      if (pinned?.url?.startsWith("https://sso.geiwohuo.com/#/login/")) return "login";
      if (pinned?.url !== sheinProductAnalyticsUrl
        || pages.filter((page) => page.url === sheinProductAnalyticsUrl).length !== 1) {
        throw new FatalJobError("traffic_tab_missing", "已跳过，请检查专用页登录、页签绑定及商品明细页是否唯一。");
      }
      return "ready";
    };
    const loginRequired = () => parseSheinProductAnalyticsPayload({ ok: false, code: "needs_login" });
    try {
      await this.ensureCliSession();
      if (await checkTab() === "login") return loginRequired();
      const collect = (refreshOnly = false) => this.execPageScript({
        externalStoreId, targetId, timeoutMs: 180_000, verifyTarget: true,
        script: sheinProductAnalyticsScript({ ...options, seller, refreshOnly }),
      });
      let result = await collect();
      // An overnight SPA may retain yesterday's cutoff. Refresh only the same idle,
      // revalidated page once, before requesting either traffic window.
      if (result?.code === "traffic_date_not_ready") {
        if (await checkTab() === "login") return loginRequired();
        result = await collect(true);
        if (result?.code === "traffic_refreshing") {
          await new Promise((resolve) => setTimeout(resolve, 5000));
          if (await checkTab() === "login") return loginRequired();
          result = await collect();
        }
      }
      if (result?.code === "traffic_tab_busy") {
        throw new FatalJobError("traffic_tab_busy", "已跳过，专用页正在使用或店铺身份与绑定不符。");
      }
      if (result?.code === "blocked_captcha") {
        throw new FatalJobError("blocked_captcha", "专用页检测到安全验证，已停止流量采集。");
      }
      if (result?.code === "traffic_date_not_ready") {
        throw new FatalJobError("traffic_date_not_ready", "平台尚未提供目标日流量，出数后请按店重试。");
      }
      const analytics = parseSheinProductAnalyticsPayload(result);
      if (!analytics.needsLogin && !analytics.pageCounts) throw new Error("traffic_incomplete");
      return analytics;
    } catch (error) {
      if (error instanceof FatalJobError) throw error;
      // An SSO redirect can destroy the execution context before the script reports login expiry.
      if (isAuthErrorMessage(error) || await checkTab().catch(() => null) === "login") return loginRequired();
      throw new FatalJobError("traffic_incomplete", "专用页或分页回执未通过校验，未写入流量，请按店检查。");
    }
  }

  createPageDriver(externalStoreId: string): ZiniaoPageDriver {
    let activeTargetId: string | undefined;

    const ensureTargetId = async (): Promise<string | undefined> => {
      if (activeTargetId) return activeTargetId;
      const pages = await this.listPages(externalStoreId).catch(() => []);
      activeTargetId = pickPreferredPage(pages)?.targetId;
      return activeTargetId;
    };

    return {
      ensureStoreReady: async ({ storeId, externalStoreName }) => {
        const config = await readFile(this.analyticsTabsFile, "utf8").catch(() => "");
        const tab = analyticsTab.safeParse(tryParseJson(config)?.[storeId]);
        const reservedTargetId = tab.success && tab.data.externalStoreId === externalStoreId
          ? tab.data.targetId
          : undefined;
        let pages = reservedTargetId
          ? await this.listPages(externalStoreId)
          : await this.listPages(externalStoreId).catch(() => []);
        if (reservedTargetId) {
          pages = pages.filter((page) => page.targetId !== reservedTargetId);
          if (!pages.length) return { connected: false, detailCode: "marketing_tab_unavailable" };
        }
        if (pages.length === 0) {
          const opened = await this.openStore({
            externalStoreId,
            storeId,
            ...(externalStoreName ? { externalStoreName } : {}),
          });
          if (!opened.connected) {
            return { connected: false, detailCode: opened.detailCode ?? "ziniao_login_required" };
          }
          pages = await this.listPages(externalStoreId).catch(() => []);
        }
        const preferred = pickPreferredPage(pages);
        activeTargetId = preferred?.targetId;
        const probe = await this.execPageScript({
          externalStoreId,
          script: buildCaptchaProbeScript(),
          timeoutMs: 15_000,
          ...(activeTargetId ? { targetId: activeTargetId } : {}),
        });
        if (isCaptchaChallengeResult(probe)) {
          return {
            connected: false,
            blockedCaptcha: true,
            ...(typeof probe?.href === "string" ? { href: probe.href } : {}),
            detailCode: "blocked_captcha",
          };
        }
        if (probe?.needsLogin === true) {
          const autoLogin = await this.tryAutoSubmitLogin(externalStoreId, activeTargetId);
          if (!autoLogin.loggedIn) {
            if (
              autoLogin.reason === "captcha_or_challenge"
              || autoLogin.reason === "challenge_after_click"
            ) {
              return {
                connected: false,
                blockedCaptcha: true,
                ...(autoLogin.href ? { href: autoLogin.href } : {}),
                detailCode: "blocked_captcha",
              };
            }
            return {
              connected: false,
              ...(autoLogin.href ? { href: autoLogin.href } : {}),
              detailCode: "ziniao_login_required",
            };
          }
          return {
            connected: true,
            ...(autoLogin.href ? { href: autoLogin.href } : {}),
          };
        }
        return {
          connected: true,
          ...(typeof probe?.href === "string"
            ? { href: probe.href }
            : preferred?.url
              ? { href: preferred.url }
              : {}),
        };
      },
      visit: async (url: string) => {
        const targetId = await ensureTargetId();
        await this.runCli([
          "page",
          "visit",
          "--store-id",
          externalStoreId,
          ...(targetId ? ["--target-id", targetId] : []),
          "--url",
          url,
          "--wait-until",
          "domcontentloaded",
          "--timeout",
          "30000",
        ]);
      },
      exec: async (script: string, timeoutMs = 30_000) => {
        const targetId = await ensureTargetId();
        return await this.execPageScript({
          externalStoreId,
          script,
          timeoutMs,
          ...(targetId ? { targetId } : {}),
        });
      },
      clickViewportCss: async (x: number, y: number) => {
        const targetId = await ensureTargetId();
        await this.runCli([
          "page",
          "click",
          "--store-id",
          externalStoreId,
          ...(targetId ? ["--target-id", targetId] : []),
          "--x",
          String(Math.round(x)),
          "--y",
          String(Math.round(y)),
          "--coordinate-space",
          "viewport-css",
        ]);
      },
      inputBySelector: async (selector: string, text: string, opts?: { clear?: boolean }) => {
        const targetId = await ensureTargetId();
        await this.runCli([
          "page",
          "input",
          "--store-id",
          externalStoreId,
          ...(targetId ? ["--target-id", targetId] : []),
          "--selector",
          selector,
          "--text",
          text,
          ...(opts?.clear !== false ? ["--clear"] : []),
        ]);
      },
    };
  }

  async runMarketingInspect(options: {
    externalStoreId: string;
    storeId: string;
    externalStoreName?: string;
  }): Promise<MarketingInspectJobResult> {
    const driver = this.createPageDriver(options.externalStoreId);
    return await runSheinMarketingInspect(driver, options);
  }

  async runMarketingExecuteDiscount(
    payload: MarketingExecuteDiscountJobPayload,
  ): Promise<MarketingExecuteDiscountJobResult> {
    const driver = this.createPageDriver(payload.externalStoreId ?? payload.storeId);
    return await runSheinDiscountExecution(driver, payload);
  }

  async execPageScript(options: {
    externalStoreId: string;
    script: string;
    timeoutMs?: number;
    targetId?: string;
    verifyTarget?: boolean;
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
    if (options.verifyTarget) {
      const response = tryParseJson(stdout);
      const data = findObjectProperty(response, "data");
      if (response?.ok !== true || data?.storeId !== options.externalStoreId
        || findObjectProperty(data, "data")?.targetId !== options.targetId) {
        throw new FatalJobError("traffic_wrong_target", "专用页回执身份不符，拒绝回写。");
      }
    }
    return parsePageExecResult(stdout);
  }
}
