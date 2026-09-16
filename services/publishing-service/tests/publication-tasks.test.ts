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

describe("publication task console", () => {
  test("lists a queued task with the product, platform and store an operator can recognize", async () => {
    const { adapter } = durableStepAdapter();
    const harness = await startHarness(adapter);
    const target = await readyPlatformDraft(harness.baseUrl, "console");
    const attemptId = await publishPlatformDraft(harness.baseUrl, target, "console-1");

    const response = await request(harness.baseUrl, "/v1/publication-tasks");
    expect(response.status).toBe(200);
    const body = await response.json() as { items: Array<Record<string, unknown>> };
    const task = body.items.find((item) => item.attemptId === attemptId);

    expect(task).toMatchObject({
      attemptId,
      draftId: target.platformProductId,
      storeId: target.storeId,
      productCode: "source-console",
      title: "Classic necklace",
      platform: "aliexpress-global",
      storeName: "store-console",
      group: "queued",
      status: "queued",
      controlState: "active",
      currentStep: null,
      nextStep: "editor_binding",
    });
    expect(task?.createdAt).toEqual(expect.any(String));
    expect(task?.updatedAt).toEqual(expect.any(String));
    // 可用动作由服务端给出，界面不再自己推断状态机。
    expect(task?.actions).toEqual(["pause", "cancel"]);
  });

  test("exposes the upload authorization challenge as the action an operator must take", async () => {
    const adapter = recordingAdapter();
    adapter.fillAndVerify = vi.fn(async () => ({
      verified: false as const,
      state: "authorization_required" as const,
      challenge: {
        challengeId: "challenge-1",
        kind: "local_file_upload" as const,
        message: "允许本次店铺会话上传商品图片",
        screenshotFilePath: "/tmp/challenge.png",
        expiresAt: "2099-09-09T12:10:00.000Z",
      },
    }));
    const harness = await startHarness(adapter);
    const target = await readyPlatformDraft(harness.baseUrl, "authorization");
    const attemptId = await publishPlatformDraft(harness.baseUrl, target, "authorization-1");
    await harness.worker.runOnce();

    expect(await request(harness.baseUrl, `/v1/publication-tasks/${attemptId}`)
      .then(async (response) => await response.json() as {
        status: string;
        actions: string[];
        authorizationChallenge: Record<string, unknown>;
      }))
      .toMatchObject({
        status: "awaiting_upload_authorization",
        actions: ["pause", "cancel"],
        authorizationChallenge: {
          challengeId: "challenge-1",
          message: "允许本次店铺会话上传商品图片",
          expiresAt: "2099-09-09T12:10:00.000Z",
          hasScreenshot: true,
        },
      });
  });

  test("offers no end action once the attempt already has a platform result", async () => {
    const harness = await startHarness(recordingAdapter());
    const target = await readyPlatformDraft(harness.baseUrl, "actions");
    const attemptId = await publishPlatformDraft(harness.baseUrl, target, "actions-1");
    await harness.worker.runUntilIdle();
    await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}/manual-result`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "platform_processing", platformProductId: "p-1" }),
    });

    const task = await request(harness.baseUrl, `/v1/publication-tasks/${attemptId}`)
      .then(async (response) => await response.json() as { status: string; actions: string[] });
    expect(task.status).toBe("platform_processing");
    expect(task.actions).toEqual(["pause"]);
  });

  test("shows completed steps with their times, the current step and the next step", async () => {
    const { adapter } = durableStepAdapter();
    const harness = await startHarness(adapter);
    const target = await readyPlatformDraft(harness.baseUrl, "progress");
    const attemptId = await publishPlatformDraft(harness.baseUrl, target, "progress-1");

    await harness.worker.runOnce();
    await harness.worker.runOnce();

    const task = await request(harness.baseUrl, `/v1/publication-tasks/${attemptId}`)
      .then(async (response) => await response.json() as {
        currentStep: string;
        nextStep: string;
        group: string;
        steps: Array<{ step: string; status: string; completedAt: string | null }>;
        events: Array<{ action: string; step: string | null; occurredAt: string }>;
      });

    expect(task.currentStep).toBe("attributes");
    expect(task.nextStep).toBe("variants");
    expect(task.steps.slice(0, 4)).toEqual([
      { step: "editor_binding", status: "completed", completedAt: expect.any(String) },
      { step: "basic_information", status: "completed", completedAt: expect.any(String) },
      { step: "attributes", status: "current", completedAt: null },
      { step: "variants", status: "upcoming", completedAt: null },
    ]);
    expect(task.events.filter((event) => event.action === "publication_step_completed"))
      .toEqual([
        expect.objectContaining({ step: "editor_binding", occurredAt: expect.any(String) }),
        expect.objectContaining({ step: "basic_information", occurredAt: expect.any(String) }),
      ]);
  });

  test("groups a task that is waiting for a human action as running, not queued", async () => {
    const { adapter } = durableStepAdapter();
    const harness = await startHarness(adapter);
    const target = await readyPlatformDraft(harness.baseUrl, "running");
    const attemptId = await publishPlatformDraft(harness.baseUrl, target, "running-1");

    await harness.worker.runUntilIdle();

    const response = await request(harness.baseUrl, "/v1/publication-tasks");
    const body = await response.json() as { items: Array<{ attemptId: string; group: string }> };
    expect(body.items.filter((item) => item.attemptId === attemptId))
      .toEqual([expect.objectContaining({ group: "running" })]);
    expect(await request(harness.baseUrl, `/v1/publication-tasks/${attemptId}`)
      .then(async (item) => await item.json() as { status: string; nextStep: string | null }))
      .toMatchObject({ status: "awaiting_manual_submit", nextStep: null });
  });

  test("drops a published task from the console and keeps the detail reachable by id", async () => {
    const adapter = recordingAdapter();
    adapter.syncStatus = async () => ({ state: "published" as const, platformProductId: "p-1" });
    const harness = await startHarness(adapter);
    const target = await readyPlatformDraft(harness.baseUrl, "finished");
    const attemptId = await publishPlatformDraft(harness.baseUrl, target, "finished-1");

    await harness.worker.runUntilIdle();
    await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}/manual-result`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "platform_processing", platformProductId: "p-1" }),
    });
    await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}/sync`, { method: "POST" });

    const listed = await request(harness.baseUrl, "/v1/publication-tasks")
      .then(async (response) => await response.json() as { items: Array<{ attemptId: string }> });
    expect(listed.items).toEqual([]);
    expect(await request(harness.baseUrl, `/v1/publication-tasks/${attemptId}`)
      .then(async (response) => await response.json() as { status: string }))
      .toMatchObject({ status: "published" });

    const missing = await request(harness.baseUrl, "/v1/publication-tasks/does-not-exist");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: "not_found" });
  });
});
