import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { isCloakSessionLimitError, launchManagedCloakBrowserContext, type ClosableBrowserContext } from "../src/index.js";

function createFakeContext(onClose?: () => void): ClosableBrowserContext & { extraMethod: () => string } {
  const emitter = new EventEmitter();
  return {
    once: (event, listener) => emitter.once(event, listener),
    close: async () => {
      onClose?.();
      emitter.emit("close");
    },
    extraMethod() {
      return "ok";
    },
  };
}

describe("launchManagedCloakBrowserContext", () => {
  let lockDir = "";

  beforeEach(() => {
    lockDir = mkdtempSync(join(tmpdir(), "cloak-slot-lock-"));
  });

  afterEach(() => {
    if (lockDir) {
      rmSync(lockDir, { recursive: true, force: true });
    }
  });

  test("serializes concurrent launches when maxConcurrent=1 until close and cooldown finish", async () => {
    let activeCount = 0;
    let peakCount = 0;
    const events: string[] = [];

    const first = await launchManagedCloakBrowserContext(
      async () => {
        activeCount += 1;
        peakCount = Math.max(peakCount, activeCount);
        events.push("launch-1");
        return createFakeContext(() => {
          activeCount -= 1;
          events.push("close-1");
        });
      },
      { owner: "logistics:shopmell", lockDir, maxConcurrent: 1, pollIntervalMs: 20, releaseCooldownMs: 40 },
    );

    expect(first.extraMethod()).toBe("ok");

    const secondPromise = launchManagedCloakBrowserContext(
      async () => {
        activeCount += 1;
        peakCount = Math.max(peakCount, activeCount);
        events.push("launch-2");
        return createFakeContext(() => {
          activeCount -= 1;
          events.push("close-2");
        });
      },
      { owner: "collection:1688", lockDir, maxConcurrent: 1, pollIntervalMs: 20, releaseCooldownMs: 40 },
    );

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(events).toEqual(["launch-1"]);

    await first.close();
    const second = await secondPromise;
    await second.close();

    expect(peakCount).toBe(1);
    expect(events).toEqual(["launch-1", "close-1", "launch-2", "close-2"]);
  });

  test("allows concurrent launches when maxConcurrent=2", async () => {
    let activeCount = 0;
    let peakCount = 0;

    const first = await launchManagedCloakBrowserContext(
      async () => {
        activeCount += 1;
        peakCount = Math.max(peakCount, activeCount);
        return createFakeContext(() => {
          activeCount -= 1;
        });
      },
      { owner: "one", lockDir, maxConcurrent: 2, pollIntervalMs: 10, releaseCooldownMs: 0 },
    );

    const second = await launchManagedCloakBrowserContext(
      async () => {
        activeCount += 1;
        peakCount = Math.max(peakCount, activeCount);
        return createFakeContext(() => {
          activeCount -= 1;
        });
      },
      { owner: "two", lockDir, maxConcurrent: 2, pollIntervalMs: 10, releaseCooldownMs: 0 },
    );

    expect(peakCount).toBe(2);
    await Promise.all([first.close(), second.close()]);
  });

  test("reclaims stale slot lock owned by dead PID", async () => {
    writeFileSync(
      join(lockDir, "slot-0.lock"),
      JSON.stringify({ pid: 999999, owner: "crashed:worker", acquiredAt: "2026-01-01T00:00:00.000Z" }),
      "utf8",
    );

    const ctx = await launchManagedCloakBrowserContext(
      async () => createFakeContext(),
      { owner: "collection:1688", lockDir, maxConcurrent: 1, pollIntervalMs: 10, releaseCooldownMs: 0 },
    );
    await ctx.close();
  });

  test("retries transient session limit reached error and releases lock on failure", async () => {
    let attempts = 0;
    const ctx = await launchManagedCloakBrowserContext(
      async () => {
        attempts += 1;
        if (attempts < 3) {
          throw new Error("CloakBrowser Pro: session limit reached for your plan. Close another running session or upgrade your plan.");
        }
        return createFakeContext();
      },
      {
        owner: "collection:1688",
        lockDir,
        maxConcurrent: 1,
        releaseCooldownMs: 0,
        sessionLimitRetryDelaysMs: [10, 10, 10],
      },
    );
    expect(attempts).toBe(3);
    await ctx.close();

    await expect(
      launchManagedCloakBrowserContext(
        async () => {
          throw new Error("launch crash");
        },
        { owner: "broken", lockDir, maxConcurrent: 1, releaseCooldownMs: 0 },
      ),
    ).rejects.toThrow("launch crash");

    const next = await launchManagedCloakBrowserContext(
      async () => createFakeContext(),
      { owner: "after-failure", lockDir, maxConcurrent: 1, releaseCooldownMs: 0 },
    );
    await next.close();
  });

  test("detects CloakBrowser session limit errors directly and through cause chains", () => {
    expect(
      isCloakSessionLimitError(
        new Error("CloakBrowser Pro: session limit reached for your plan. Close another running session or upgrade your plan."),
      ),
    ).toBe(true);
    expect(
      isCloakSessionLimitError(
        new Error("Wrapped discovery failure", {
          cause: new Error("CloakBrowser Pro: session limit reached for your plan."),
        }),
      ),
    ).toBe(true);
    expect(isCloakSessionLimitError(new Error("Target page, context or browser has been closed"))).toBe(false);
    expect(isCloakSessionLimitError(null)).toBe(false);
  });
});
