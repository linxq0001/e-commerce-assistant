import { describe, expect, test } from "vitest";
import { publicationSteps, type JobRecord } from "@commerce/contracts";
import { KeyedMutex } from "../src/locks.js";
import { ALL_SUPPORTED_JOB_TYPES, createDefaultJobRegistry } from "../src/registry.js";
import { FatalJobError, PausedAuthError } from "../src/errors.js";
import type {
  BrowserSessionProvider,
  JobExecutionContext,
  WorkerApiPort,
  ZiniaoBridge,
} from "../src/types.js";

function createFakeContext(
  job: JobRecord,
  overrides: Partial<JobExecutionContext> = {},
): JobExecutionContext {
  const noopBrowser: BrowserSessionProvider = {
    async acquireSession(options) {
      return {
        profileKey: options.profileKey,
        profileDir: `/tmp/${options.profileKey}`,
        provider: options.provider,
        openUrl: async (url) => ({ finalUrl: url, title: "OK" }),
        screenshot: async () => new Uint8Array([1, 2, 3]),
        close: async () => undefined,
      };
    },
    closeAll: async () => undefined,
  };
  const noopZiniao: ZiniaoBridge = {
    openStore: async ({ externalStoreId }) => ({ externalStoreId, connected: true }),
    verifyStoreConnection: async ({ externalStoreId }) => ({ externalStoreId, connected: true }),
    openPublishingPage: async () => ({ opened: true }),
    confirmAuthorization: async () => ({ confirmed: true }),
    runMarketAnalysis: async ({ mode }) => ({ mode, items: [] }),
  };

  return {
    job,
    config: {
      apiBaseUrl: "https://api.example.test",
      internalApiToken: "token",
      workerId: "test-worker",
      capabilities: ["1688", "aliexpress", "shein", "ziniao", "cloak", "shopmell"],
      profileDir: "/tmp/profiles",
      ziniaoBin: "ziniao",
      pollIntervalMs: 500,
      heartbeatIntervalMs: 5000,
      leaseSeconds: 60,
      leaseRenewIntervalMs: 20000,
      maxConcurrency: 2,
      headless: true,
    },
    workerApi: {} as WorkerApiPort,
    locks: new KeyedMutex(),
    browsers: noopBrowser,
    ziniao: noopZiniao,
    signal: new AbortController().signal,
    reportProgress: async () => undefined,
    ...overrides,
  };
}

function makeJob(overrides: Partial<JobRecord>): JobRecord {
  const now = new Date().toISOString();
  return {
    id: "00000000-0000-4000-8000-000000000001",
    type: "store.connect",
    capability: "ziniao",
    status: "running",
    payload: {},
    result: null,
    checkpoint: null,
    workerId: "test-worker",
    leaseExpiresAt: now,
    attempts: 1,
    maxAttempts: 3,
    errorCode: null,
    errorDetail: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("JobHandlerRegistry & capabilities", () => {
  test("registers all 17 cloud-enqueued job types", () => {
    const registry = createDefaultJobRegistry();
    const registered = registry.listTypes().sort();
    const expected = [...ALL_SUPPORTED_JOB_TYPES].sort();
    expect(registered).toEqual(expected);
    expect(registered).toHaveLength(17);
  });

  test("publishing.batch.publish resumes from checkpoint completedSteps and captures paused step", async () => {
    const executedSteps: string[] = [];
    const registry = createDefaultJobRegistry({
      publishingExecutor: {
        async runStep({ step }) {
          executedSteps.push(step);
          if (step === "media_upload") {
            throw new PausedAuthError({
              reason: "Captcha during media upload",
              code: "shein_upload_captcha",
            });
          }
          return { ok: true };
        },
      },
    });

    const handler = registry.get("publishing.batch.publish")!;
    const initialJob = makeJob({
      type: "publishing.batch.publish",
      capability: "ziniao",
      payload: {
        idempotencyKey: "pub-key-1",
        body: { storeId: "store-us-1" },
      },
    });

    let caughtError: unknown;
    try {
      await handler.execute(createFakeContext(initialJob));
    } catch (error) {
      caughtError = error;
    }

    expect(caughtError).toBeInstanceOf(PausedAuthError);
    const paused = caughtError as PausedAuthError;
    const checkpoint = paused.toCheckpoint();
    expect(checkpoint.metadata?.pausedStep).toBe("media_upload");
    expect(checkpoint.metadata?.completedSteps).toEqual(publicationSteps.slice(0, 5));

    // Resume from checkpoint: should skip the first 5 completed steps
    executedSteps.length = 0;
    const resumedRegistry = createDefaultJobRegistry({
      publishingExecutor: {
        async runStep({ step }) {
          executedSteps.push(step);
          return { resumed: true };
        },
      },
    });
    const resumedJob = makeJob({
      ...initialJob,
      checkpoint,
    });
    const result = await resumedRegistry
      .get("publishing.batch.publish")!
      .execute(createFakeContext(resumedJob));

    expect(executedSteps).toEqual(publicationSteps.slice(5));
    expect(result.status).toBe("succeeded");
    expect(result.completedSteps).toEqual([...publicationSteps]);
  });

  test("selection.radar.command rejects unsupported paths", async () => {
    const registry = createDefaultJobRegistry();
    const handler = registry.get("selection.radar.command")!;
    const job = makeJob({
      type: "selection.radar.command",
      capability: "ziniao",
      payload: {
        method: "POST",
        path: "/v2/radar/unknown/action",
        body: {},
      },
    });

    await expect(handler.execute(createFakeContext(job))).rejects.toBeInstanceOf(FatalJobError);
  });
});
