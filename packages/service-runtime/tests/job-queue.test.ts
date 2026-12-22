import { describe, expect, test } from "vitest";
import type { AsyncDatabaseQueryable, AsyncServiceDatabase } from "../src/async-database.js";
import {
  claimNextPersistedJob,
  completePersistedJob,
  enqueuePersistedJob,
  normalizeCapabilities,
  parseCapabilitiesCsv,
  pausePersistedJobForAuth,
  resumePersistedJob,
  workerSatisfiesCapabilities,
} from "../src/job-queue.js";
import { resolveWorkerIdentity } from "../src/worker-runtime.js";

interface StoredRow {
  jobId: string;
  kind: string;
  status: string;
  payloadJson: string;
  requiredCapabilitiesJson: string;
  claimedBy: string | null;
  claimedAt: string | null;
  checkpointJson: string | null;
  resultJson: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

function createInMemoryJobDatabase(): {
  db: AsyncServiceDatabase;
  rows: Map<string, StoredRow>;
  capturedSql: string[];
} {
  const rows = new Map<string, StoredRow>();
  const capturedSql: string[] = [];

  const queryable: AsyncDatabaseQueryable = {
    async query<T extends Record<string, unknown>>(sql: string, values: unknown[] = []): Promise<T[]> {
      capturedSql.push(sql);
      if (sql.includes("FROM persisted_jobs") && sql.includes("FOR UPDATE SKIP LOCKED")) {
        const kinds = Array.isArray(values[0]) ? (values[0] as string[]) : null;
        const matching = [...rows.values()]
          .filter((row) => row.status === "queued" && (!kinds || kinds.includes(row.kind)))
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        return matching as unknown as T[];
      }
      return [];
    },
    async queryOne<T extends Record<string, unknown>>(): Promise<T | undefined> {
      return undefined;
    },
    async execute(sql: string, values: unknown[] = []): Promise<{ rowCount: number }> {
      capturedSql.push(sql);
      if (sql.includes("INSERT INTO persisted_jobs")) {
        const [jobId, kind, payloadJson, requiredCapabilitiesJson, timestamp] = values as string[];
        rows.set(jobId!, {
          jobId: jobId!,
          kind: kind!,
          status: "queued",
          payloadJson: payloadJson!,
          requiredCapabilitiesJson: requiredCapabilitiesJson!,
          claimedBy: null,
          claimedAt: null,
          checkpointJson: null,
          resultJson: null,
          errorMessage: null,
          createdAt: timestamp!,
          updatedAt: timestamp!,
        });
        return { rowCount: 1 };
      }
      if (sql.includes("SET status = 'running'")) {
        const [jobId, workerId, timestamp] = values as string[];
        const row = rows.get(jobId!);
        if (!row) return { rowCount: 0 };
        row.status = "running";
        row.claimedBy = workerId!;
        row.claimedAt = timestamp!;
        row.updatedAt = timestamp!;
        return { rowCount: 1 };
      }
      if (sql.includes("SET status = 'paused_auth'")) {
        const [jobId, checkpointJson, reason, timestamp] = values as [string, string, string | null, string];
        const row = rows.get(jobId);
        if (!row) return { rowCount: 0 };
        row.status = "paused_auth";
        row.checkpointJson = checkpointJson;
        row.errorMessage = reason;
        row.claimedBy = null;
        row.updatedAt = timestamp;
        return { rowCount: 1 };
      }
      if (sql.includes("SET status = 'queued'") && sql.includes("status = 'paused_auth'")) {
        const [jobId, timestamp] = values as [string, string];
        const row = rows.get(jobId);
        if (!row || row.status !== "paused_auth") return { rowCount: 0 };
        row.status = "queued";
        row.claimedBy = null;
        row.claimedAt = null;
        row.errorMessage = null;
        row.updatedAt = timestamp;
        return { rowCount: 1 };
      }
      if (sql.includes("SET status = 'completed'")) {
        const [jobId, resultJson, timestamp] = values as [string, string | null, string];
        const row = rows.get(jobId);
        if (!row) return { rowCount: 0 };
        row.status = "completed";
        row.resultJson = resultJson;
        row.errorMessage = null;
        row.updatedAt = timestamp;
        return { rowCount: 1 };
      }
      return { rowCount: 0 };
    },
    async exec(): Promise<void> {},
  };

  const db: AsyncServiceDatabase = {
    dialect: "postgresql",
    ...queryable,
    async transaction<T>(fn: (tx: AsyncDatabaseQueryable) => Promise<T>): Promise<T> {
      return fn(queryable);
    },
    async close(): Promise<void> {},
  };

  return { db, rows, capturedSql };
}

describe("persisted job queue and worker capability isolation", () => {
  test("parses and matches worker capability tags", () => {
    expect(parseCapabilitiesCsv(" Ziniao, 1688 , shein, 1688 ")).toEqual([
      "ziniao",
      "1688",
      "shein",
    ]);
    expect(normalizeCapabilities(["ZINIAO", "  "])).toEqual(["ziniao"]);
    expect(workerSatisfiesCapabilities(["1688", "shein"], ["ziniao"])).toBe(false);
    expect(workerSatisfiesCapabilities(["ziniao", "1688"], ["ziniao"])).toBe(true);
    expect(workerSatisfiesCapabilities([], [])).toBe(true);
  });

  test("resolves worker identity from environment with safe defaults", () => {
    const defaultId = resolveWorkerIdentity({});
    expect(defaultId.workerId).toBe("primary");
    expect(defaultId.capabilities).toEqual([]);

    const customId = resolveWorkerIdentity({
      WORKER_ID: "local-mac-store-01",
      WORKER_CAPABILITIES: "ziniao, shein",
    });
    expect(customId.workerId).toBe("local-mac-store-01");
    expect(customId.capabilities).toEqual(["ziniao", "shein"]);
  });

  test("enforces capability isolation with FOR UPDATE SKIP LOCKED and supports paused_auth checkpoint resume", async () => {
    const { db, capturedSql } = createInMemoryJobDatabase();

    await enqueuePersistedJob(db, {
      jobId: "job-ziniao-1",
      kind: "shein.market_analysis",
      payload: { storeId: "store-1" },
      requiredCapabilities: ["ziniao"],
      now: new Date("2026-12-22T01:00:00.000Z"),
    });
    await enqueuePersistedJob(db, {
      jobId: "job-1688-1",
      kind: "collection.capture",
      payload: { sourceUrl: "offer-123" },
      requiredCapabilities: ["1688"],
      now: new Date("2026-12-22T01:01:00.000Z"),
    });

    // Worker without `ziniao` capability must skip `job-ziniao-1` and claim `job-1688-1`.
    const claimedBy1688 = await claimNextPersistedJob(db, {
      workerId: "local-mac-collection-01",
      capabilities: ["1688", "shein"],
    });
    expect(claimedBy1688?.jobId).toBe("job-1688-1");
    expect(claimedBy1688?.status).toBe("running");
    expect(capturedSql.some((sql) => sql.includes("FOR UPDATE SKIP LOCKED"))).toBe(true);

    // Pause for 1688 CAPTCHA with checkpoint, then resume and complete.
    await expect(
      pausePersistedJobForAuth(db, "job-1688-1", {
        checkpoint: { cursor: "page-2", reason: "captcha_required" },
        reason: "1688 CAPTCHA required",
      }),
    ).resolves.toBe(true);

    // Paused job must not be claimed until resumed.
    const claimedWhilePaused = await claimNextPersistedJob(db, {
      workerId: "local-mac-collection-01",
      capabilities: ["1688"],
    });
    expect(claimedWhilePaused).toBeUndefined();

    await expect(resumePersistedJob(db, "job-1688-1")).resolves.toBe(true);

    const reclaimed = await claimNextPersistedJob(db, {
      workerId: "local-mac-collection-01",
      capabilities: ["1688"],
    });
    expect(reclaimed?.jobId).toBe("job-1688-1");
    expect(reclaimed?.checkpoint).toEqual({ cursor: "page-2", reason: "captcha_required" });

    await expect(completePersistedJob(db, "job-1688-1", { capturedCount: 1 })).resolves.toBe(true);

    // Worker WITH `ziniao` capability claims `job-ziniao-1`.
    const claimedByZiniao = await claimNextPersistedJob(db, {
      workerId: "local-mac-store-01",
      capabilities: ["ziniao"],
    });
    expect(claimedByZiniao?.jobId).toBe("job-ziniao-1");
  });
});
