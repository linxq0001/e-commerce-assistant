import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { afterEach, describe, expect, test, vi } from "vitest";

const cloakLaunchPersistentContextMock = vi.fn();
vi.mock("cloakbrowser", () => ({
  launchPersistentContext: cloakLaunchPersistentContextMock,
}));

import { LocalBrowserSessionManager } from "../src/browser/session-manager.js";

function createFakeContext(closeFn: () => Promise<void>): BrowserContext {
  const fakePage = {
    goto: vi.fn(),
    url: vi.fn(() => "about:blank"),
    title: vi.fn(async () => ""),
    screenshot: vi.fn(async () => Buffer.from("")),
  } as unknown as Page;
  return {
    pages: () => [fakePage],
    newPage: vi.fn(async () => fakePage),
    close: vi.fn(closeFn),
  } as unknown as BrowserContext;
}

class TestableSessionManager extends LocalBrowserSessionManager {
  public readonly launches: Array<{ provider: string; headless: boolean; close: ReturnType<typeof vi.fn> }> = [];

  protected override async launchPersistentContext(options: {
    provider: "playwright" | "cloak";
    profileDir: string;
    headless: boolean;
    proxyUrl?: string;
  }): Promise<BrowserContext> {
    const close = vi.fn(async () => undefined);
    this.launches.push({ provider: options.provider, headless: options.headless, close });
    return createFakeContext(close);
  }
}

