import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, vi } from "vitest";
import { close, listen } from "../../../../tests/support/http-service.js";
import type { PublishingPlatformAdapter } from "../../src/publishing-browser.js";
import type { DraftCopyAiBoundary } from "../../src/draft-copy-ai.js";
import type { DraftCopyVisionBoundary } from "../../src/draft-copy-vision.js";
import type { ImageGenAiBoundary } from "../../src/image-gen-ai.js";
import type { StoreConnectionRecoveryBoundary, StoreServiceClient } from "../../src/store-service-client.js";
import type { SelectionServiceConnection } from "../../src/selection-service-client.js";
import { createPublishingService } from "../../src/service.js";
import { createPublishingWorker } from "../../src/worker-runtime.js";
import { startCollectionFixture } from "../collection-fixture.js";

/**
 * 发布生命周期 HTTP 夹具：调度台、任务控制和发布历史的测试都从这里取同一个
 * 真实服务 + 真实 SQLite 数据库，避免另起一套平行夹具。
 */
export const resources: Array<{ close: () => Promise<void> }> = [];

export async function closePublicationFixtures(): Promise<void> {
  await Promise.all(resources.splice(0).map((item) => item.close()));
}

function rules() {
  return {
    parserVersion: "fixture-1",
    categories: [{ id: "necklaces", label: "Necklaces" }],
    fields: [{ id: "brand", required: true, options: ["no-brand"] }],
  };
}

function recordingAdapter(): PublishingPlatformAdapter {
  return {
    platform: "aliexpress-global",
    connect: vi.fn(async () => "connected" as const),
    readRules: vi.fn(async () => rules()),
    fillAndVerify: vi.fn(async () => ({ verified: true as const })),
    submit: vi.fn(async () => ({ state: "platform_processing" as const })),
    syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
  };
}

async function startHarness(
  adapter: PublishingPlatformAdapter,
  options: {
    now?: () => Date;
    draftCopyAi?: DraftCopyAiBoundary;
    draftCopyVision?: DraftCopyVisionBoundary;
    imageGenAi?: ImageGenAiBoundary;
    /** 店铺连接恢复的测试替身：worker 用它判断店铺是否已经确认连接。 */
    storeService?: StoreConnectionRecoveryBoundary;
    /** HTTP 服务侧的店铺服务客户端替身（如 GET /v1/target-stores 连接状态同步）。 */
    httpStoreService?: StoreServiceClient;
    selectionService?: SelectionServiceConnection;
    /** 打开后 worker 能读取采集商品，用于验证发布前补齐包装数据这类兜底。 */
    withCollectionService?: boolean;
  } = {},
) {
  const dataDir = await mkdtemp(join(tmpdir(), "publishing-lifecycle-"));
  const collection = await startCollectionFixture((resource) => resources.push(resource));
  const adapters = {
    "aliexpress-global": adapter,
    "shein-us-marketplace": { ...adapter, platform: "shein-us-marketplace" as const },
  };
  const { withCollectionService, httpStoreService, selectionService, ...workerOptions } = options;
  const service = await createPublishingService({
    dataDir, token: "publishing-secret", adapters,
    collectionService: { baseUrl: collection.baseUrl, token: "collection-secret" },
    ...(httpStoreService ? { storeService: httpStoreService } : {}),
    ...(selectionService ? { selectionService } : {}),
    ...(options.imageGenAi ? { imageGenConfigured: true } : {}),
  });
  const collectionService = { baseUrl: collection.baseUrl, token: "collection-secret" };
  const workers = [await createPublishingWorker({
    dataDir, adapters, ...workerOptions,
    ...(withCollectionService ? { collectionService } : {}),
  })];
  const worker = workers[0]!;
  const baseUrl = await listen(service.server);
  resources.push({ close: async () => {
    for (const started of workers) await started.close();
    await close(service.server);
    await service.close();
    await rm(dataDir, { recursive: true, force: true });
  } });
  // 第二个 worker 连同一个数据库文件，用来验证跨进程 claim 不会重复执行。
  const startWorker = async () => {
    const extra = await createPublishingWorker({ dataDir, adapters, ...workerOptions });
    workers.push(extra);
    return extra;
  };
  return { baseUrl, dataDir, worker, startWorker };
}

