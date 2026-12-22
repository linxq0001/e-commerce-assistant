import { describe, expect, test, vi } from "vitest";
import type { AsyncDatabaseQueryable, AsyncServiceDatabase } from "@commerce/service-runtime";
import {
  CLOUD_PUBLISHING_BATCH_JOB_KIND,
  processCloudPublishingJobs,
} from "../src/cloud-job-consumer.js";
import { unavailablePublishingAdapters } from "../src/publishing-browser.js";

function createJobDb() {
  const row: Record<string, unknown> = {
    jobId: "pub-job-1",
    kind: CLOUD_PUBLISHING_BATCH_JOB_KIND,
    status: "queued",
    payloadJson: JSON.stringify({
      idempotencyKey: "pub-idem-1",
      body: { draftIds: ["d-1"], storeIds: ["s-1"] },
    }),
    requiredCapabilitiesJson: JSON.stringify(["shein"]),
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

describe("processCloudPublishingJobs", () => {
  test("claims publishing.batch_publish and completes with batch publish response", async () => {
    const { db, row } = createJobDb();
    const batchPublish = vi.fn(async () => ({
      idempotent: false,
      response: { queuedCount: 1, taskIds: ["t-1"] },
    })) as unknown as NonNullable<Parameters<typeof processCloudPublishingJobs>[1]["batchPublish"]>;

    const ran = await processCloudPublishingJobs(db, {
      dataDir: "/tmp/pub",
      adapters: unavailablePublishingAdapters(),
      now: new Date("2026-12-22T02:00:00.000Z"),
      workerId: "local-mac-publishing-01",
      capabilities: ["shein", "ziniao"],
      batchPublish,
    });

    expect(ran).toBe(true);
    expect(row.status).toBe("completed");
    expect(JSON.parse(String(row.resultJson))).toEqual({
      queuedCount: 1,
      taskIds: ["t-1"],
      idempotent: false,
    });
  });

  test("pauses batch publish job when store login is required", async () => {
    const { db, row } = createJobDb();
    const batchPublish = vi.fn(async () => {
      throw new Error("store_connection requires login");
    }) as unknown as NonNullable<Parameters<typeof processCloudPublishingJobs>[1]["batchPublish"]>;

    const ran = await processCloudPublishingJobs(db, {
      dataDir: "/tmp/pub",
      adapters: unavailablePublishingAdapters(),
      now: new Date("2026-12-22T02:00:00.000Z"),
      workerId: "local-mac-publishing-01",
      capabilities: ["shein"],
      batchPublish,
    });

    expect(ran).toBe(true);
    expect(row.status).toBe("paused_auth");
    expect(JSON.parse(String(row.checkpointJson))).toEqual({
      stage: "batch_publish",
      idempotencyKey: "pub-idem-1",
    });
  });
});