describe("LocalBrowserSessionManager", () => {
  let tempDir = "";

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
      tempDir = "";
    }
  });

  test("reuses cached session when headless mode matches and relaunches when it changes", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "eca-session-mgr-"));
    const manager = new TestableSessionManager({
      baseProfileDir: tempDir,
      defaultHeadless: true,
    });

    const first = await manager.acquireSession({
      profileKey: "collection-1688",
      provider: "cloak",
      headless: true,
    });
    const second = await manager.acquireSession({
      profileKey: "collection-1688",
      provider: "cloak",
      headless: true,
    });
    expect(manager.launches).toHaveLength(1);
    expect(second.context).toBe(first.context);

    const visible = await manager.acquireSession({
      profileKey: "collection-1688",
      provider: "cloak",
      headless: false,
    });
    expect(manager.launches).toHaveLength(2);
    expect(manager.launches[0]?.close).toHaveBeenCalledTimes(1);
    expect(manager.launches[1]?.headless).toBe(false);
    expect(visible.context).not.toBe(first.context);
  });

  test("passes a single options object with userDataDir to cloakbrowser.launchPersistentContext", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "eca-session-mgr-cloak-"));
    const close = vi.fn(async () => undefined);
    cloakLaunchPersistentContextMock.mockReset();
    cloakLaunchPersistentContextMock.mockResolvedValue(createFakeContext(close));

    const manager = new LocalBrowserSessionManager({
      baseProfileDir: tempDir,
      defaultHeadless: true,
    });

    await manager.acquireSession({
      profileKey: "collection-1688",
      provider: "cloak",
      headless: false,
      proxyUrl: "http://127.0.0.1:7890",
    });

    expect(cloakLaunchPersistentContextMock).toHaveBeenCalledTimes(1);
    expect(cloakLaunchPersistentContextMock).toHaveBeenCalledWith({
      userDataDir: expect.stringContaining("collection-1688"),
      headless: false,
      proxy: "http://127.0.0.1:7890",
    });
  });

  test("closeProvider closes only sessions for the requested provider", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "eca-session-mgr-provider-"));
    const manager = new TestableSessionManager({
      baseProfileDir: tempDir,
      defaultHeadless: true,
    });

    await manager.acquireSession({
      profileKey: "collection-1688",
      provider: "cloak",
      headless: true,
    });
    await manager.acquireSession({
      profileKey: "other-playwright",
      provider: "playwright",
      headless: true,
    });

    expect(manager.launches).toHaveLength(2);
    await manager.closeProvider("cloak");

    expect(manager.launches[0]?.close).toHaveBeenCalledTimes(1);
    expect(manager.launches[1]?.close).not.toHaveBeenCalled();

    // Closing all afterward only closes the remaining playwright session.
    await manager.closeAll();
    expect(manager.launches[1]?.close).toHaveBeenCalledTimes(1);
  });

  test("relaunches when a cached BrowserContext emits close", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "eca-session-mgr-close-event-"));
    const closeListeners: Array<() => void> = [];
    let launchCount = 0;

    class EventedSessionManager extends LocalBrowserSessionManager {
      protected override async launchPersistentContext(): Promise<BrowserContext> {
        launchCount += 1;
        const id = launchCount;
        const fakePage = {
          isClosed: () => false,
          goto: vi.fn(),
          url: vi.fn(() => "about:blank"),
          title: vi.fn(async () => String(id)),
          screenshot: vi.fn(async () => Buffer.from("")),
        } as unknown as Page;
        return {
          pages: () => [fakePage],
          newPage: vi.fn(async () => fakePage),
          close: vi.fn(async () => undefined),
          on: vi.fn((event: string, listener: () => void) => {
            if (event === "close") closeListeners.push(listener);
          }),
        } as unknown as BrowserContext;
      }
    }

    const manager = new EventedSessionManager({
      baseProfileDir: tempDir,
      defaultHeadless: true,
    });

    const first = await manager.acquireSession({
      profileKey: "collection-1688",
      provider: "cloak",
      headless: true,
    });
    expect(launchCount).toBe(1);

    closeListeners[0]?.();

    const second = await manager.acquireSession({
      profileKey: "collection-1688",
      provider: "cloak",
      headless: true,
    });
    expect(launchCount).toBe(2);
    expect(second.context).not.toBe(first.context);
  });

  test("evicts and relaunches when cached browser is disconnected or newPage throws target closed", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "eca-session-mgr-dead-"));
    let launchCount = 0;
    let firstConnected = true;

    class DeadSessionManager extends LocalBrowserSessionManager {
      protected override async launchPersistentContext(): Promise<BrowserContext> {
        launchCount += 1;
        const isFirst = launchCount === 1;
        const fakePage = {
          isClosed: () => isFirst,
          goto: vi.fn(),
          url: vi.fn(() => "about:blank"),
          title: vi.fn(async () => ""),
          screenshot: vi.fn(async () => Buffer.from("")),
        } as unknown as Page;
        return {
          pages: () => [fakePage],
          newPage: vi.fn(async () => fakePage),
          browser: () => ({ isConnected: () => (isFirst ? firstConnected : true) }),
          close: vi.fn(async () => undefined),
        } as unknown as BrowserContext;
      }
    }

    const manager = new DeadSessionManager({
      baseProfileDir: tempDir,
      defaultHeadless: true,
    });

    const first = await manager.acquireSession({
      profileKey: "collection-1688",
      provider: "cloak",
      headless: true,
    });
    expect(launchCount).toBe(1);

    // Case 1: browser disconnected
    firstConnected = false;
    const second = await manager.acquireSession({
      profileKey: "collection-1688",
      provider: "cloak",
      headless: true,
    });
    expect(launchCount).toBe(2);
    expect(second.context).not.toBe(first.context);

    // Case 2: connected browser whose page is closed and newPage throws target closed
    firstConnected = true;
    let thirdLaunch = 0;
    let firstNewPageCalls = 0;
    class ClosedNewPageManager extends LocalBrowserSessionManager {
      protected override async launchPersistentContext(): Promise<BrowserContext> {
        thirdLaunch += 1;
        const isFirst = thirdLaunch === 1;
        const fakePage = {
          isClosed: () => isFirst,
          goto: vi.fn(),
          url: vi.fn(() => "about:blank"),
          title: vi.fn(async () => ""),
          screenshot: vi.fn(async () => Buffer.from("")),
        } as unknown as Page;
        return {
          pages: () => (isFirst ? [] : [fakePage]),
          newPage: vi.fn(async () => {
            if (isFirst) {
              firstNewPageCalls += 1;
              if (firstNewPageCalls > 1) {
                throw new Error("browserContext.newPage: Target page, context or browser has been closed");
              }
            }
            return fakePage;
          }),
          close: vi.fn(async () => undefined),
        } as unknown as BrowserContext;
      }
    }

    const manager2 = new ClosedNewPageManager({
      baseProfileDir: tempDir,
      defaultHeadless: true,
    });
    const a = await manager2.acquireSession({
      profileKey: "collection-1688",
      provider: "cloak",
      headless: true,
    });
    const b = await manager2.acquireSession({
      profileKey: "collection-1688",
      provider: "cloak",
      headless: true,
    });
    expect(thirdLaunch).toBe(2);
    expect(b.context).not.toBe(a.context);
  });

  test("evictIdleSessions closes sessions unused beyond idleTtlMs", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "eca-session-mgr-ttl-"));
    const manager = new TestableSessionManager({
      baseProfileDir: tempDir,
      defaultHeadless: true,
      idleTtlMs: 1_000,
    });
    try {
      await manager.acquireSession({
        profileKey: "collection-1688",
        provider: "cloak",
        headless: true,
      });
      expect(manager.launches).toHaveLength(1);
      expect(await manager.evictIdleSessions(Date.now() + 500)).toBe(0);
      expect(manager.launches[0]?.close).not.toHaveBeenCalled();

      expect(await manager.evictIdleSessions(Date.now() + 2_000)).toBe(1);
      expect(manager.launches[0]?.close).toHaveBeenCalledTimes(1);
    } finally {
      await manager.dispose();
    }
  });
});