async function confirmDraft(baseUrl: string, draftId: string, key: string): Promise<string> {
  const response = await request(baseUrl, `/v1/drafts/${draftId}/confirm`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": `publish-${key}` },
    body: JSON.stringify({ confirmed: true }),
  });
  expect(response.status).toBe(202);
  return (await response.json() as { attemptId: string }).attemptId;
}

function attempt(baseUrl: string, attemptId: string) {
  return request(baseUrl, `/v1/publication-attempts/${attemptId}`)
    .then(async (response) => await response.json() as {
      status: string;
      executionState: string | null;
      currentStep: string | null;
      nextAttemptAt: string | null;
      lockedBy: string | null;
      heartbeatAt: string | null;
    });
}

async function readyDraft(baseUrl: string, suffix = "") {
  const key = suffix || "default";
  const sourceProductId = suffix ? `collected-product-${suffix}` : "collected-product-1";
  const store = await request(baseUrl, "/v1/target-stores", {
    method: "POST", headers: { "content-type": "application/json", "idempotency-key": `store-${key}` },
    body: JSON.stringify({ name: `store-${key}`, platform: "aliexpress-global" }),
  });
  const { storeId } = await store.json() as { storeId: string };
  await request(baseUrl, `/v1/target-stores/${storeId}/connect`, { method: "POST" });
  await request(baseUrl, `/v1/target-stores/${storeId}/rules`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ categoryId: "necklaces" }),
  });
  await request(baseUrl, `/v1/target-stores/${storeId}/defaults`, {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({
      shipFrom: "US", warehouse: "default", currency: "USD",
      logisticsTemplate: "standard", serviceTemplate: "standard",
    }),
  });
  const draftId = await createReadyDraft(baseUrl, storeId, sourceProductId, key);
  return { storeId, draftId };
}

async function createReadyDraft(
  baseUrl: string,
  storeId: string,
  sourceProductId: string,
  key: string,
) {
  const claim = await request(baseUrl, "/v1/claims", {
    method: "POST", headers: { "content-type": "application/json", "idempotency-key": `claim-${key}` },
    body: JSON.stringify({ targets: [{ sourceProductId, storeId, categoryId: "necklaces" }] }),
  });
  const { draftId } = (await claim.json() as { items: Array<{ draftId: string }> }).items[0]!;
  const draft = await (await request(baseUrl, `/v1/drafts/${draftId}`)).json() as {
    revision: { content: {
      skus: Array<Record<string, unknown>>;
      media: Array<Record<string, unknown>>;
    } };
  };
  await request(baseUrl, `/v1/drafts/${draftId}/revisions`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: { value: "Classic necklace", source: "manual" },
      description: { value: "Fashion necklace", source: "manual" },
      dynamicFields: { brand: { value: "no-brand", source: "platform_rule" } },
      skus: draft.revision.content.skus.map((sku) => ({
        ...sku, price: { amount: "19.99", currency: "USD", confirmed: true },
      })),
      defaults: { shipFrom: "US", warehouse: "default", currency: "USD", logisticsTemplate: "standard", serviceTemplate: "standard" },
      media: draft.revision.content.media,
    }),
  });
  return draftId;
}

