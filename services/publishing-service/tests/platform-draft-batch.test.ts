import { afterEach, describe, expect, test } from "vitest";
import {
  addPlatformStore,
  closePublicationFixtures,
  readyPlatformDrafts,
  recordingAdapter,
  request,
  startHarness,
} from "./support/publication-fixture.js";

afterEach(closePublicationFixtures);

describe("batch platform draft publishing", () => {
  test("preflights every draft and store combination without creating any work", async () => {
    const harness = await startHarness(recordingAdapter());
    const storeId = await addPlatformStore(harness.baseUrl, "batch-a");
    const otherStoreId = await addPlatformStore(harness.baseUrl, "batch-b");
    const drafts = await readyPlatformDrafts(
      harness.baseUrl, "aliexpress-global", ["batch-product-1", "batch-product-2"], "preflight",
    );

    const response = await preflight(harness.baseUrl, {
      platform: "aliexpress-global",
      drafts: drafts.map(({ platformProductId, revisionId }) => ({ draftId: platformProductId, revisionId })),
      storeIds: [storeId, otherStoreId],
    });

    expect(response.items).toHaveLength(4);
    expect(response.items.every((item) => item.ok)).toBe(true);
    expect(response.items.map((item) => `${item.draftId}|${item.storeId}`).join("|"))
      .toBe([
        [drafts[0]!.platformProductId, storeId],
        [drafts[0]!.platformProductId, otherStoreId],
        [drafts[1]!.platformProductId, storeId],
        [drafts[1]!.platformProductId, otherStoreId],
      ].map(([draftId, store]) => `${draftId as string}|${store as string}`).join("|"));
    // 预检不创建投放任务、店铺发布快照或发布尝试。
    expect(await listIds(harness.baseUrl, "/v1/publication-attempts")).toEqual([]);
    expect(await listIds(harness.baseUrl, "/v1/placement-tasks")).toEqual([]);
  });

  test("creates one independent attempt per combination and replays the same request safely", async () => {
    const harness = await startHarness(recordingAdapter());
    const storeId = await addPlatformStore(harness.baseUrl, "batch-c");
    const otherStoreId = await addPlatformStore(harness.baseUrl, "batch-d");
    const drafts = await readyPlatformDrafts(
      harness.baseUrl, "aliexpress-global", ["batch-product-3", "batch-product-4"], "publish",
    );
    const body = {
      platform: "aliexpress-global",
      drafts: drafts.map(({ platformProductId, revisionId }) => ({ draftId: platformProductId, revisionId })),
      storeIds: [storeId, otherStoreId],
    };

    const first = await publish(harness.baseUrl, body, "batch-key-1");
    expect(first.status).toBe(202);
    expect(first.body.summary).toEqual({ started: 4, blocked: 0, total: 4 });
    const attemptIds = first.body.items.map((item) => item.attemptId);
    expect(new Set(attemptIds).size).toBe(4);
    expect(await listIds(harness.baseUrl, "/v1/publication-attempts")).toHaveLength(4);

    // 网络中断后的重试必须复用结果，而不是重复创建任务。
    const replay = await publish(harness.baseUrl, body, "batch-key-1");
    expect(replay.status).toBe(200);
    expect(replay.body.idempotent).toBe(true);
    expect(replay.body.items.map((item) => item.attemptId)).toEqual(attemptIds);
    expect(await listIds(harness.baseUrl, "/v1/publication-attempts")).toHaveLength(4);

    // 同一个幂等键换了内容就是冲突，不能悄悄当成新请求。
    const conflicting = await publish(
      harness.baseUrl,
      { ...body, storeIds: [storeId] },
      "batch-key-1",
      { expectStatus: 409 },
    );
    expect(conflicting.status).toBe(409);
    expect(conflicting.body).toMatchObject({ code: "idempotency_key_reused" });
  });

  test("keeps a broken draft from blocking the rest of the batch", async () => {
    const harness = await startHarness(recordingAdapter());
    const storeId = await addPlatformStore(harness.baseUrl, "batch-e");
    const otherStoreId = await addPlatformStore(harness.baseUrl, "batch-f");
    const drafts = await readyPlatformDrafts(
      harness.baseUrl, "aliexpress-global", ["batch-product-5", "batch-product-6"], "partial",
    );
    // 草稿 B 的描述被清空：只有它的组合应该失败。
    const cleared = await request(harness.baseUrl, `/v1/platform-drafts/${drafts[1]!.platformProductId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: { value: drafts[1]!.title, source: "manual" },
        description: { value: "", source: "manual" },
        categoryId: "necklaces",
        dynamicFields: { brand: { value: "no-brand", source: "platform_rule" } },
      }),
    });
    // 保存会产生新的修订，批量请求必须绑定这个修订而不是旧的。
    const { revisionId: clearedRevisionId } = await cleared.json() as { revisionId: string };
    const body = {
      platform: "aliexpress-global",
      drafts: [
        { draftId: drafts[0]!.platformProductId, revisionId: drafts[0]!.revisionId },
        { draftId: drafts[1]!.platformProductId, revisionId: clearedRevisionId },
      ],
      storeIds: [storeId, otherStoreId],
    };

    const preflighted = await preflight(harness.baseUrl, body);
    expect(preflighted.items.map((item) => [item.draftId, item.ok])).toEqual([
      [drafts[0]!.platformProductId, true],
      [drafts[0]!.platformProductId, true],
      [drafts[1]!.platformProductId, false],
      [drafts[1]!.platformProductId, false],
    ]);
    expect(preflighted.items[2]!.issues).toContain("description:required");

    const result = await publish(harness.baseUrl, body, "batch-key-2");
    expect(result.body.summary).toEqual({ started: 2, blocked: 2, total: 4 });
    const blocked = result.body.items.filter((item) => !item.ok);
    expect(blocked.map((item) => item.storeId)).toEqual([storeId, otherStoreId]);
    expect(blocked.every((item) => item.code === "draft_not_ready")).toBe(true);
    expect(await listIds(harness.baseUrl, "/v1/publication-attempts")).toHaveLength(2);
  });

  test("rejects impossible batches instead of creating part of them", async () => {
    const harness = await startHarness(recordingAdapter());
    const storeId = await addPlatformStore(harness.baseUrl, "batch-g");
    const otherPlatformStore = await addPlatformStore(harness.baseUrl, "batch-h", "shein-us-marketplace");
    const drafts = await readyPlatformDrafts(
      harness.baseUrl, "aliexpress-global", ["batch-product-7"], "limits",
    );
    const draft = drafts[0]!;
    const base = {
      platform: "aliexpress-global",
      drafts: [{ draftId: draft.platformProductId, revisionId: draft.revisionId }],
    };

    expect((await preflightResponse(harness.baseUrl, { ...base, storeIds: [] })).status).toBe(400);
    expect((await preflightResponse(harness.baseUrl, {
      ...base, storeIds: [storeId], drafts: [],
    })).status).toBe(400);
    const duplicated = await preflightResponse(harness.baseUrl, {
      ...base, storeIds: [storeId, storeId],
    });
    expect(duplicated.status).toBe(400);
    expect(await duplicated.json()).toMatchObject({ code: "duplicate_selection" });
    const crossPlatform = await preflightResponse(harness.baseUrl, {
      ...base, storeIds: [otherPlatformStore],
    });
    expect(crossPlatform.status).toBe(400);
    expect(await crossPlatform.json()).toMatchObject({ code: "store_platform_mismatch" });
    const tooManyStores = await preflightResponse(harness.baseUrl, {
      ...base,
      storeIds: Array.from({ length: 21 }, (_, index) => `store-${index}`),
    });
    expect(tooManyStores.status).toBe(400);
    expect(await tooManyStores.json()).toMatchObject({ code: "batch_limit_exceeded" });
    expect(await listIds(harness.baseUrl, "/v1/publication-attempts")).toEqual([]);
    expect(await listIds(harness.baseUrl, "/v1/placement-tasks")).toEqual([]);
  });

  test("blocks only the draft whose revision changed after preflight", async () => {
    const harness = await startHarness(recordingAdapter());
    const storeId = await addPlatformStore(harness.baseUrl, "batch-i");
    const drafts = await readyPlatformDrafts(
      harness.baseUrl, "aliexpress-global", ["batch-product-8", "batch-product-9"], "revision",
    );
    const body = {
      platform: "aliexpress-global",
      drafts: drafts.map(({ platformProductId, revisionId }) => ({ draftId: platformProductId, revisionId })),
      storeIds: [storeId],
    };
    const preflighted = await preflight(harness.baseUrl, body);
    expect(preflighted.items.every((item) => item.ok)).toBe(true);

    // 预检之后改掉第一个草稿：只有它的组合失效。
    await request(harness.baseUrl, `/v1/platform-drafts/${drafts[0]!.platformProductId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: { value: `${drafts[0]!.title} v2`, source: "manual" },
        description: { value: "Changed after preflight.", source: "manual" },
        categoryId: "necklaces",
        dynamicFields: { brand: { value: "no-brand", source: "platform_rule" } },
      }),
    });

    const result = await publish(harness.baseUrl, body, "batch-key-3");
    expect(result.body.summary).toEqual({ started: 1, blocked: 1, total: 2 });
    expect(result.body.items).toEqual([
      expect.objectContaining({ draftId: drafts[0]!.platformProductId, ok: false, code: "draft_revision_changed" }),
      expect.objectContaining({ draftId: drafts[1]!.platformProductId, ok: true, attemptId: expect.any(String) }),
    ]);
  });

  test("keeps batch publishing consistent with the per-store duplicate guard", async () => {
    const harness = await startHarness(recordingAdapter());
    const storeId = await addPlatformStore(harness.baseUrl, "batch-j");
    const otherStoreId = await addPlatformStore(harness.baseUrl, "batch-k");
    const drafts = await readyPlatformDrafts(
      harness.baseUrl, "aliexpress-global", ["batch-product-10"], "duplicate-guard",
    );
    const draft = drafts[0]!;
    const body = {
      platform: "aliexpress-global",
      drafts: [{ draftId: draft.platformProductId, revisionId: draft.revisionId }],
      storeIds: [storeId, otherStoreId],
    };

    const first = await publish(harness.baseUrl, body, "batch-key-4");
    expect(first.body.summary.started).toBe(2);
    // 已有进行中的发布尝试时，同一组合不能靠换一个批量键再建一条。
    const again = await publish(harness.baseUrl, body, "batch-key-5");
    expect(again.body.summary).toEqual({ started: 0, blocked: 2, total: 2 });
    expect(again.body.items.every((item) => item.code === "publication_already_active")).toBe(true);
    expect(await listIds(harness.baseUrl, "/v1/publication-attempts")).toHaveLength(2);
  });

  test("reports a draft that changed after it was selected during preflight", async () => {
    const harness = await startHarness(recordingAdapter());
    const storeId = await addPlatformStore(harness.baseUrl, "batch-l");
    const otherStoreId = await addPlatformStore(harness.baseUrl, "batch-m");
    const drafts = await readyPlatformDrafts(
      harness.baseUrl, "aliexpress-global", ["batch-product-11", "batch-product-12"], "stale",
    );
    const body = {
      platform: "aliexpress-global",
      drafts: drafts.map(({ platformProductId, revisionId }) => ({ draftId: platformProductId, revisionId })),
      storeIds: [storeId, otherStoreId],
    };
    // 预检之前第一个草稿就已经被改过：矩阵里要直接说明，而不是留到确认才报。
    await request(harness.baseUrl, `/v1/platform-drafts/${drafts[0]!.platformProductId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: { value: `${drafts[0]!.title} v2`, source: "manual" },
        description: { value: "Changed before preflight.", source: "manual" },
        categoryId: "necklaces",
        dynamicFields: { brand: { value: "no-brand", source: "platform_rule" } },
      }),
    });

    const result = await preflight(harness.baseUrl, body);
    expect(result.items.map((item) => [item.draftId, item.ok, item.code])).toEqual([
      [drafts[0]!.platformProductId, false, "draft_revision_changed"],
      [drafts[0]!.platformProductId, false, "draft_revision_changed"],
      [drafts[1]!.platformProductId, true, undefined],
      [drafts[1]!.platformProductId, true, undefined],
    ]);
  });

  test("two concurrent confirmations of the same batch never create two attempts per combination", async () => {
    const harness = await startHarness(recordingAdapter());
    const storeId = await addPlatformStore(harness.baseUrl, "batch-n");
    const otherStoreId = await addPlatformStore(harness.baseUrl, "batch-o");
    const drafts = await readyPlatformDrafts(
      harness.baseUrl, "aliexpress-global", ["batch-product-13", "batch-product-14"], "concurrent",
    );
    const body = {
      platform: "aliexpress-global",
      drafts: drafts.map(({ platformProductId, revisionId }) => ({ draftId: platformProductId, revisionId })),
      storeIds: [storeId, otherStoreId],
    };

    // 同一个幂等键的两份请求同时到达：组合身份由服务端的幂等记录兜底。
    const responses = await Promise.all([
      publishResponse(harness.baseUrl, body, "batch-key-6"),
      publishResponse(harness.baseUrl, body, "batch-key-6"),
    ]);
    // 两份请求都算成功：一份真正创建、另一份复用逐组合的幂等结果。
    expect(responses.every((response) => [200, 202].includes(response.status))).toBe(true);

    const attempts = await request(harness.baseUrl, "/v1/publication-attempts")
      .then(async (response) => (await response.json() as {
        items: Array<{ attemptId: string; storeId: string; attemptStoreId?: string }>;
      }).items);
    expect(attempts).toHaveLength(4);
    expect(new Set(attempts.map((attempt) => attempt.attemptId)).size).toBe(4);
  });
});

type BatchItem = {
  draftId: string;
  revisionId: string;
  storeId: string;
  ok: boolean;
  code?: string;
  detail?: string;
  issues: string[];
  attemptId?: string;
};

function preflightResponse(baseUrl: string, body: unknown) {
  return request(baseUrl, "/v1/platform-drafts/batch-preflight", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function preflight(baseUrl: string, body: unknown) {
  const response = await preflightResponse(baseUrl, body);
  expect(response.status).toBe(200);
  return await response.json() as { items: BatchItem[] };
}

async function publish(
  baseUrl: string,
  body: unknown,
  idempotencyKey: string,
  options: { expectStatus?: number } = {},
) {
  const response = await publishResponse(baseUrl, body, idempotencyKey);
  if (options.expectStatus) expect(response.status).toBe(options.expectStatus);
  else expect([200, 202]).toContain(response.status);
  return {
    status: response.status,
    body: await response.json() as {
      batchId: string;
      idempotent?: boolean;
      summary: { started: number; blocked: number; total: number };
      items: BatchItem[];
    },
  };
}

function publishResponse(baseUrl: string, body: unknown, idempotencyKey: string) {
  return request(baseUrl, "/v1/platform-drafts/batch-publish", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
    body: JSON.stringify({ ...body as object, confirmed: true }),
  });
}

async function listIds(baseUrl: string, path: string): Promise<string[]> {
  const response = await request(baseUrl, path);
  const body = await response.json() as { items: Array<Record<string, unknown>> };
  return body.items.map((item) => String(item.attemptId ?? item.taskId));
}
