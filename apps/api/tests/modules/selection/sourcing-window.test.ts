import { afterEach, expect, test, vi } from "vitest";
import { createSchemaDatabase } from "../../../src/db/schema-db.js";
import { processAutoSelectionRuns } from "../../../src/modules/selection/auto-selection-runner.js";
import { createSeededAutoSelectionRun, getAutoSelectionRun } from "../../../src/modules/selection/auto-selection-store.js";
import { createIsolatedTestDatabase } from "../../helpers/test-db.js";
import { runSourcingWindow } from "../../../src/modules/selection/sourcing-window.js";
import * as queue from "../../../src/jobs/queue.js";
import { CollectionDiscoveryAuthError, createInProcessSelectionCollectionPort, type AlibabaSupplierMatch, type SelectionCollectionPort } from "../../../src/modules/selection/ports.js";

function offer(productId: string): AlibabaSupplierMatch {
  return {
    productId, canonicalUrl: productId, title: productId, mainImageUrl: "",
    supplierPriceCny: 10, shippingCostCny: null, weightKg: null, moq: 1, salesHint: null,
    availableSizes: [], coreSizeCoverage: { covered: 0, total: 0, missingSizes: [] },
  };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("serializes searches, overlaps at most three reviews and routes a combined batch in candidate order", async () => {
  vi.useFakeTimers();
  let searching = 0;
  let reviewing = 0;
  let peakReviews = 0;
  const commits: string[] = [];
  const batches: string[][] = [];
  const port: SelectionCollectionPort = {
    createBatch: vi.fn(), getBatch: vi.fn(),
    async search1688ByImage({ imageUrl }) {
      expect(++searching).toBe(1);
      await sleep(5);
      searching--;
      return [offer(imageUrl)];
    },
    async enrich1688Suppliers({ candidates }) {
      batches.push(candidates.map((item) => item.productId));
      return { items: candidates, warnings: [] };
    },
  };
  const work = runSourcingWindow({
    candidates: ["a", "b", "c", "d"], port, throttleMs: 0,
    isActive: async () => true,
    reviewer: {
      model: "test",
      async compare(input) {
        peakReviews = Math.max(peakReviews, ++reviewing);
        await sleep(input.competitorTitle === "a" ? 100 : 30);
        reviewing--;
        return { status: "skipped_disabled" };
      },
    },
    async process(id, service, reviewer, beforeCommit) {
      const matches = await service.search1688ByImage!({ imageUrl: id });
      await reviewer!.compare({
        competitorTitle: id, competitorPriceUsd: 12, competitorImageUrl: id,
        supplierTitle: id, supplierImageUrl: id,
      });
      const result = await service.enrich1688Suppliers!({ candidates: matches });
      if (await beforeCommit()) commits.push(result.items[0]!.productId);
    },
  });
  await vi.advanceTimersByTimeAsync(200);
  await work;
  expect(peakReviews).toBe(3);
  expect(batches).toHaveLength(1);
  expect(batches[0]?.sort()).toEqual(["a", "b", "c", "d"]);
  expect(commits).toEqual(["a", "b", "c", "d"]);
});

test("flushes after 30 seconds and drops queued work after cancellation", async () => {
  vi.useFakeTimers();
  let active = true;
  const enrich = vi.fn(async ({ candidates }: { candidates: AlibabaSupplierMatch[] }) => ({
    items: candidates, warnings: [],
  }));
  const commits: string[] = [];
  const work = runSourcingWindow({
    candidates: ["a", "b"], throttleMs: 0, reviewer: null, isActive: async () => active,
    port: { createBatch: vi.fn(), getBatch: vi.fn(), enrich1688Suppliers: enrich },
    async process(id, service, _, beforeCommit) {
      if (id === "b") await sleep(40_000);
      await service.enrich1688Suppliers!({ candidates: [offer(id)] });
      if (await beforeCommit()) commits.push(id);
    },
  });
  await vi.advanceTimersByTimeAsync(29_999);
  expect(enrich).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(commits).toEqual(["a"]);
  active = false;
  await vi.advanceTimersByTimeAsync(10_000);
  await work;
  expect(enrich).toHaveBeenCalledTimes(1);
  expect(commits).toEqual(["a"]);
});

test("scheduled runner batches two competitors and persists the right supplier and progress", async () => {
  const handle = await createIsolatedTestDatabase("eca_sourcing_test");
  try {
    const db = createSchemaDatabase(handle.ctx.pool, "selection");
    const now = new Date();
    const run = await createSeededAutoSelectionRun(db, {
      sourceKeywordDefault: "handbags", rankingTypeDefault: "manual",
      configBody: { category: "women_bags", enableVlmReview: false },
      seeds: ["12345678", "87654321"].map((id) => ({
        productId: id, canonicalUrl: `https://us.shein.com/Women-Handbag-p-${id}.html`,
        mainImageUrl: `https://img.shein.com/${id}.jpg`, title: "Women Tote Handbag " + id,
        priceUsd: 45, reviewCount: 20, salesCount: 100,
      })),
    }, now);
    expect(run.progress.passedCompetitors).toBe(2);
    const batches: string[][] = [];
    const port: SelectionCollectionPort = {
      createBatch: vi.fn(), getBatch: vi.fn(), searchSheinCompetitors: vi.fn(),
      async search1688ByImage({ imageUrl }) {
        const id = imageUrl.split("/").at(-1)!.split(".")[0]!;
        return [{ ...offer(id), title: "Women Tote Handbag", mainImageUrl: imageUrl,
          canonicalUrl: `https://detail.1688.com/offer/${id}.html` }];
      },
      async enrich1688Suppliers({ candidates }) {
        batches.push(candidates.map((item) => item.productId));
        return { items: candidates.map((item) => ({ ...item, weightKg: 0.3 })), warnings: [] };
      },
    };
    await processAutoSelectionRuns(db, now, port, { throttleMs: 0, vlmReviewer: null });
    expect(batches).toHaveLength(1);
    expect(batches[0]?.sort()).toEqual(["12345678", "87654321"]);
    expect((await getAutoSelectionRun(db, run.runId))?.progress.matchedCandidates).toBe(2);
    const rows = await db.query("SELECT competitor_product_id, supplier_product_id FROM auto_selection_candidates WHERE run_id = $1", [run.runId]);
    for (const row of rows) expect(row.supplier_product_id).toBe(row.competitor_product_id);
    await processAutoSelectionRuns(db, now, port, { throttleMs: 0 });
    expect((await getAutoSelectionRun(db, run.runId))?.status).toBe("completed");
    expect(batches).toHaveLength(1);
  } finally {
    await handle.cleanup();
  }
});

test("stops queued image searches on authentication failure", async () => {
  const search = vi.fn(async () => {
    throw new CollectionDiscoveryAuthError("1688", null, "login required");
  });
  await expect(runSourcingWindow({
    candidates: ["a", "b", "c"], throttleMs: 0, reviewer: null, isActive: async () => true,
    port: { createBatch: vi.fn(), getBatch: vi.fn(), search1688ByImage: search },
    async process(imageUrl, service) {
      await service.search1688ByImage!({ imageUrl });
    },
  })).rejects.toThrow("login required");
  expect(search).toHaveBeenCalledTimes(1);
});

test("browser fallback splits requests into five and restores offer order", async () => {
  const handle = await createIsolatedTestDatabase("eca_sourcing_fallback");
  try {
    const port = createInProcessSelectionCollectionPort({
      appDb: handle.ctx.db,
      collectionDb: createSchemaDatabase(handle.ctx.pool, "collection"),
      now: () => new Date(),
      miaoshou1688: { miaoshou1688SourceMode: "browser" },
    });
    const sizes: number[] = [];
    const getJob = queue.getJob;
    vi.spyOn(queue, "getJob").mockImplementation(async (db, id) => {
      const job = await getJob(db, id);
      if (!job) return null;
      const candidates = job.payload.candidates as AlibabaSupplierMatch[];
      sizes.push(candidates.length);
      return { ...job, status: "succeeded", result: { items: candidates.toReversed() } };
    });
    const candidates = Array.from({ length: 12 }, (_, index) => offer(String(index)));
    const result = await port.enrich1688Suppliers!({ candidates });
    expect(sizes).toEqual([5, 5, 2]);
    expect(result.items).toEqual(candidates);
  } finally {
    await handle.cleanup();
  }
});

test("submits 20 offers immediately and releases every caller when the batch fails", async () => {
  vi.useFakeTimers();
  const failure = new Error("batch unavailable");
  const enrich = vi.fn(async () => { throw failure; });
  const settled: number[] = [];
  const work = runSourcingWindow({
    candidates: Array.from({ length: 10 }, (_, index) => index),
    reviewer: null, throttleMs: 0, isActive: async () => true,
    port: { createBatch: vi.fn(), getBatch: vi.fn(), enrich1688Suppliers: enrich },
    async process(index, service, _, beforeCommit) {
      const candidates = [offer(index + "-1"), offer(index + "-2")];
      await expect(service.enrich1688Suppliers!({ candidates })).rejects.toBe(failure);
      if (await beforeCommit()) settled.push(index);
    },
  });
  await work;
  expect(enrich).toHaveBeenCalledTimes(1);
  expect(settled).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  expect(vi.getTimerCount()).toBe(0);
});
