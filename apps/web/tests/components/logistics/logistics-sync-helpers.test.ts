import { expect, test } from "vitest";
import { mergeInboundExports, pausedRefreshReason } from "../../../src/components/logistics/logistics-sync-helpers";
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
  const jobs = [{ type: "logistics.refresh_run", payload: { refreshId: "old" }, checkpoint: { reason: "请登录" } }];
  expect(pausedRefreshReason(jobs, "old")).toBe("请登录");
  expect(pausedRefreshReason(jobs, "new")).toBeUndefined();
  expect(pausedRefreshReason([{ ...jobs[0]!, type: "logistics.sync_run" }], "old")).toBeUndefined();
});