/** 商品池里的平台商品走的是发布草稿接口，和店铺草稿分属两条路径。 */
async function readyPlatformDraft(baseUrl: string, suffix = "") {
  const key = suffix || "default";
  const sourceProductId = suffix ? `collected-product-${suffix}` : "collected-product-1";
  const store = await request(baseUrl, "/v1/target-stores", {
    method: "POST", headers: { "content-type": "application/json", "idempotency-key": `pool-store-${key}` },
    body: JSON.stringify({ name: `store-${key}`, platform: "aliexpress-global" }),
  });
  const { storeId } = await store.json() as { storeId: string };
  await request(baseUrl, `/v1/target-stores/${storeId}/connect`, { method: "POST" });
  await request(baseUrl, `/v1/target-stores/${storeId}/rules`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ categoryId: "necklaces" }),
  });
  await request(baseUrl, `/v1/target-stores/${storeId}/defaults`, {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({
      shipFrom: "US", warehouse: "default", currency: "USD",
      logisticsTemplate: "standard", serviceTemplate: "standard",
    }),
  });
  const claim = await request(baseUrl, "/v1/platform-drafts/claims", {
    method: "POST", headers: { "content-type": "application/json", "idempotency-key": `pool-claim-${key}` },
    body: JSON.stringify({ sourceProductIds: [sourceProductId], platform: "aliexpress-global" }),
  });
  const claimed = (await claim.json() as { items: Array<{
    draftId: string;
    content: { skus: Array<Record<string, unknown>> };
  }> }).items[0]!;
  const saved = await request(baseUrl, `/v1/platform-drafts/${claimed.draftId}/revisions`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: { value: "Classic necklace", source: "manual" },
      description: { value: "Fashion necklace", source: "manual" },
      categoryId: "necklaces",
      dynamicFields: { brand: { value: "no-brand", source: "platform_rule" } },
      defaults: {
        shipFrom: "US", warehouse: "default", currency: "USD",
        logisticsTemplate: "standard", serviceTemplate: "standard",
      },
      skus: claimed.content.skus.map((sku) => ({
        ...sku, enabled: true, price: { amount: "19.99", currency: "USD", confirmed: true },
      })),
    }),
  });
  const { revisionId } = await saved.json() as { revisionId: string };
  return { storeId, platformProductId: claimed.draftId, revisionId };
}

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: "Bearer publishing-secret", ...init?.headers },
  });
}
export { attempt, confirmDraft, createReadyDraft, readyDraft, readyPlatformDraft, recordingAdapter, request, rules, startHarness };

/**
 * 逐步记录浏览器步骤的适配器：任务进度、暂停和结束都建立在持久化步骤证据上，
 * 所以这些测试必须走和真实适配器一样的 runPublicationStep 路径。
 */
export function durableStepAdapter(steps: string[] = []) {
  const adapter = recordingAdapter();
  Object.assign(adapter, {
    runPublicationStep: vi.fn(async (input: {
      step: string; storeId: string; platformStoreId: string;
      attemptId: string; revisionId: string; productCode?: string;
    }) => {
      steps.push(input.step);
      return {
        state: "verified" as const,
        verified: true as const,
        identity: {
          storeId: input.storeId,
          attemptId: input.attemptId,
          step: input.step,
          externalStoreId: input.storeId,
          platformStoreId: input.platformStoreId,
          targetId: "target-A",
          revisionId: input.revisionId,
          productCode: input.productCode ?? "",
        },
        ...(input.step === "editor_binding" ? {
          binding: {
            externalStoreId: input.storeId,
            platformStoreId: input.platformStoreId,
            targetId: "target-A",
            revisionId: input.revisionId,
            productCode: input.productCode ?? "",
          },
        } : {}),
      };
    }),
  });
  return { adapter, steps };
}

/** 商品池里的平台商品发布一次，返回这条店铺发布尝试。 */
export async function publishPlatformDraft(
  baseUrl: string,
  target: { storeId: string; platformProductId: string; revisionId: string },
  key: string,
): Promise<string> {
  const [item] = await publishPlatformDraftTo(
    baseUrl,
    { platformProductId: target.platformProductId, revisionId: target.revisionId },
    [target.storeId],
    key,
  );
  return item!.attemptId;
}

