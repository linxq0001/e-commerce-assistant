import { unlinkSync } from "node:fs";
import { mkdir, open, readFile, stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export interface ClosableBrowserContext {
  close: () => Promise<unknown>;
  once?: (event: "close", listener: () => void) => unknown;
}

export interface CloakSessionLockOptions {
  owner?: string;
  lockDir?: string;
  maxConcurrent?: number;
  waitTimeoutMs?: number;
  pollIntervalMs?: number;
  releaseCooldownMs?: number;
  sessionLimitRetryDelaysMs?: number[];
}

interface SlotLockMetadata {
  pid: number;
  owner: string;
  acquiredAt: string;
}

const DEFAULT_WAIT_TIMEOUT_MS = 180_000;
const DEFAULT_POLL_INTERVAL_MS = 500;
const DEFAULT_RELEASE_COOLDOWN_MS = 3_000;
const DEFAULT_SESSION_LIMIT_RETRY_DELAYS_MS = [3_000, 5_000, 8_000, 10_000, 12_000];
const CORRUPT_LOCK_GRACE_MS = 5_000;

/**
 * Check whether an error (or its cause chain) is a CloakBrowser Pro session-limit denial.
 */
export function isCloakSessionLimitError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== undefined && current !== null; depth += 1) {
    const message = current instanceof Error ? current.message : String(current);
    if (/session limit reached/i.test(message)) {
      return true;
    }
    if (typeof current === "object" && "cause" in current) {
      current = (current as { cause?: unknown }).cause;
    } else {
      break;
    }
  }
  return false;
}

export async function launchManagedCloakBrowserContext<TContext extends ClosableBrowserContext>(
  launch: () => Promise<TContext>,
  options: CloakSessionLockOptions = {},
): Promise<TContext> {
  const isTestEnv = process.env.VITEST === "true" || process.env.NODE_ENV === "test";
  if (!options.lockDir && isTestEnv && process.env.CLOAK_SESSION_LOCK_ENABLED !== "true") {
    return launch();
  }

  const owner = options.owner?.trim() || "unknown";
  const lockDir =
    options.lockDir?.trim()
    || process.env.CLOAK_SESSION_LOCK_DIR?.trim()
    || join(homedir(), ".cloakbrowser", "eca-session-slots");
  const maxConcurrent =
    options.maxConcurrent ?? parsePositiveInt(process.env.CLOAK_MAX_CONCURRENT_SESSIONS, 1);
  const waitTimeoutMs =
    options.waitTimeoutMs ?? parsePositiveInt(process.env.CLOAK_SESSION_WAIT_TIMEOUT_MS, DEFAULT_WAIT_TIMEOUT_MS);
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const releaseCooldownMs =
    options.releaseCooldownMs
    ?? parseNonNegativeInt(process.env.CLOAK_SESSION_RELEASE_COOLDOWN_MS, DEFAULT_RELEASE_COOLDOWN_MS);
  const retryDelaysMs = options.sessionLimitRetryDelaysMs ?? DEFAULT_SESSION_LIMIT_RETRY_DELAYS_MS;

  const slotPath = await acquireSlot({
    owner,
    lockDir,
    maxConcurrent,
    waitTimeoutMs,
    pollIntervalMs,
  });

  let releasePromise: Promise<void> | null = null;
  const releaseSync = () => {
    try {
      unlinkSync(slotPath);
    } catch {
      // Slot may already be removed.
    }
  };
  process.once("exit", releaseSync);

  const release = (withCooldown: boolean): Promise<void> => {
    if (releasePromise) {
      return releasePromise;
    }
    releasePromise = (async () => {
      try {
        if (withCooldown && releaseCooldownMs > 0) {
          await sleep(releaseCooldownMs);
        }
      } finally {
        process.off("exit", releaseSync);
        await unlink(slotPath).catch(() => undefined);
      }
    })();
    return releasePromise;
  };

  let context: TContext;
  try {
    context = await launchWithSessionLimitRetry(launch, owner, retryDelaysMs);
  } catch (error) {
    await release(false);
    throw error;
  }

  context.once?.("close", () => {
    void release(true);
  });

  return wrapClosableContext(context, release);
}

