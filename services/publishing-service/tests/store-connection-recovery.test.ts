import { afterEach, describe, expect, test, vi } from "vitest";
import type { PublishingPlatformAdapter } from "../src/publishing-browser.js";
import type {
  StoreConnectionRecoveryBoundary,
  StoreConnectionRecoveryView,
  StoreConnectionStateView,
} from "../src/store-service-client.js";
import {
  attempt,
  closePublicationFixtures,
  confirmDraft,
  createReadyDraft,
  readyDraft,
  request,
  startHarness,
} from "./support/publication-fixture.js";

afterEach(closePublicationFixtures);

describe("publication store connection recovery", () => {
  test("continues the same attempt after login long past the old wait window", async () => {
    const steps: string[] = [];
    const store = recoveryDouble("waiting_login");
    const clock = { current: new Date("2026-09-17T00:00:00.000Z") };
    const harness = await startHarness(stepAdapter(steps), {
      now: () => clock.current,
      storeService: store.boundary,
    });
    const { draftId } = await readyDraft(harness.baseUrl, "recovery");
    const attemptId = await confirmDraft(harness.baseUrl, draftId, "recovery");

    await harness.worker.runUntilIdle();
    // 浏览器步骤发现登录失效：任务停在等待连接，当前步骤已经停在失败的这一步。
    expect(await attempt(harness.baseUrl, attemptId)).toMatchObject({
      status: "awaiting_connection",
      executionState: "waiting_for_store_connection",
      currentStep: "basic_information",
      platformReason: "store_connection_needs_login",
    });
    const stalled = steps.length;

    // 运营人员花远超旧 120 秒预算的时间完成登录：任务保持等待，不再重复执行步骤。
    for (let cycle = 1; cycle <= 3; cycle += 1) {
      clock.current = new Date(clock.current.getTime() + 600_000);
      await harness.worker.runUntilIdle();
      expect(await attempt(harness.baseUrl, attemptId)).toMatchObject({
        status: "awaiting_connection",
        currentStep: "basic_information",
      });
    }
    expect(steps.length).toBe(stalled);

    // 登录成功后不需要第二次点击、不需要继续命令、也不需要重新发布。
    store.confirmConnected();
    clock.current = new Date(clock.current.getTime() + 600_000);
    // 只推进一个周期：先确认恢复把原任务放回队列，再让它从保留的步骤继续一步。
    expect(await harness.worker.runOnce()).toBe(true);

    // 原 attemptId 从保留的当前步骤继续，没有第二个发布尝试。
    expect(await attempt(harness.baseUrl, attemptId)).toMatchObject({
      status: "queued",
      currentStep: "attributes",
      platformReason: null,
      executionState: null,
    });
    expect(steps).toEqual(["editor_binding", "basic_information", "basic_information"]);

    const tasks = await publicationTasks(harness.baseUrl);
    expect(tasks).toHaveLength(1);
    const task = tasks[0] as PublicationTaskView;
    expect(task).toMatchObject({ attemptId, currentStep: "attributes", platformReason: null });
    // 已完成步骤的证据和草稿修订保持不变。
    expect(task.steps.slice(0, 3)).toMatchObject([
      { step: "editor_binding", status: "completed", completedAt: expect.any(String) },
      { step: "basic_information", status: "completed", completedAt: expect.any(String) },
      { step: "attributes", status: "current" },
    ]);
    expect(task.events.map((event) => event.action)).toContain("publication_store_connection_recovered");
    // 恢复由店铺服务的权威状态驱动，不是页面或第二次请求触发的。
    expect(store.boundary.readConnectionRecovery).toHaveBeenCalled();
    expect(store.boundary.startConnectionRecovery).not.toHaveBeenCalled();
  }, 30_000);

  test("keeps paused and cancelled tasks stopped when the store reconnects", async () => {
    const store = recoveryDouble("waiting_login");
    const clock = { current: new Date("2026-09-17T00:00:00.000Z") };
    const harness = await startHarness(stepAdapter([]), {
      now: () => clock.current,
      storeService: store.boundary,
    });
    const { storeId, draftId } = await readyDraft(harness.baseUrl, "control");
    const pausedDraft = await createReadyDraft(
      harness.baseUrl, storeId, "collected-product-control-b", "control-b",
    );
    const pausedAttempt = await confirmDraft(harness.baseUrl, draftId, "control");
    const cancelledAttempt = await confirmDraft(harness.baseUrl, pausedDraft, "control-b");

    await harness.worker.runUntilIdle();
    // 同店任务在等待连接时仍然按创建顺序各自停在原步骤。
    expect(await attempt(harness.baseUrl, pausedAttempt)).toMatchObject({ status: "awaiting_connection" });
    expect(await attempt(harness.baseUrl, cancelledAttempt)).toMatchObject({ status: "awaiting_connection" });

    for (const [attemptId, command] of [
      [pausedAttempt, "pause"],
      [cancelledAttempt, "cancel"],
    ] as const) {
      const response = await request(
        harness.baseUrl, `/v1/publication-tasks/${attemptId}/${command}`, { method: "POST" },
      );
      expect(response.status).toBe(200);
    }

    store.confirmConnected();
    clock.current = new Date(clock.current.getTime() + 600_000);
    await harness.worker.runUntilIdle();

    expect(await attempt(harness.baseUrl, pausedAttempt)).toMatchObject({
      status: "awaiting_connection",
    });
    expect(await publicationTask(harness.baseUrl, pausedAttempt)).toMatchObject({
      controlState: "paused",
      status: "awaiting_connection",
    });
    expect(await publicationTask(harness.baseUrl, cancelledAttempt)).toMatchObject({
      controlState: "cancelled",
      status: "cancelled",
    });
  }, 30_000);

  test("requeues the attempt even while a non-critical store call hangs", async () => {
    const steps: string[] = [];
    const store = recoveryDouble("none");
    const clock = { current: new Date("2026-09-17T00:00:00.000Z") };
    const harness = await startHarness(stepAdapter(steps), {
      now: () => clock.current,
      storeService: store.boundary,
    });
    const { draftId } = await readyDraft(harness.baseUrl, "hang");
    const attemptId = await confirmDraft(harness.baseUrl, draftId, "hang");

    await harness.worker.runUntilIdle();
    expect(await attempt(harness.baseUrl, attemptId)).toMatchObject({
      status: "awaiting_connection",
      platformReason: "store_connection_recovery_started",
    });

    // 店铺服务随后确认连接；发起恢复的调用仍然挂起，但任务必须回到队列。
    store.confirmConnected();
    clock.current = new Date(clock.current.getTime() + 600_000);
    expect(await harness.worker.runOnce()).toBe(true);
    expect(await attempt(harness.baseUrl, attemptId)).toMatchObject({
      status: "queued",
      platformReason: null,
    });
    expect(steps).toEqual(["editor_binding", "basic_information", "basic_information"]);
  }, 30_000);

  test.each([false, true])("syncs store availability before publication (OpenAPI %s)", async (openApiReady) => {
    const store = recoveryDouble("connected");
    const harness = await startHarness(stepAdapter([]), {
      storeService: store.boundary,
      httpStoreService: {
        ...store.boundary,
        ...(openApiReady ? { readConnectionRecovery: async () => ({
          connectionStatus: "needs_login", openApiReady, recovery: null,
        }) } : {}),
        createStore: async (_body, _idempotencyKey, storeId) => ({ storeId, idempotent: false }),
        deleteStore: async () => undefined,
        setConnectionStatus: async () => undefined,
      },
    });
    const created = await request(harness.baseUrl, "/v1/target-stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "new-shein-store" },
      body: JSON.stringify({
        name: "New SHEIN Store",
        platform: "shein-us-marketplace",
        platformStoreId: "GS-NEW-1",
      }),
    });
    expect(created.status).toBe(201);
    const { storeId } = await created.json() as { storeId: string };

    const listed = await request(harness.baseUrl, "/v1/target-stores");
    expect(listed.status).toBe(200);
    const stores = (await listed.json() as { items: Array<{ storeId: string; connectionStatus: string }> }).items;
    expect(stores.find((item) => item.storeId === storeId)?.connectionStatus).toBe("connected");
  });
});