/** 同一个平台商品发布到多家店铺，返回逐店结果。 */
export async function publishPlatformDraftTo(
  baseUrl: string,
  target: { platformProductId: string; revisionId: string },
  storeIds: string[],
  key: string,
): Promise<Array<{ storeId: string; ok: boolean; attemptId: string; code?: string }>> {
  const response = await request(baseUrl, `/v1/platform-drafts/${target.platformProductId}/publish`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({ confirmed: true, revisionId: target.revisionId, storeIds }),
  });
  expect(response.status).toBe(202);
  const body = await response.json() as {
    items: Array<{ storeId: string; ok: boolean; attemptId?: string; code?: string }>;
  };
  return body.items.map((item) => ({
    storeId: item.storeId,
    ok: item.ok,
    attemptId: item.attemptId ?? "",
    ...(item.code ? { code: item.code } : {}),
  }));
}

/** 在同一个平台上再建一家已连接店铺，用来验证逐店隔离。 */
export async function addPlatformStore(
  baseUrl: string,
  key: string,
  platform = "aliexpress-global",
): Promise<string> {
  const store = await request(baseUrl, "/v1/target-stores", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": `store-${key}` },
    body: JSON.stringify({
      name: `store-${key}`,
      platform,
      // SHEIN 店铺必须带平台店铺 ID，否则创建会被拒绝。
      ...(platform === "shein-us-marketplace" ? { platformStoreId: `GS-${key}` } : {}),
    }),
  });
  const { storeId } = await store.json() as { storeId: string };
  await request(baseUrl, `/v1/target-stores/${storeId}/connect`, { method: "POST" });
  await request(baseUrl, `/v1/target-stores/${storeId}/rules`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ categoryId: "necklaces" }),
  });
  await request(baseUrl, `/v1/target-stores/${storeId}/defaults`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      shipFrom: "US", warehouse: "default", currency: "USD",
      logisticsTemplate: "standard", serviceTemplate: "standard",
    }),
  });
  return storeId;
}

export interface ReadyPlatformDraft {
  platformProductId: string;
  revisionId: string;
  title: string;
}

/**
 * 一次领取多份发布草稿并完善到可发布状态：批量预检和批量确认需要同一家店铺
 * 上的多份草稿，这跟 readyPlatformDraft 的单草稿场景不一样。
 */
export async function readyPlatformDrafts(
  baseUrl: string,
  platform: string,
  sourceProductIds: string[],
  key: string,
  overrides: { descriptions?: Record<string, string> } = {},
): Promise<ReadyPlatformDraft[]> {
  const claim = await request(baseUrl, "/v1/platform-drafts/claims", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": `batch-claim-${key}` },
    body: JSON.stringify({ sourceProductIds, platform }),
  });
  expect(claim.status).toBe(201);
  const items = (await claim.json() as {
    items: Array<{ draftId: string; content: { skus: Array<Record<string, unknown>> } }>;
  }).items;
  const drafts: ReadyPlatformDraft[] = [];
  for (const item of items) {
    const title = `Ready ${item.draftId.slice(0, 4)}`;
    const saved = await request(baseUrl, `/v1/platform-drafts/${item.draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: { value: title, source: "manual" },
        description: {
          value: overrides.descriptions?.[item.draftId] ?? "Ready description for this product.",
          source: "manual",
        },
        categoryId: "necklaces",
        dynamicFields: { brand: { value: "no-brand", source: "platform_rule" } },
        defaults: {
          shipFrom: "US", warehouse: "default", currency: "USD",
          logisticsTemplate: "standard", serviceTemplate: "standard",
        },
        skus: item.content.skus.map((sku) => ({
          ...sku, enabled: true, price: { amount: "19.99", currency: "USD", confirmed: true },
        })),
      }),
    });
    expect(saved.status).toBe(201);
    const { revisionId } = await saved.json() as { revisionId: string };
    drafts.push({ platformProductId: item.draftId, revisionId, title });
  }
  return drafts;
}
