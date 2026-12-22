import { describe, expect, test, vi } from "vitest";
import type { AsyncDatabaseQueryable, AsyncServiceDatabase } from "@commerce/service-runtime";
import { SourceLoginRequiredError } from "../src/browser-session.js";
import {
  CLOUD_COLLECTION_JOB_KIND,
  processCloudCollectionJobs,
} from "../src/cloud-job-consumer.js";

function createJobDb(initialJob: {
  jobId: string;
  payload: Record<string, unknown>;
  requiredCapabilities: string[];
}) {
  const row: Record<string, unknown> = {
    jobId: initialJob.jobId,
    kind: CLOUD_COLLECTION_JOB_KIND,
    status: "queued",
    payloadJson: JSON.stringify(initialJob.payload),
    requiredCapabilitiesJson: JSON.stringify(initialJob.requiredCapabilities),
    claimedBy: null,
    claimedAt: null,
    checkpointJson: null,
    resultJson: null,
    errorMessage: null,
    createdAt: "2026-12-22T01:00:00.000Z",
    updatedAt: "2026-12-22T01:00:00.000Z",
  };

  const queryable: AsyncDatabaseQueryable = {
    async query<T extends Record<string, unknown>>(sql: string): Promise<T[]> {
      if (sql.includes("FOR UPDATE SKIP LOCKED") && row.status === "queued") {
        return [row as unknown as T];
      }
      return [];
    },
    async queryOne() {
      return undefined;
    },
    async execute(sql: string, values: unknown[] = []) {
      if (sql.includes("SET status = 'running'")) {
        row.status = "running";
        row.claimedBy = values[1];
        return { rowCount: 1 };
      }
      if (sql.includes("SET status = 'completed'")) {
        row.status = "completed";
        row.resultJson = values[1];
        return { rowCount: 1 };
      }
      if (sql.includes("SET status = 'paused_auth'")) {
        row.status = "paused_auth";
        row.checkpointJson = values[1];
        row.errorMessage = values[2];
        return { rowCount: 1 };
      }
      if (sql.includes("SET status = 'failed'")) {
        row.status = "failed";
        row.errorMessage = values[1];
        return { rowCount: 1 };
      }
      return { rowCount: 0 };
    },
    async exec() {},
  };

  const db: AsyncServiceDatabase = {
    dialect: "postgresql",
    ...queryable,
    async transaction<T>(fn: (tx: AsyncDatabaseQueryable) => Promise<T>): Promise<T> {
      return fn(queryable);
    },
    async close() {},
  };

  return { db, row };
}

describe("processCloudCollectionJobs", () => {
  test("claims collection.create_batch job and completes it via createCollectionBatch", async () => {
    const { db, row } = createJobDb({
      jobId: "col-job-1",
      payload: { urls: ["offer-1"], idempotencyKey: "idem-1" },
      requiredCapabilities: ["1688"],
    });
    const createBatch = vi.fn(async () => ({ batchId: "batch-99", idempotent: false }));

    const progressed = await processCloudCollectionJobs(db, {
      now: new Date("2026-12-22T02:00:00.000Z"),
      workerId: "local-mac-collection-01",
      capabilities: ["1688", "shein"],
      createBatch,
    });

    expect(progressed).toBe(true);
    expect(createBatch).toHaveBeenCalledTimes(1);
    expect(row.status).toBe("completed");
    expect(JSON.parse(String(row.resultJson))).toEqual({
      batchId: "batch-99",
      idempotent: false,
    });
  });

  test("pauses job with checkpoint when SourceLoginRequiredError occurs", async () => {
    const { db, row } = createJobDb({
      jobId: "col-job-2",
      payload: { listUrl: "list-1688", idempotencyKey: "idem-2" },
      requiredCapabilities: ["1688"],
    });
    const createBatch = vi.fn(async () => {
      throw new SourceLoginRequiredError("1688");
    });

    const progressed = await processCloudCollectionJobs(db, {
      now: new Date("2026-12-22T02:00:00.000Z"),
      workerId: "local-mac-collection-01",
      capabilities: ["1688"],
      createBatch,
    });

    expect(progressed).toBe(true);
    expect(row.status).toBe("paused_auth");
    expect(JSON.parse(String(row.checkpointJson))).toEqual({
      stage: "create_batch",
      idempotencyKey: "idem-2",
      listUrl: "list-1688",
    });
  });
});
