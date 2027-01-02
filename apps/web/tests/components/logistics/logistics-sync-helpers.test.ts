import { expect, test } from "vitest";
import { mergeInboundExports, logisticsPause } from "../../../src/components/logistics/logistics-sync-helpers";
import type { LogisticsInboundExport, LogisticsSyncRun } from "../../../src/lib/logistics-service-client";

test("an imported record from polling replaces the initial pending export", () => {
  const record: LogisticsInboundExport = {
    exportId: "export", runId: "run", fileName: "orders.xlsx", rowCount: 7, rows: [],
    importStatus: "generated", importDetail: null, createdAt: "2026-12-31", importedAt: null,
  };
  const imported = { ...record, importStatus: "imported" as const, importedAt: "2026-12-31T03:44:00Z" };
  const run = { inboundExport: imported } as LogisticsSyncRun;
  expect(mergeInboundExports([record], [run])).toEqual([imported]);
  expect(mergeInboundExports([imported], [{ ...run, inboundExport: record }])).toEqual([imported]);
});

test("only the matching suspended refresh explains a login pause", () => {
  const jobs = [{ id: "job", updatedAt: "2027-01-02", type: "logistics.refresh_run", payload: { refreshId: "old" },
    checkpoint: { reason: "请登录", code: "shopmell_login_required" } }];
  const connection = { system: "shopmell", status: "connected", lastVerifiedAt: "2027-01-03" } as const;
  expect(logisticsPause(jobs, "refresh_run", "old", [])?.reason).toBe("请登录");
  expect(logisticsPause(jobs, "refresh_run", "new", [connection])).toBeUndefined();
  expect(logisticsPause(jobs, "sync_run", "old", [connection])).toBeUndefined();
  expect(logisticsPause(jobs, "refresh_run", "old", [connection])?.resumeJobId).toBe("job");
  expect(logisticsPause(jobs, "refresh_run", "old", [{ ...connection, lastVerifiedAt: "2027-01-01" }])?.resumeJobId).toBeUndefined();
  expect(logisticsPause(jobs, "refresh_run", "old", [{ ...connection, system: "miaoshou" }])?.resumeJobId).toBeUndefined();
});
