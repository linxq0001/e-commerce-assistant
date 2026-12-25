import { describe, expect, it, vi } from "vitest";
import type { AppDatabase } from "../src/db/pool.js";
import type { SchemaDatabase } from "../src/db/schema-db.js";
import {
  parseNonNegativeInt,
  tickLogisticsRefreshScheduler,
} from "../src/schedulers.js";

const fakeLogisticsDb = {} as SchemaDatabase;
const fakeAppDb = {} as AppDatabase;

describe("parseNonNegativeInt", () => {
  it("returns fallback when undefined, empty, negative, or non-integer", () => {
    expect(parseNonNegativeInt(undefined, 5_000)).toBe(5_000);
    expect(parseNonNegativeInt("", 5_000)).toBe(5_000);
    expect(parseNonNegativeInt("   ", 5_000)).toBe(5_000);
    expect(parseNonNegativeInt("-1", 5_000)).toBe(5_000);
    expect(parseNonNegativeInt("abc", 5_000)).toBe(5_000);
    expect(parseNonNegativeInt("12.5", 5_000)).toBe(5_000);
  });

  it("parses zero and positive integers", () => {
    expect(parseNonNegativeInt("0", 5_000)).toBe(0);
    expect(parseNonNegativeInt("30000", 5_000)).toBe(30_000);
  });
});

describe("tickLogisticsRefreshScheduler", () => {
  const now = new Date("2026-12-25T10:00:00.000Z");

  it("skips when refreshIntervalMs <= 0", async () => {
    const getLatest = vi.fn();
    const createRun = vi.fn();
    const enqueue = vi.fn();

    const res = await tickLogisticsRefreshScheduler({
      logisticsDb: fakeLogisticsDb,
      appDb: fakeAppDb,
      refreshIntervalMs: 0,
      now,
      getLatestRefreshActivityTimeFn: getLatest,
      createRefreshRunFn: createRun,
      enqueueJobFn: enqueue,
    });

    expect(res).toEqual({ enqueued: false });
    expect(getLatest).not.toHaveBeenCalled();
    expect(createRun).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("skips when latest refresh activity is within interval", async () => {
    const getLatest = vi.fn().mockResolvedValue("2026-12-25T09:30:00.000Z");
    const createRun = vi.fn();
    const enqueue = vi.fn();

    const res = await tickLogisticsRefreshScheduler({
      logisticsDb: fakeLogisticsDb,
      appDb: fakeAppDb,
      refreshIntervalMs: 60 * 60_000,
      now,
      getLatestRefreshActivityTimeFn: getLatest,
      createRefreshRunFn: createRun,
      enqueueJobFn: enqueue,
    });

    expect(res).toEqual({ enqueued: false });
    expect(createRun).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("creates a scheduled run and enqueues shopmell job when overdue", async () => {
    const getLatest = vi.fn().mockResolvedValue("2026-12-25T08:00:00.000Z");
    const createRun = vi.fn().mockResolvedValue({ refreshId: "ref-123", reused: false });
    const enqueue = vi.fn().mockResolvedValue({});

    const res = await tickLogisticsRefreshScheduler({
      logisticsDb: fakeLogisticsDb,
      appDb: fakeAppDb,
      refreshIntervalMs: 60 * 60_000,
      now,
      getLatestRefreshActivityTimeFn: getLatest,
      createRefreshRunFn: createRun,
      enqueueJobFn: enqueue,
    });

    expect(res).toEqual({ enqueued: true, refreshId: "ref-123" });
    expect(createRun).toHaveBeenCalledWith(fakeLogisticsDb, "scheduled", now);
    expect(enqueue).toHaveBeenCalledWith(fakeAppDb, {
      type: "logistics.refresh_run",
      capability: "shopmell",
      payload: { refreshId: "ref-123" },
    });
  });

  it("does not enqueue duplicate job when an active run is reused", async () => {
    const getLatest = vi.fn().mockResolvedValue(undefined);
    const createRun = vi.fn().mockResolvedValue({ refreshId: "ref-existing", reused: true });
    const enqueue = vi.fn();

    const res = await tickLogisticsRefreshScheduler({
      logisticsDb: fakeLogisticsDb,
      appDb: fakeAppDb,
      refreshIntervalMs: 60 * 60_000,
      now,
      getLatestRefreshActivityTimeFn: getLatest,
      createRefreshRunFn: createRun,
      enqueueJobFn: enqueue,
    });

    expect(res).toEqual({ enqueued: false, refreshId: "ref-existing" });
    expect(enqueue).not.toHaveBeenCalled();
  });
});
