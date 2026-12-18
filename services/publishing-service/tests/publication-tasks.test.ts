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
  test("按图片持久化进度，失败保留、重试续传，移除不删除历史", async () => {
    const { adapter } = durableStepAdapter();
    const original = adapter.runPublicationStep!;
    let calls = 0;
    const receipts = { image: "https://example.test/receipt" };
    adapter.runPublicationStep = async (input) => {
      const result = await original(input);
      if (result.binding) result.binding = { ...result.binding, externalStoreId: "openapi", targetId: "openapi:shop" };
      if (input.step !== "media_upload") return result;
      calls++;
      expect(input.mediaReceipts).toEqual(calls === 1 ? {} : receipts);
      const mediaUpload = { total: 2, completed: 1, current: "细节图 第 2/2 张", receipts };
      if (calls === 1) return { state: "progressed", verified: false, mediaUpload };
      return { state: "mismatch", verified: false, mismatches: ["图片不合规"], mediaUpload };
    };
    const harness = await startHarness(adapter);
    const target = await readyPlatformDraft(harness.baseUrl, "upload");
    const attemptId = await publishPlatformDraft(harness.baseUrl, target, "upload-test");
    const path = `/v1/publication-tasks/${attemptId}`;
    const command = (action: string) => request(harness.baseUrl, path + "/" + action, { method: "POST" });
    await harness.worker.runUntilIdle();
    const body = await (await request(harness.baseUrl, "/v1/publication-tasks")).json();
    expect(body).toMatchObject({ items: [{
      attemptId, group: "failed", canRetryUpload: true, currentStep: "media_upload",
      mediaUpload: { completed: 1, total: 2 }, platformReason: "图片不合规",
    }] });
    expect(JSON.stringify(body)).not.toContain("https://example.test/receipt");
    const management = async (query: string) => (await request(harness.baseUrl, "/v1/publication-tasks?" + query)).json();
    expect(await management("view=products&tab=attention")).toMatchObject({
      total: 1, items: [{ attemptId, attention: true, history: { historyId: attemptId } }],
    });
    expect((await command("retry-upload")).status).toBe(200);
    expect((await command("retry-upload")).status).toBe(409);
    expect((await command("dismiss")).status).toBe(409);
    await harness.worker.runUntilIdle();
    expect(calls).toBe(3);
    expect((await command("dismiss")).status).toBe(200);
    expect(await management("view=products")).toMatchObject({ total: 0, items: [] });
    expect(await management("view=records&range=archived&attemptId=" + attemptId)).toMatchObject({
      total: 1, selected: { attemptId, archived: true }, counts: { attention: 0 }, timeline: [{ id: attemptId }],
    });
    expect(await (await request(harness.baseUrl, "/v1/publication-tasks")).json()).toEqual({ items: [] });
    expect((await request(harness.baseUrl, path)).status).toBe(200);
  });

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
    for (let index = 0; index < 2; index++) {
      const sync = await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}/sync`, { method: "POST" });
      expect(sync.status).toBe(200);
    }
    const detail = await request(harness.baseUrl, `/v1/publication-tasks/${attemptId}`);
    expect(await detail.json()).toMatchObject({ events: expect.arrayContaining([
      expect.objectContaining({ action: "manual_result_recorded", status: "platform_processing" }),
      expect.objectContaining({ action: "publication_status_synced", status: "not_found", count: 2 }),
    ]) });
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
