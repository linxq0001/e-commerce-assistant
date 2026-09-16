import { afterEach, describe, expect, test, vi } from "vitest";
import {
  closePublicationFixtures,
  durableStepAdapter,
  publishPlatformDraft,
  recordingAdapter,
  readyPlatformDraft,
  request,
  startHarness,
} from "./support/publication-fixture.js";

afterEach(closePublicationFixtures);

describe("publication task control", () => {
  test("pauses a queued task immediately and resumes it from the persisted step", async () => {
    const { adapter, steps } = durableStepAdapter();
    const harness = await startHarness(adapter);
    const target = await readyPlatformDraft(harness.baseUrl, "pause-queued");
    const attemptId = await publishPlatformDraft(harness.baseUrl, target, "pause-queued-1");
    await harness.worker.runOnce();
    expect(steps).toEqual(["editor_binding"]);

    const paused = await control(harness.baseUrl, attemptId, "pause");
    expect(paused).toMatchObject({ controlState: "paused", group: "paused", status: "queued" });
    expect(paused.steps[0]).toMatchObject({ step: "editor_binding", status: "completed" });

    await harness.worker.runUntilIdle();
    expect(steps).toEqual(["editor_binding"]);

    const resumed = await control(harness.baseUrl, attemptId, "resume");
    expect(resumed).toMatchObject({ controlState: "active", group: "queued" });

    await harness.worker.runOnce();
    // 继续只从持久化的当前步骤恢复，已经完成的步骤不会重跑。
    expect(steps).toEqual(["editor_binding", "basic_information"]);
  });

  test("finishes the atomic step before a running task stops as cancelled", async () => {
    const { adapter, steps } = durableStepAdapter();
    const baseStep = adapter.runPublicationStep!;
    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => { signalStarted = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    adapter.runPublicationStep = vi.fn(async (input: Parameters<typeof baseStep>[0]) => {
      if (input.step === "basic_information") {
        signalStarted();
        await gate;
      }
      return await baseStep(input);
    });
    const harness = await startHarness(adapter);
    const target = await readyPlatformDraft(harness.baseUrl, "cancel-running");
    const attemptId = await publishPlatformDraft(harness.baseUrl, target, "cancel-running-1");
    await harness.worker.runOnce();

    const cycle = harness.worker.runOnce();
    await started;
    expect(await control(harness.baseUrl, attemptId, "cancel"))
      .toMatchObject({ controlState: "cancel_requested" });

    release();
    await cycle;
    const cancelled = await task(harness.baseUrl, attemptId);
    expect(cancelled).toMatchObject({ status: "cancelled", controlState: "cancelled" });
    // 结束是协作式的：当前原子步骤照常留证，只是不再领取下一步。
    expect(cancelled.steps.map((step) => [step.step, step.status])).toEqual([
      ["editor_binding", "completed"],
      ["basic_information", "completed"],
      ["attributes", "upcoming"],
      ["variants", "upcoming"],
      ["sales_package_data", "upcoming"],
      ["media_upload", "upcoming"],
      ["sku_verification", "upcoming"],
      ["manual_review", "upcoming"],
      ["status_sync", "upcoming"],
    ]);

    await harness.worker.runUntilIdle();
    expect(steps).toEqual(["editor_binding", "basic_information"]);
  });

  test("refuses to cancel a task that already has a platform result", async () => {
    const harness = await startHarness(recordingAdapter());
    const target = await readyPlatformDraft(harness.baseUrl, "cancel-blocked");
    const attemptId = await publishPlatformDraft(harness.baseUrl, target, "cancel-blocked-1");
    await harness.worker.runUntilIdle();
    await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}/manual-result`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "platform_processing", platformProductId: "p-1" }),
    });

    const refused = await request(harness.baseUrl, `/v1/publication-tasks/${attemptId}/cancel`, {
      method: "POST",
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "publication_result_already_recorded" });
    expect(await task(harness.baseUrl, attemptId)).toMatchObject({
      status: "platform_processing",
      controlState: "active",
    });
  });

  test("repeats pause, resume and cancel idempotently", async () => {
    const { adapter } = durableStepAdapter();
    const harness = await startHarness(adapter);
    const target = await readyPlatformDraft(harness.baseUrl, "idempotent");
    const attemptId = await publishPlatformDraft(harness.baseUrl, target, "idempotent-1");

    expect(await control(harness.baseUrl, attemptId, "pause")).toMatchObject({ controlState: "paused" });
    expect(await control(harness.baseUrl, attemptId, "pause")).toMatchObject({ controlState: "paused" });
    expect(await control(harness.baseUrl, attemptId, "resume")).toMatchObject({ controlState: "active" });
    expect(await control(harness.baseUrl, attemptId, "resume")).toMatchObject({ controlState: "active" });
    expect(await control(harness.baseUrl, attemptId, "cancel")).toMatchObject({ controlState: "cancelled" });
    expect(await control(harness.baseUrl, attemptId, "cancel")).toMatchObject({ controlState: "cancelled" });
  });

  test("only resumes a paused task instead of undoing a pending command", async () => {
    const { adapter } = durableStepAdapter();
    const baseStep = adapter.runPublicationStep!;
    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => { signalStarted = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    adapter.runPublicationStep = vi.fn(async (input: Parameters<typeof baseStep>[0]) => {
      if (input.step === "basic_information") {
        signalStarted();
        await gate;
      }
      return await baseStep(input);
    });
    const harness = await startHarness(adapter);
    const target = await readyPlatformDraft(harness.baseUrl, "resume-guard");
    const attemptId = await publishPlatformDraft(harness.baseUrl, target, "resume-guard-1");
    await harness.worker.runOnce();

    const cycle = harness.worker.runOnce();
    await started;
    expect(await control(harness.baseUrl, attemptId, "pause")).toMatchObject({ controlState: "pause_requested" });
    // 暂停请求还没收敛时不能靠“继续”静默撤销它。
    const refused = await request(harness.baseUrl, `/v1/publication-tasks/${attemptId}/resume`, { method: "POST" });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "publication_not_paused" });

    release();
    await cycle;
    expect(await task(harness.baseUrl, attemptId)).toMatchObject({ controlState: "paused" });
    expect(await control(harness.baseUrl, attemptId, "resume")).toMatchObject({ controlState: "active" });
  });

  test("refuses to resume a task that is already ending", async () => {
    const { adapter } = durableStepAdapter();
    const baseStep = adapter.runPublicationStep!;
    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => { signalStarted = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    adapter.runPublicationStep = vi.fn(async (input: Parameters<typeof baseStep>[0]) => {
      if (input.step === "basic_information") {
        signalStarted();
        await gate;
      }
      return await baseStep(input);
    });
    const harness = await startHarness(adapter);
    const target = await readyPlatformDraft(harness.baseUrl, "cancel-guard");
    const attemptId = await publishPlatformDraft(harness.baseUrl, target, "cancel-guard-1");
    await harness.worker.runOnce();

    const cycle = harness.worker.runOnce();
    await started;
    await control(harness.baseUrl, attemptId, "cancel");
    const refused = await request(harness.baseUrl, `/v1/publication-tasks/${attemptId}/resume`, { method: "POST" });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "publication_cancel_in_progress" });

    release();
    await cycle;
    expect(await task(harness.baseUrl, attemptId)).toMatchObject({ status: "cancelled" });
  });

  test("keeps publishing to other stores while one store is paused", async () => {
    const { adapter, steps } = durableStepAdapter();
    const harness = await startHarness(adapter);
    const paused = await readyPlatformDraft(harness.baseUrl, "lane-a");
    const other = await readyPlatformDraft(harness.baseUrl, "lane-b");
    const pausedAttempt = await publishPlatformDraft(harness.baseUrl, paused, "lane-a-1");
    const otherAttempt = await publishPlatformDraft(harness.baseUrl, other, "lane-b-1");

    await control(harness.baseUrl, pausedAttempt, "pause");
    await harness.worker.runUntilIdle();

    expect(await task(harness.baseUrl, otherAttempt)).toMatchObject({ status: "awaiting_manual_submit" });
    expect(await task(harness.baseUrl, pausedAttempt)).toMatchObject({ status: "queued", controlState: "paused" });
    expect(steps).toEqual([
      "editor_binding", "basic_information", "attributes", "variants",
      "sales_package_data", "media_upload", "sku_verification", "manual_review",
    ]);
  });
});

async function control(baseUrl: string, attemptId: string, action: "pause" | "resume" | "cancel") {
  const response = await request(baseUrl, `/v1/publication-tasks/${attemptId}/${action}`, { method: "POST" });
  expect(response.status).toBe(200);
  return await response.json() as Awaited<ReturnType<typeof task>>;
}

async function task(baseUrl: string, attemptId: string) {
  const response = await request(baseUrl, `/v1/publication-tasks/${attemptId}`);
  expect(response.status).toBe(200);
  return await response.json() as {
    status: string;
    controlState: string;
    group: string;
    steps: Array<{ step: string; status: string; completedAt: string | null }>;
  };
}