/** 逐步推进的浏览器替身：basic_information 第一次返回连接失效，之后正常完成。 */
function stepAdapter(steps: string[]): PublishingPlatformAdapter {
  return {
    platform: "aliexpress-global",
    connect: vi.fn(async () => "connected" as const),
    readRules: vi.fn(async () => ({
      parserVersion: "fixture-1",
      categories: [{ id: "necklaces", label: "Necklaces" }],
      fields: [{ id: "brand", required: true, options: ["no-brand"] }],
      media: { minimumWidth: 1, minimumHeight: 1 },
    })),
    fillAndVerify: vi.fn(async () => ({ verified: true as const })),
    submit: vi.fn(async () => ({ state: "platform_processing" as const })),
    syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
    runPublicationStep: vi.fn(async (input: {
      step: string; storeId: string; attemptId: string; platformStoreId: string;
      revisionId: string; productCode: string;
    }) => {
      steps.push(input.step);
      if (input.step === "basic_information"
        && steps.filter((step) => step === "basic_information").length === 1) {
        return {
          state: "connection_required" as const,
          verified: false as const,
          reason: "store_connection_required",
        };
      }
      const identity = {
        storeId: input.storeId,
        attemptId: input.attemptId,
        step: input.step as never,
        externalStoreId: input.storeId,
        platformStoreId: input.platformStoreId,
        targetId: "target-A",
        revisionId: input.revisionId,
        productCode: input.productCode,
      };
      return {
        state: "verified" as const,
        verified: true as const,
        identity,
        ...(input.step === "editor_binding" ? {
          binding: {
            externalStoreId: input.storeId,
            platformStoreId: input.platformStoreId,
            targetId: "target-A",
            revisionId: input.revisionId,
            productCode: input.productCode,
          },
        } : {}),
      };
    }),
  };
}

