import { describe, expect, it, vi } from "vitest";
import type { AppDatabase } from "../src/db/pool.js";
import type { SchemaDatabase } from "../src/db/schema-db.js";
import type { CollectionServiceConnection } from "../src/modules/publishing/collection-service-import.js";
import type { DraftCopyAiBoundary } from "../src/modules/publishing/draft-copy-ai.js";
import type { DraftCopyVisionBoundary } from "../src/modules/publishing/draft-copy-vision.js";
import type { processScheduledFirstListings } from "../src/modules/publishing/first-listing-workflow.js";
import type { ImageGenAiBoundary } from "../src/modules/publishing/image-gen-ai.js";
import type { PlatformDraftAiBoundary } from "../src/modules/publishing/platform-draft-ai.js";
import type { PublishingAdapters } from "../src/modules/publishing/publishing-browser.js";
import type { StoreServiceClient } from "../src/modules/publishing/store-service-client.js";
import {
  createAdaptiveScheduler,
  drainBounded,
  parseNonNegativeInt,
  schedulerWakeBus,
  tickLogisticsRefreshScheduler,
  tickPublishingCategoryScheduler,
  tickPublishingDraftCopyScheduler,
  tickPublishingImageGenScheduler,
  tickPublishingMediaScheduler,
  tickPublishingScheduler,
  tickSettlementOrderSyncScheduler,
  tickSettlementProductCatalogSyncScheduler,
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

describe("tickPublishingScheduler", () => {
  const now = new Date("2026-12-25T10:00:00.000Z");
  const fakePublishingDb = {} as SchemaDatabase;
  const fakeAdapters = {} as PublishingAdapters;

  it("passes observeFirstListing to sync and scans scheduled first listings when storePort supports it", async () => {
    const observeFirstListing = vi.fn(async () => null);
    const applyFirstListing = vi.fn(async () => "submitted" as const);
    const storePort = {
      observeFirstListing,
      applyFirstListing,
    } as unknown as StoreServiceClient;
    const processFn = vi.fn(async () => true);
    const syncFn = vi.fn(async () => false);
    const scanFn = vi.fn<typeof processScheduledFirstListings>(async () => true);

    const res = await tickPublishingScheduler({
      publishingDb: fakePublishingDb,
      publishingDataDir: "/tmp/pub",
      adapters: fakeAdapters,
      storePort,
      now,
      processPublicationBatchFn: processFn,
      syncDueApiPublicationsFn: syncFn,
      processScheduledFirstListingsFn: scanFn,
    });

    expect(res).toEqual({ processed: true, synced: false, firstListingScanned: true });
    expect(syncFn).toHaveBeenCalledWith(
      fakePublishingDb,
      "/tmp/pub",
      fakeAdapters,
      now,
      observeFirstListing,
    );
    expect(scanFn).toHaveBeenCalledTimes(1);
    const [dbArg, browserArg, nowArg] = scanFn.mock.calls[0]!;
    expect(dbArg).toBe(fakePublishingDb);
    expect(nowArg).toBe(now);
    expect(browserArg.observeFirstListing).toBe(observeFirstListing);
    expect(browserArg.applyFirstListing).toBe(applyFirstListing);
    expect(typeof browserArg.review).toBe("function");
    expect(browserArg.now?.()).toBe(now);
  });

  it("skips scheduled first listings when storePort is missing or lacks first-listing methods", async () => {
    const processFn = vi.fn(async () => false);
    const syncFn = vi.fn(async () => true);
    const scanFn = vi.fn<typeof processScheduledFirstListings>(async () => true);

    const resWithoutPort = await tickPublishingScheduler({
      publishingDb: fakePublishingDb,
      publishingDataDir: "/tmp/pub",
      adapters: fakeAdapters,
      now,
      processPublicationBatchFn: processFn,
      syncDueApiPublicationsFn: syncFn,
      processScheduledFirstListingsFn: scanFn,
    });

    expect(resWithoutPort).toEqual({ processed: false, synced: true, firstListingScanned: false });
    expect(syncFn).toHaveBeenCalledWith(fakePublishingDb, "/tmp/pub", fakeAdapters, now, undefined);
    expect(scanFn).not.toHaveBeenCalled();

    const partialPort = {
      observeFirstListing: vi.fn(async () => null),
    } as unknown as StoreServiceClient;
    const resPartial = await tickPublishingScheduler({
      publishingDb: fakePublishingDb,
      publishingDataDir: "/tmp/pub",
      adapters: fakeAdapters,
      storePort: partialPort,
      now,
      processPublicationBatchFn: processFn,
      syncDueApiPublicationsFn: syncFn,
      processScheduledFirstListingsFn: scanFn,
    });

    expect(resPartial).toEqual({ processed: false, synced: true, firstListingScanned: false });
    expect(scanFn).not.toHaveBeenCalled();
  });
});

describe("drainBounded", () => {
  it("stops immediately when step returns false", async () => {
    const step = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);

    const batches = await drainBounded(step, 10);

    expect(batches).toBe(2);
    expect(step).toHaveBeenCalledTimes(3);
  });

  it("stops at maxBatches when step keeps returning true", async () => {
    const step = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);

    const batches = await drainBounded(step, 3);

    expect(batches).toBe(3);
    expect(step).toHaveBeenCalledTimes(3);
  });
});

