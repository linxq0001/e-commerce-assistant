import { afterEach, describe, expect, test } from "vitest";
import {
  addPlatformStore,
  closePublicationFixtures,
  publishPlatformDraft,
  publishPlatformDraftTo,
  recordingAdapter,
  readyPlatformDraft,
  request,
  startHarness,
} from "./support/publication-fixture.js";

afterEach(closePublicationFixtures);

describe("publication task backup and restore", () => {
  test("keeps control state, history removals and publish eligibility across a restore", async () => {
    const source = await startHarness(publishingAdapter());
    const published = await readyPlatformDraft(source.baseUrl, "backup-a");
    const removedStore = await addPlatformStore(source.baseUrl, "backup-b");
    const items = await publishPlatformDraftTo(
      source.baseUrl,
      { platformProductId: published.platformProductId, revisionId: published.revisionId },
      [published.storeId, removedStore],
      "backup-1",
    );
    await source.worker.runUntilIdle();
    await completePublication(source.baseUrl, items[0]!.attemptId);
    await completePublication(source.baseUrl, items[1]!.attemptId);
    await request(source.baseUrl, `/v1/publication-history/${items[1]!.attemptId}`, { method: "DELETE" });

    const pausedDraft = await readyPlatformDraft(source.baseUrl, "backup-c");
    const pausedAttempt = await publishPlatformDraft(source.baseUrl, pausedDraft, "backup-2");
    await request(source.baseUrl, `/v1/publication-tasks/${pausedAttempt}/pause`, { method: "POST" });

    const archive = await request(source.baseUrl, "/v1/backups", { method: "POST" })
      .then(async (response) => new Uint8Array(await response.arrayBuffer()));

    const target = await startHarness(publishingAdapter());
    const restored = await request(target.baseUrl, "/v1/restores", {
      method: "POST",
      headers: { "content-type": "application/zip" },
      body: archive,
    });
    expect(restored.status).toBe(200);

    // 暂停状态必须原样恢复，不能因为恢复动作把任务重新变成可领取。
    expect(await task(target.baseUrl, pausedAttempt)).toMatchObject({
      status: "queued",
      productCode: "source-backup-c",
      controlState: "paused",
      group: "paused",
    });
    await target.worker.runUntilIdle();
    expect(await task(target.baseUrl, pausedAttempt)).toMatchObject({ controlState: "paused", status: "queued" });

    const history = await request(target.baseUrl, "/v1/publication-history")
      .then(async (response) => await response.json() as { items: Array<{ historyId: string }> });
    expect(history.items.map((item) => item.historyId)).toEqual([items[0]!.attemptId]);

    const query = new URLSearchParams({ productCode: "source-backup-a", platform: "aliexpress-global" });
    query.append("storeId", published.storeId);
    query.append("storeId", removedStore);
    const eligibility = await request(target.baseUrl, `/v1/publication-history/eligibility?${query}`)
      .then(async (response) => await response.json() as {
        items: Array<{ storeId: string; state: string }>;
      });
    expect(eligibility.items).toEqual([
      expect.objectContaining({ storeId: published.storeId, state: "already_published" }),
      expect.objectContaining({ storeId: removedStore, state: "available" }),
    ]);
  });
});

function publishingAdapter() {
  const adapter = recordingAdapter();
  adapter.syncStatus = async () => ({ state: "published" as const, platformProductId: "p-1" });
  return adapter;
}

async function completePublication(baseUrl: string, attemptId: string) {
  await request(baseUrl, `/v1/publication-attempts/${attemptId}/manual-result`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ state: "platform_processing", platformProductId: "p-1" }),
  });
  const synced = await request(baseUrl, `/v1/publication-attempts/${attemptId}/sync`, { method: "POST" });
  expect(await synced.json()).toMatchObject({ status: "published" });
}

async function task(baseUrl: string, attemptId: string) {
  const response = await request(baseUrl, `/v1/publication-tasks/${attemptId}`);
  expect(response.status).toBe(200);
  return await response.json() as {
    status: string;
    controlState: string;
    group: string;
    productCode: string | null;
  };
}
