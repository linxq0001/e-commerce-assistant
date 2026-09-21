import { afterEach, describe, expect, test } from "vitest";
import {
  addPlatformStore,
  closePublicationFixtures,
  publishPlatformDraft,
  publishPlatformDraftTo,
  readyPlatformDraft,
  recordingAdapter,
  request,
  startHarness,
} from "./support/publication-fixture.js";

afterEach(closePublicationFixtures);

describe("publication history", () => {
  test("lists one record per store publication with the product code, title and result", async () => {
    const harness = await startHarness(publishingAdapter());
    const first = await readyPlatformDraft(harness.baseUrl, "history-a");
    const secondStore = await addPlatformStore(harness.baseUrl, "history-b");
    const attempts = await publishPlatformDraftTo(
      harness.baseUrl,
      { platformProductId: first.platformProductId, revisionId: first.revisionId },
      [first.storeId, secondStore],
      "history-1",
    );
    for (const item of attempts) await completePublication(harness, item.attemptId);
    const third = await readyPlatformDraft(harness.baseUrl, "history-c");
    await completePublication(
      harness,
      await publishPlatformDraft(harness.baseUrl, third, "history-2"),
    );

    const listed = await history(harness.baseUrl, "?platform=aliexpress-global");
    expect(listed.total).toBe(3);
    expect(listed.items.map((item) => item.productCode))
      .toEqual(["source-history-c", "source-history-a", "source-history-a"]);
    // 最近提交的排在最前。
    expect(listed.items.slice(1).map((item) => item.historyId))
      .toEqual([attempts[1]!.attemptId, attempts[0]!.attemptId]);
    expect(listed.items.find((item) => item.storeId === first.storeId)).toMatchObject({
      sourceProductId: "collected-product-history-a",
      imageResourceRef: "skc/default/images/classic-necklace.jpg",
      productCode: "source-history-a",
      title: "Classic necklace",
      platform: "aliexpress-global",
      storeName: "store-history-a",
      result: "published",
      platformProductId: "p-1",
      failureReason: null,
      startedAt: expect.any(String),
      finishedAt: expect.any(String),
    });
    expect(listed.items.find((item) => item.storeId === secondStore)).toMatchObject({
      storeName: "store-history-b",
      productCode: "source-history-a",
    });
    for (const item of listed.items) {
      expect(item.submittedAt).toEqual(expect.any(String));
      expect(item.lastSyncedAt).toEqual(expect.any(String));
    }
    // 删除资格由发布服务判定：已发布可删，未确认结果的可删性由服务端说清。
    expect(listed.items.every((item) => item.deletable)).toBe(true);

    const byStore = await history(harness.baseUrl, `?platform=aliexpress-global&storeId=${first.storeId}`);
    expect(byStore.items.map((item) => item.historyId)).toEqual([attempts[0]!.attemptId]);

    // 货号身份只去掉首尾空白，不做大小写折叠或模糊合并。
    expect((await history(harness.baseUrl, "?productCode=%20source-history-a%20")).total).toBe(2);
    expect((await history(harness.baseUrl, "?productCode=SOURCE-HISTORY-A")).total).toBe(0);
    expect((await history(harness.baseUrl, "?productCode=source-history")).total).toBe(0);
    expect((await history(harness.baseUrl, "?result=published")).total).toBe(3);
    expect((await history(harness.baseUrl, "?result=failed")).total).toBe(0);
  });

  test("returns per-store publish eligibility for one product code", async () => {
    const harness = await startHarness(publishingAdapter());
    const draft = await readyPlatformDraft(harness.baseUrl, "elig");
    const storeIds = [draft.storeId];
    for (const suffix of ["b", "c", "d"]) {
      storeIds.push(await addPlatformStore(harness.baseUrl, `elig-${suffix}`));
    }
    const extraStore = await addPlatformStore(harness.baseUrl, "elig-e");
    const items = await publishPlatformDraftTo(
      harness.baseUrl,
      { platformProductId: draft.platformProductId, revisionId: draft.revisionId },
      storeIds,
      "elig-1",
    );
    expect(items.map((item) => item.ok)).toEqual([true, true, true, true]);
    const [published, unknown, active, cancelled] = items;
    await harness.worker.runUntilIdle();
    await completePublication(harness, published!.attemptId);
    await request(harness.baseUrl, `/v1/publication-attempts/${unknown!.attemptId}/manual-result`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "result_unknown", reason: "SHEIN did not answer." }),
    });
    await request(harness.baseUrl, `/v1/publication-tasks/${cancelled!.attemptId}/cancel`, { method: "POST" });

    const body = await eligibility(harness.baseUrl, "source-elig", [...storeIds, extraStore]);
    expect(body.items).toEqual([
      expect.objectContaining({
        storeId: draft.storeId,
        state: "already_published",
        code: "history_published",
        historyId: published!.attemptId,
      }),
      expect.objectContaining({
        storeId: storeIds[1],
        state: "sync_required",
        code: "publication_result_unknown",
        historyId: unknown!.attemptId,
      }),
      expect.objectContaining({
        storeId: storeIds[2],
        state: "publishing",
        code: "publication_already_active",
        historyId: active!.attemptId,
      }),
      // 已取消的历史不阻止重新发布，但记录仍然在。
      expect.objectContaining({ storeId: storeIds[3], state: "available" }),
      expect.objectContaining({ storeId: extraStore, state: "available", historyId: null }),
    ]);
    expect(body.items[3]!.reason).toBe("No local history or active task blocks a new publication.");
  });

  test("blocks a duplicate publication with the same rule the history page shows", async () => {
    const harness = await startHarness(publishingAdapter());
    const draft = await readyPlatformDraft(harness.baseUrl, "duplicate");
    const attemptId = await publishPlatformDraft(harness.baseUrl, draft, "duplicate-1");
    await completePublication(harness, attemptId);

    const again = await publishPlatformDraftTo(
      harness.baseUrl,
      { platformProductId: draft.platformProductId, revisionId: draft.revisionId },
      [draft.storeId],
      "duplicate-2",
    );
    expect(again).toEqual([expect.objectContaining({ ok: false, code: "history_published" })]);
    expect((await history(harness.baseUrl, "")).total).toBe(1);
  });

  test("removes a finished record and republishes the same revision as a new attempt", async () => {
    const harness = await startHarness(publishingAdapter());
    const draft = await readyPlatformDraft(harness.baseUrl, "remove");
    const firstAttempt = await publishPlatformDraft(harness.baseUrl, draft, "remove-1");
    await completePublication(harness, firstAttempt);

    const removed = await request(harness.baseUrl, `/v1/publication-history/${firstAttempt}`, {
      method: "DELETE",
    });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toMatchObject({
      historyId: firstAttempt,
      removedAt: expect.any(String),
      alreadyRemoved: false,
    });

    expect((await history(harness.baseUrl, "")).total).toBe(0);
    const eligible = await eligibility(harness.baseUrl, "source-remove", [draft.storeId]);
    expect(eligible.items[0]).toMatchObject({ state: "available", historyId: null });

    const republished = await publishPlatformDraftTo(
      harness.baseUrl,
      { platformProductId: draft.platformProductId, revisionId: draft.revisionId },
      [draft.storeId],
      "remove-2",
    );
    expect(republished[0]).toMatchObject({ ok: true });
    // 删除后的下一次确认必须建全新尝试，即使草稿修订没变。
    expect(republished[0]!.attemptId).not.toBe(firstAttempt);

    // 原尝试、平台商品 ID 和步骤证据都还在，只是默认历史不再展示。
    const original = await request(harness.baseUrl, `/v1/publication-attempts/${firstAttempt}`)
      .then(async (response) => await response.json() as { status: string; platformProductId: string });
    expect(original).toMatchObject({ status: "published", platformProductId: "p-1" });
    const audit = await request(harness.baseUrl, "/v1/operations?action=publication_history_removed")
      .then(async (response) => await response.json() as { items: Array<{ targetId: string }> });
    expect(audit.items).toEqual([expect.objectContaining({ targetId: firstAttempt })]);
    // 新尝试还没有平台结果，所以它出现在调度台而不是发布历史。
    expect((await history(harness.baseUrl, "")).items).toEqual([]);
    expect(await request(harness.baseUrl, "/v1/publication-tasks")
      .then(async (response) => (await response.json() as { items: Array<{ attemptId: string }> }).items
        .map((item) => item.attemptId)))
      .toEqual([republished[0]!.attemptId]);
  });

  test("refuses to remove history that still has an unresolved result", async () => {
    const harness = await startHarness(publishingAdapter());
    const draft = await readyPlatformDraft(harness.baseUrl, "remove-blocked");
    const attemptId = await publishPlatformDraft(harness.baseUrl, draft, "remove-blocked-1");
    await harness.worker.runUntilIdle();

    const waiting = await request(harness.baseUrl, `/v1/publication-history/${attemptId}`, {
      method: "DELETE",
    });
    expect(waiting.status).toBe(409);
    expect(await waiting.json()).toMatchObject({ code: "publication_history_not_deletable" });

    await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}/manual-result`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "platform_processing", platformProductId: "p-1" }),
    });
    const processing = await request(harness.baseUrl, `/v1/publication-history/${attemptId}`, {
      method: "DELETE",
    });
    expect(processing.status).toBe(409);
    expect(await processing.json()).toMatchObject({ code: "publication_history_not_deletable" });
    const listed = await history(harness.baseUrl, "");
    expect(listed.total).toBe(1);
    // 界面的“不可删除”说明直接来自服务端判定，不再抄一份终态清单。
    expect(listed.items[0]!.deletable).toBe(false);
  });

  test("removing one store's history leaves the other store untouched and repeats idempotently", async () => {
    const harness = await startHarness(publishingAdapter());
    const draft = await readyPlatformDraft(harness.baseUrl, "isolate");
    const otherStore = await addPlatformStore(harness.baseUrl, "isolate-b");
    const items = await publishPlatformDraftTo(
      harness.baseUrl,
      { platformProductId: draft.platformProductId, revisionId: draft.revisionId },
      [draft.storeId, otherStore],
      "isolate-1",
    );
    for (const item of items) await completePublication(harness, item.attemptId);

    const first = await request(harness.baseUrl, `/v1/publication-history/${items[0]!.attemptId}`, {
      method: "DELETE",
    });
    expect(first.status).toBe(200);
    const firstBody = await first.json() as { removedAt: string };
    const repeated = await request(harness.baseUrl, `/v1/publication-history/${items[0]!.attemptId}`, {
      method: "DELETE",
    });
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toMatchObject({
      historyId: items[0]!.attemptId,
      removedAt: firstBody.removedAt,
      alreadyRemoved: true,
    });

    const body = await eligibility(harness.baseUrl, "source-isolate", [draft.storeId, otherStore]);
    expect(body.items).toEqual([
      expect.objectContaining({ storeId: draft.storeId, state: "available" }),
      expect.objectContaining({
        storeId: otherStore,
        state: "already_published",
        historyId: items[1]!.attemptId,
      }),
    ]);
    expect((await history(harness.baseUrl, "")).items.map((item) => item.historyId))
      .toEqual([items[1]!.attemptId]);
  });

  async function eligibility(baseUrl: string, productCode: string, storeIds: string[]) {
    const query = new URLSearchParams({ productCode, platform: "aliexpress-global" });
    for (const storeId of storeIds) query.append("storeId", storeId);
    const response = await request(baseUrl, `/v1/publication-history/eligibility?${query}`);
    expect(response.status).toBe(200);
    return await response.json() as {
      productCode: string;
      items: Array<{
        storeId: string;
        storeName: string;
        state: string;
        code: string;
        reason: string;
        historyId: string | null;
      }>;
    };
  }
});

function publishingAdapter() {
  const adapter = recordingAdapter();
  adapter.syncStatus = async () => ({ state: "published" as const, platformProductId: "p-1" });
  return adapter;
}

async function completePublication(
  harness: Awaited<ReturnType<typeof startHarness>>,
  attemptId: string,
) {
  await harness.worker.runUntilIdle();
  await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}/manual-result`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ state: "platform_processing", platformProductId: "p-1" }),
  });
  const synced = await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}/sync`, { method: "POST" });
  expect(await synced.json()).toMatchObject({ status: "published" });
}

interface HistoryItem {
  historyId: string;
  sourceProductId: string;
  imageResourceRef: string | null;
  productCode: string | null;
  title: string | null;
  platform: string;
  storeId: string;
  storeName: string;
  result: string;
  failureReason: string | null;
  platformProductId: string | null;
  startedAt: string;
  finishedAt: string | null;
  submittedAt: string | null;
  lastSyncedAt: string | null;
  deletable: boolean;
}

async function history(baseUrl: string, query: string) {
  const response = await request(baseUrl, `/v1/publication-history${query}`);
  expect(response.status).toBe(200);
  return await response.json() as {
    items: HistoryItem[];
    page: number;
    pageSize: number;
    total: number;
    hasMore: boolean;
  };
}
