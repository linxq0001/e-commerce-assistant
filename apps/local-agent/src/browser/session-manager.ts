import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import type { BrowserSessionHandle, BrowserSessionProvider } from "../types.js";

function sanitizeProfileKey(key: string): string {
  const cleaned = key.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
  return cleaned.length > 0 ? cleaned : "default";
}

interface ManagedSession {
  context: BrowserContext;
  page: Page;
  profileDir: string;
  provider: "playwright" | "cloak";
  headless: boolean;
  closed: boolean;
}

function isSessionAlive(managed: ManagedSession): boolean {
  if (managed.closed) {
    return false;
  }
  const browser = managed.context.browser?.();
  if (browser && browser.isConnected?.() === false) {
    return false;
  }
  return true;
}

export class LocalBrowserSessionManager implements BrowserSessionProvider {
  private readonly baseProfileDir: string;
  private readonly defaultHeadless: boolean;
  private readonly sessions = new Map<string, ManagedSession>();

  constructor(options: { baseProfileDir: string; defaultHeadless?: boolean }) {
    this.baseProfileDir = options.baseProfileDir;
    this.defaultHeadless = options.defaultHeadless ?? false;
  }

  async acquireSession(options: {
    profileKey: string;
    provider: "playwright" | "cloak";
    proxyUrl?: string;
    headless?: boolean;
  }): Promise<BrowserSessionHandle> {
    const safeKey = sanitizeProfileKey(options.profileKey);
    const cacheKey = `${options.provider}:${safeKey}`;
    const headless = options.headless ?? this.defaultHeadless;
    const existing = this.sessions.get(cacheKey);
    if (existing) {
      if (existing.headless === headless && isSessionAlive(existing)) {
        try {
          if (existing.page.isClosed?.()) {
            existing.page =
              existing.context.pages().find((p) => !p.isClosed?.())
              ?? (await existing.context.newPage());
          }
          return this.wrapSession(cacheKey, safeKey, existing);
        } catch {
          // Stale or closed context; fall through to evict and relaunch.
        }
      }
      this.sessions.delete(cacheKey);
      await existing.context.close().catch(() => undefined);
    }

    // CloakBrowser Pro allows only 1 concurrent session per plan; close other cloak sessions first.
    if (options.provider === "cloak") {
      for (const [otherKey, otherSession] of Array.from(this.sessions.entries())) {
        if (otherSession.provider === "cloak" && otherKey !== cacheKey) {
          this.sessions.delete(otherKey);
          await otherSession.context.close().catch(() => undefined);
        }
      }
    }

    const profileDir = this.resolveProfileDir(options.provider, safeKey);
    await mkdir(profileDir, { recursive: true });

    const context = await this.launchPersistentContext({
      provider: options.provider,
      profileDir,
      headless,
      ...(options.proxyUrl ? { proxyUrl: options.proxyUrl } : {}),
    });

    const page = context.pages()[0] ?? (await context.newPage());
    const managed: ManagedSession = {
      context,
      page,
      profileDir,
      provider: options.provider,
      headless,
      closed: false,
    };
    const markClosed = () => {
      managed.closed = true;
      if (this.sessions.get(cacheKey) === managed) {
        this.sessions.delete(cacheKey);
      }
    };
    context.on?.("close", markClosed);
    context.browser?.()?.on?.("disconnected", markClosed);
    this.sessions.set(cacheKey, managed);
    return this.wrapSession(cacheKey, safeKey, managed);
  }

  protected async launchPersistentContext(options: {
    provider: "playwright" | "cloak";
    profileDir: string;
    headless: boolean;
    proxyUrl?: string;
  }): Promise<BrowserContext> {
    if (options.provider === "cloak") {
      const cloakModule = (await import("cloakbrowser")) as unknown as {
        launchPersistentContext?: (opts: {
          userDataDir: string;
          headless?: boolean;
          proxy?: string;
        }) => Promise<BrowserContext>;
      };
      if (typeof cloakModule.launchPersistentContext === "function") {
        return await cloakModule.launchPersistentContext({
          userDataDir: options.profileDir,
          headless: options.headless,
          ...(options.proxyUrl ? { proxy: options.proxyUrl } : {}),
        });
      }
    }

    const { chromium } = await import("playwright-core");
    return await chromium.launchPersistentContext(options.profileDir, {
      headless: options.headless,
      ...(options.proxyUrl ? { proxy: { server: options.proxyUrl } } : {}),
    });
  }

  private resolveProfileDir(provider: "playwright" | "cloak", safeKey: string): string {
    const legacyDir = process.env.COLLECTION_PROFILES_DIR?.trim();
    if (legacyDir) {
      if (safeKey === "collection-shein" && existsSync(resolve(legacyDir, "shein"))) {
        return resolve(legacyDir, "shein");
      }
      if (safeKey === "collection-1688" && existsSync(resolve(legacyDir, "1688"))) {
        return resolve(legacyDir, "1688");
      }
    }
    return resolve(this.baseProfileDir, provider, safeKey);
  }

  private wrapSession(
    cacheKey: string,
    profileKey: string,
    managed: ManagedSession,
  ): BrowserSessionHandle {
    const ensurePage = async (): Promise<Page> => {
      if (managed.page.isClosed?.()) {
        managed.page =
          managed.context.pages().find((p) => !p.isClosed?.())
          ?? (await managed.context.newPage());
      }
      return managed.page;
    };
    return {
      profileKey,
      profileDir: managed.profileDir,
      provider: managed.provider,
      context: managed.context,
      openUrl: async (url: string) => {
        const page = await ensurePage();
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
        return {
          finalUrl: page.url(),
          title: await page.title(),
        };
      },
      screenshot: async () => {
        const page = await ensurePage();
        const buffer = await page.screenshot({ type: "png", fullPage: false });
        return new Uint8Array(buffer);
      },
      close: async () => {
        this.sessions.delete(cacheKey);
        await managed.context.close().catch(() => undefined);
      },
    };
  }

  async closeProvider(provider: "playwright" | "cloak"): Promise<void> {
    const matching: ManagedSession[] = [];
    for (const [key, entry] of Array.from(this.sessions.entries())) {
      if (entry.provider === provider) {
        this.sessions.delete(key);
        matching.push(entry);
      }
    }
    await Promise.all(matching.map((entry) => entry.context.close().catch(() => undefined)));
  }

  async closeAll(): Promise<void> {
    const active = Array.from(this.sessions.values());
    this.sessions.clear();
    await Promise.all(active.map((entry) => entry.context.close().catch(() => undefined)));
  }
}