/** 可控的店铺服务替身：恢复状态完全由测试推进。 */
function recoveryDouble(initial: "waiting_login" | "connected" | "none") {
  const storeId = "recovery-store";
  let status: "waiting_login" | "connected" | "none" = initial;
  const view = (): StoreConnectionRecoveryView => ({
    recoveryId: "recovery-1",
    storeId,
    status: status === "connected" ? "connected" : "waiting_login",
    detailCode: status === "connected" ? null : "store_connection_needs_login",
    attempts: 1,
    lastCheckedAt: "2026-09-17T00:00:00.000Z",
    nextCheckAt: null,
    createdAt: "2026-09-17T00:00:00.000Z",
    updatedAt: "2026-09-17T00:00:00.000Z",
    endedAt: status === "connected" ? "2026-09-17T00:00:00.000Z" : null,
    reused: false,
  });
  const boundary: StoreConnectionRecoveryBoundary & {
    startConnectionRecovery: ReturnType<typeof vi.fn>;
    readConnectionRecovery: ReturnType<typeof vi.fn>;
  } = {
    // 没有恢复记录时协调器会发起一次；这里让它永远挂起，验证非关键调用不阻塞恢复。
    startConnectionRecovery: vi.fn((): Promise<StoreConnectionRecoveryView> =>
      new Promise<never>(() => undefined)),
    readConnectionRecovery: vi.fn(async (): Promise<StoreConnectionStateView> => status === "none"
      ? { connectionStatus: "needs_login", recovery: null }
      : {
        connectionStatus: status === "connected" ? "connected" : "needs_login",
        recovery: view(),
      }),
  };
  return {
    boundary,
    confirmConnected: () => { status = "connected"; },
  };
}

async function publicationTasks(baseUrl: string) {
  const response = await request(baseUrl, "/v1/publication-tasks?limit=50");
  return (await response.json() as { items: PublicationTaskView[] }).items;
}

interface PublicationTaskView {
  attemptId: string;
  currentStep: string | null;
  platformReason: string | null;
  steps: Array<{ step: string; status: string; completedAt: string | null }>;
  events: Array<{ action: string }>;
}

async function publicationTask(baseUrl: string, attemptId: string) {
  const response = await request(baseUrl, `/v1/publication-tasks/${attemptId}`);
  expect(response.status).toBe(200);
  return await response.json() as Record<string, unknown>;
}