async function launchWithSessionLimitRetry<TContext>(
  launch: () => Promise<TContext>,
  owner: string,
  retryDelaysMs: number[],
): Promise<TContext> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await launch();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const isSessionLimit = isCloakSessionLimitError(error);
      if (!isSessionLimit || attempt >= retryDelaysMs.length) {
        throw error;
      }
      const delayMs = retryDelaysMs[attempt]!;
      console.warn(
        JSON.stringify({
          event: "cloak_browser_session_limit_retry",
          owner,
          attempt: attempt + 1,
          delayMs,
          message,
        }),
      );
      await sleep(delayMs);
    }
  }
}

async function acquireSlot(params: {
  owner: string;
  lockDir: string;
  maxConcurrent: number;
  waitTimeoutMs: number;
  pollIntervalMs: number;
}): Promise<string> {
  await mkdir(params.lockDir, { recursive: true });
  const deadline = Date.now() + params.waitTimeoutMs;
  let loggedWaiting = false;

  while (true) {
    const activeHolders: string[] = [];
    let reclaimedStale = false;

    for (let slotIndex = 0; slotIndex < params.maxConcurrent; slotIndex += 1) {
      const slotPath = join(params.lockDir, `slot-${slotIndex}.lock`);
      try {
        const fh = await open(slotPath, "wx");
        try {
          const metadata: SlotLockMetadata = {
            pid: process.pid,
            owner: params.owner,
            acquiredAt: new Date().toISOString(),
          };
          await fh.writeFile(JSON.stringify(metadata), "utf8");
        } catch (writeErr) {
          await fh.close().catch(() => undefined);
          await unlink(slotPath).catch(() => undefined);
          throw writeErr;
        }
        await fh.close();
        return slotPath;
      } catch (error) {
        if (!isExistError(error)) {
          throw error;
        }
        const inspected = await inspectExistingLock(slotPath);
        if (inspected.stale) {
          await unlink(slotPath).catch(() => undefined);
          reclaimedStale = true;
          break;
        }
        activeHolders.push(inspected.summary);
      }
    }

    if (reclaimedStale) {
      continue;
    }

    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out waiting ${params.waitTimeoutMs}ms for CloakBrowser session slot (${params.owner}). Active holders: ${activeHolders.join("; ") || "unknown"}`,
      );
    }

    if (!loggedWaiting) {
      loggedWaiting = true;
      console.info(
        JSON.stringify({
          event: "cloak_browser_session_waiting",
          owner: params.owner,
          activeHolders,
        }),
      );
    }

    await sleep(params.pollIntervalMs);
  }
}

async function inspectExistingLock(slotPath: string): Promise<{ stale: boolean; summary: string }> {
  try {
    const [raw, info] = await Promise.all([
      readFile(slotPath, "utf8").catch(() => ""),
      stat(slotPath).catch(() => undefined),
    ]);
    if (!info) {
      return { stale: true, summary: "missing" };
    }

    let parsed: Partial<SlotLockMetadata> | undefined;
    try {
      parsed = JSON.parse(raw) as Partial<SlotLockMetadata>;
    } catch {
      parsed = undefined;
    }

    const pid = typeof parsed?.pid === "number" && Number.isInteger(parsed.pid) && parsed.pid > 0
      ? parsed.pid
      : undefined;

    if (!pid) {
      const ageMs = Date.now() - info.mtimeMs;
      return {
        stale: ageMs >= CORRUPT_LOCK_GRACE_MS,
        summary: `unparsed(${slotPath})`,
      };
    }

    if (!isProcessAlive(pid)) {
      return { stale: true, summary: `${parsed?.owner ?? "unknown"}#${pid}` };
    }

    return {
      stale: false,
      summary: `${parsed?.owner ?? "unknown"}#${pid}@${parsed?.acquiredAt ?? "unknown"}`,
    };
  } catch {
    return { stale: true, summary: "unreadable" };
  }
}

function wrapClosableContext<TContext extends ClosableBrowserContext>(
  context: TContext,
  release: (withCooldown: boolean) => Promise<void>,
): TContext {
  return new Proxy(context, {
    get(target, prop, receiver) {
      if (prop === "close") {
        return async () => {
          try {
            return await target.close();
          } finally {
            await release(true);
          }
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

function isExistError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as NodeJS.ErrnoException).code === "EEXIST";
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function parseNonNegativeInt(raw: string | undefined, fallback: number): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
