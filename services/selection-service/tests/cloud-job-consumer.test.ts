import { describe, expect, test, vi } from "vitest";
import type { AsyncDatabaseQueryable, AsyncServiceDatabase } from "@commerce/service-runtime";
import {
  CLOUD_SELECTION_RADAR_JOB_KIND,
  processCloudSelectionJobs,
} from "../src/cloud-job-consumer.js";

function createJobDb(requiredCapabilities: string[]) {
  const row: Record<string, unknown> = {
    jobId: "sel-job-1",
    kind: CLOUD_SELECTION_RADAR_JOB_KIND,
    status: "queued",
    payloadJson: JSON.stringify({
      method: "POST",
      path: "/v2/radar/signals/refresh",
      body: { packId: "pack-1" },
    }),
    requiredCapabilitiesJson: JSON.stringify(requiredCapabilities),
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

describe("processCloudSelectionJobs", () => {
  test("skips ziniao radar jobs on workers without ziniao capability and runs them on ziniao nodes", async () => {
    const { db, row } = createJobDb(["ziniao"]);
    const executeRadarCommand = vi.fn(async () => ({ status: 200, body: { refreshed: 12 } }));

    const skipped = await processCloudSelectionJobs(db, {
      now: new Date("2026-12-22T02:00:00.000Z"),
      workerId: "worker-no-ziniao",
      capabilities: ["1688"],
      executeRadarCommand,
    });
    expect(skipped).toBe(false);
    expect(executeRadarCommand).not.toHaveBeenCalled();

    const ran = await processCloudSelectionJobs(db, {
      now: new Date("2026-12-22T02:00:00.000Z"),
      workerId: "local-mac-selection-01",
      capabilities: ["ziniao", "1688"],
      executeRadarCommand,
    });
    expect(ran).toBe(true);
    expect(row.status).toBe("completed");
    expect(JSON.parse(String(row.resultJson))).toEqual({
      status: 200,
      body: { refreshed: 12 },
    });
  });

  test("pauses radar command with checkpoint on 409 auth/profile conflict", async () => {
    const { db, row } = createJobDb(["ziniao"]);
    const executeRadarCommand = vi.fn(async () => ({
      status: 409,
      body: { code: "ziniao_session_expired", detail: "请重新打开紫鸟客户端" },
    }));

    const ran = await processCloudSelectionJobs(db, {
      now: new Date("2026-12-22T02:00:00.000Z"),
      workerId: "local-mac-selection-01",
      capabilities: ["ziniao"],
      executeRadarCommand,
    });
    expect(ran).toBe(true);
    expect(row.status).toBe("paused_auth");
    expect(row.errorMessage).toBe("请重新打开紫鸟客户端");
  });

  test("executes radar route in-process without needing local HTTP port 4103", async () => {
    const { db, row } = createJobDb(["ziniao"]);
    const ran = await processCloudSelectionJobs(db, {
      now: new Date("2026-12-22T02:00:00.000Z"),
      workerId: "local-mac-selection-01",
      capabilities: ["ziniao"],
      radarDeps: {
        now: () => new Date("2026-12-22T02:00:00.000Z"),
        collectionService: {} as never,
      },
    });

    expect(ran).toBe(true);
    expect(row.status).toBe("failed");
    expect(String(row.errorMessage)).toContain("Unknown strategy pack");
  });
});