describe("publishing draft AI tick schedulers", () => {
  const now = new Date("2026-12-25T10:00:00.000Z");
  const fakePublishingDb = {} as SchemaDatabase;
  const fakeAdapters = {} as PublishingAdapters;
  const fakeCollectionPort = {} as CollectionServiceConnection;

  it("tickPublishingDraftCopyScheduler forwards all dependencies to processDraftCopyJobs", async () => {
    const draftCopyAi = {} as DraftCopyAiBoundary;
    const draftCopyVision = {} as DraftCopyVisionBoundary;
    const processFn = vi.fn(async () => true);

    const result = await tickPublishingDraftCopyScheduler({
      publishingDb: fakePublishingDb,
      draftCopyAi,
      collectionPort: fakeCollectionPort,
      now,
      concurrency: 5,
      maxAttempts: 4,
      draftCopyVision,
      processDraftCopyJobsFn: processFn,
    });

    expect(result).toBe(true);
    expect(processFn).toHaveBeenCalledWith(
      fakePublishingDb,
      draftCopyAi,
      fakeCollectionPort,
      now,
      5,
      4,
      draftCopyVision,
    );
  });

  it("tickPublishingCategoryScheduler forwards all dependencies to processCategoryResolution", async () => {
    const categoryAi = {} as PlatformDraftAiBoundary;
    const processFn = vi.fn(async () => true);

    const result = await tickPublishingCategoryScheduler({
      publishingDb: fakePublishingDb,
      publishingDataDir: "/tmp/pub",
      adapters: fakeAdapters,
      collectionPort: fakeCollectionPort,
      now,
      categoryAi,
      processCategoryResolutionFn: processFn,
    });

    expect(result).toBe(true);
    expect(processFn).toHaveBeenCalledWith(
      fakePublishingDb,
      "/tmp/pub",
      fakeAdapters,
      fakeCollectionPort,
      now,
      categoryAi,
    );
  });

  it("tickPublishingMediaScheduler follows vision -> swatch -> color priority order", async () => {
    const visionFn = vi.fn(async () => true);
    const swatchFn = vi.fn(async () => true);
    const colorFn = vi.fn(async () => true);

    expect(
      await tickPublishingMediaScheduler({
        publishingDb: fakePublishingDb,
        collectionPort: fakeCollectionPort,
        publishingDataDir: "/tmp/pub",
        now,
        processMediaColorVisionBackfillFn: visionFn,
        processGeneratedSwatchRefreshFn: swatchFn,
        processMediaColorBackfillFn: colorFn,
      }),
    ).toBe(true);
    expect(visionFn).toHaveBeenCalledWith(fakePublishingDb, fakeCollectionPort, "/tmp/pub", now);
    expect(swatchFn).not.toHaveBeenCalled();
    expect(colorFn).not.toHaveBeenCalled();

    visionFn.mockResolvedValueOnce(false);
    expect(
      await tickPublishingMediaScheduler({
        publishingDb: fakePublishingDb,
        collectionPort: fakeCollectionPort,
        publishingDataDir: "/tmp/pub",
        now,
        processMediaColorVisionBackfillFn: visionFn,
        processGeneratedSwatchRefreshFn: swatchFn,
        processMediaColorBackfillFn: colorFn,
      }),
    ).toBe(true);
    expect(swatchFn).toHaveBeenCalledWith(fakePublishingDb, fakeCollectionPort, "/tmp/pub", now);
    expect(colorFn).not.toHaveBeenCalled();

    visionFn.mockResolvedValueOnce(false);
    swatchFn.mockResolvedValueOnce(false);
    expect(
      await tickPublishingMediaScheduler({
        publishingDb: fakePublishingDb,
        collectionPort: fakeCollectionPort,
        publishingDataDir: "/tmp/pub",
        now,
        processMediaColorVisionBackfillFn: visionFn,
        processGeneratedSwatchRefreshFn: swatchFn,
        processMediaColorBackfillFn: colorFn,
      }),
    ).toBe(true);
    expect(colorFn).toHaveBeenCalledWith(fakePublishingDb, fakeCollectionPort, "/tmp/pub", now);
  });

  it("tickPublishingImageGenScheduler forwards all dependencies to processImageGenJobs", async () => {
    const imageGenAi = {} as ImageGenAiBoundary;
    const processFn = vi.fn(async () => false);

    const result = await tickPublishingImageGenScheduler({
      publishingDb: fakePublishingDb,
      imageGenAi,
      publishingDataDir: "/tmp/pub",
      now,
      concurrency: 2,
      maxAttempts: 3,
      processImageGenJobsFn: processFn,
    });

    expect(result).toBe(false);
    expect(processFn).toHaveBeenCalledWith(
      fakePublishingDb,
      imageGenAi,
      "/tmp/pub",
      now,
      2,
      3,
    );
  });
});

