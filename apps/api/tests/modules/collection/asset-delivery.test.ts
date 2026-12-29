import { afterEach, describe, expect, test, vi } from "vitest";
import {
  AsyncSemaphore,
  clearAssetDeliveryCachesForTests,
  getCachedAssetMeta,
  invalidateAssetMetaForProduct,
} from "../../../src/modules/collection/asset-delivery.js";

describe("asset delivery concurrency and caching", () => {
  afterEach(() => {
    clearAssetDeliveryCachesForTests();
  });

  test("AsyncSemaphore bounds concurrency and cancels queued waiters on abort", async () => {
    const semaphore = new AsyncSemaphore(1);
    let releaseFirst!: () => void;
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const first = semaphore.run(async () => {
      await firstBlocked;
      return "first";
    });

    const controller = new AbortController();
    const secondFn = vi.fn(async () => "second");
    const second = semaphore.run(secondFn, controller.signal);

    controller.abort();
    await expect(second).rejects.toThrow();
    expect(secondFn).not.toHaveBeenCalled();

    const third = semaphore.run(async () => "third");
    releaseFirst();

    await expect(first).resolves.toBe("first");
    await expect(third).resolves.toBe("third");
  });

  test("getCachedAssetMeta caches loaded metadata and supports product invalidation", async () => {
    const loader = vi.fn(async () => ({
      storagePath: "resources/p1/main.jpg",
      mimeType: "image/jpeg",
      kind: "image" as const,
      sourceUrl: "https://example.com/main.jpg",
    }));

    const first = await getCachedAssetMeta("p1\0main.jpg", loader);
    const second = await getCachedAssetMeta("p1\0main.jpg", loader);

    expect(first).toEqual(second);
    expect(loader).toHaveBeenCalledTimes(1);

    invalidateAssetMetaForProduct("p1");
    await getCachedAssetMeta("p1\0main.jpg", loader);
    expect(loader).toHaveBeenCalledTimes(2);
  });
});