describe("tickSettlementOrderSyncScheduler", () => {
  it("invokes orderSync.tick and returns its boolean result", async () => {
    const tick = vi.fn(async () => true);

    const result = await tickSettlementOrderSyncScheduler({
      orderSync: { tick },
    });

    expect(result).toBe(true);
    expect(tick).toHaveBeenCalledTimes(1);
  });
});

describe("tickSettlementProductCatalogSyncScheduler", () => {
  it("delegates to productCatalogSync.tick", async () => {
    const tick = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);

    const result = await tickSettlementProductCatalogSyncScheduler({
      productCatalogSync: { tick },
    });

    expect(result).toBe(true);
    expect(tick).toHaveBeenCalledTimes(1);
  });
});

describe("createAdaptiveScheduler", () => {
  it("backs off exponentially when idle and wakes immediately on schedulerWakeBus notify", async () => {
    vi.useFakeTimers();
    try {
      const tick = vi.fn<() => Promise<boolean>>().mockResolvedValue(false);
      const handle = createAdaptiveScheduler({
        label: "test-adaptive",
        baseMs: 100,
        maxIdleMs: 800,
        topics: ["publishing.draft"],
        tick,
      });
      expect(handle).toBeDefined();

      // First tick at 100ms (idle -> next 200ms)
      await vi.advanceTimersByTimeAsync(100);
      expect(tick).toHaveBeenCalledTimes(1);

      // Not fired at +100ms, fired at +200ms (idle -> next 400ms)
      await vi.advanceTimersByTimeAsync(100);
      expect(tick).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(100);
      expect(tick).toHaveBeenCalledTimes(2);

      // Event wakeup fires within 50ms without waiting full 400ms backoff
      schedulerWakeBus.notify("publishing.draft");
      await vi.advanceTimersByTimeAsync(60);
      expect(tick).toHaveBeenCalledTimes(3);

      handle!.stop();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(tick).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
