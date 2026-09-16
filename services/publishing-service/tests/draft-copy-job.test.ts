import { afterEach, describe, expect, test, vi } from "vitest";
import {
  closePublicationFixtures,
  recordingAdapter,
  request,
  startHarness,
} from "./support/publication-fixture.js";
import {
  DraftCopyAiError,
  type DraftCopyAiBoundary,
  type DraftCopyEvidence,
} from "../src/draft-copy-ai.js";

afterEach(closePublicationFixtures);

describe("platform draft copy generation", () => {
  test("claims the draft immediately and applies generated copy when the worker catches up", async () => {
    const calls: DraftCopyEvidence[] = [];
    const ai: DraftCopyAiBoundary = {
      generateCopy: vi.fn(async (evidence) => {
        calls.push(evidence);
        return {
          title: "Women Slip On Loafers With Soft Upper",
          description: "Easy slip-on loafers for daily wear.",
          provider: "commandcode",
          model: "commandcode/deepseek-v4.1-flash",
          promptVersion: "draft-copy-v1",
        };
      }),
    };
    const harness = await startHarness(recordingAdapter(), { draftCopyAi: ai });

    const draftId = await claimSheinDraft(harness.baseUrl, "copy-product-1", "copy-a");
    // 领取不等模型：返回时模型一次都没被调用。
    expect(calls).toHaveLength(0);
    expect(await draft(harness.baseUrl, draftId)).toMatchObject({
      copyGeneration: { status: "queued" },
    });
    // 生成中是可以看见的状态，但外部模型变慢不能挡住发布本身。
    expect((await draft(harness.baseUrl, draftId)).validationIssues).not.toContain("copy:ai-generating");

    await harness.worker.runUntilIdle();

    const generated = await draft(harness.baseUrl, draftId);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ platform: "shein-us-marketplace" });
    expect(generated.content.title).toEqual({
      value: "Women Slip On Loafers With Soft Upper",
      source: "ai_suggestion",
    });
    expect(generated.content.description.source).toBe("ai_suggestion");
    // 待确认的 AI 文案不能直接发布。
    expect(generated.validationIssues).toContain("copy:ai-pending");
    expect(generated.content.copyGeneration).toMatchObject({
      status: "pending_confirmation",
      provider: "commandcode",
      model: "commandcode/deepseek-v4.1-flash",
      promptVersion: "draft-copy-v1",
      baseRevisionId: expect.any(String),
    });

    const confirmed = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/copy/confirm`, {
      method: "POST",
    });
    expect(confirmed.status).toBe(200);
    const afterConfirm = await draft(harness.baseUrl, draftId);
    expect(afterConfirm.content.copyGeneration).toMatchObject({ status: "confirmed" });
    expect(afterConfirm.validationIssues).not.toContain("copy:ai-pending");
  });

  test("does not overwrite a title the operator edited while generation was running", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const ai: DraftCopyAiBoundary = {
      generateCopy: vi.fn(async () => {
        await gate;
        return {
          title: "Late AI Title",
          description: "Late AI description.",
          provider: "commandcode",
          model: "commandcode/deepseek-v4.1-flash",
          promptVersion: "draft-copy-v1",
        };
      }),
    };
    const harness = await startHarness(recordingAdapter(), { draftCopyAi: ai });
    const draftId = await claimSheinDraft(harness.baseUrl, "copy-product-2", "copy-b");

    const cycle = harness.worker.runOnce();
    await vi.waitFor(() => { expect(ai.generateCopy).toHaveBeenCalled(); });
    // 运营人员在等待期间自己改了标题。
    await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: { value: "Operator Title", source: "manual" },
        description: { value: "Operator description.", source: "manual" },
      }),
    });
    release();
    await cycle;

    const after = await draft(harness.baseUrl, draftId);
    expect(after.content.title).toEqual({ value: "Operator Title", source: "manual" });
    expect(after.content.description.source).toBe("manual");
    expect(after.copyGeneration).toMatchObject({ status: "stale", reason: "draft_revision_changed" });
  });

  test("keeps a failed generation visible, editable and retryable", async () => {
    const ai: DraftCopyAiBoundary = {
      generateCopy: vi.fn(async () => {
        throw new DraftCopyAiError("The draft copy provider rejected the request with 401.", false, "provider_unauthorized");
      }),
    };
    const harness = await startHarness(recordingAdapter(), { draftCopyAi: ai });
    const draftId = await claimSheinDraft(harness.baseUrl, "copy-product-3", "copy-c");

    await harness.worker.runUntilIdle();

    const failed = await draft(harness.baseUrl, draftId);
    expect(failed.copyGeneration).toMatchObject({ status: "failed", reason: "provider_unauthorized" });
    // 失败不回滚草稿，也不阻断发布：运营人员仍然可以自己写。
    expect(failed.content.title.source).toBe("collected_product");
    expect(failed.validationIssues).not.toContain("copy:ai-failed");

    const retry = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/copy/regenerate`, {
      method: "POST",
    });
    expect(retry.status).toBe(202);
    expect((await draft(harness.baseUrl, draftId)).copyGeneration).toMatchObject({ status: "queued" });
  });

  test("leaves drafts on other platforms alone", async () => {
    const ai: DraftCopyAiBoundary = { generateCopy: vi.fn(async () => {
      throw new Error("should not be called");
    }) };
    const harness = await startHarness(recordingAdapter(), { draftCopyAi: ai });
    const claim = await request(harness.baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "copy-other-platform" },
      body: JSON.stringify({ sourceProductIds: ["copy-product-4"], platform: "aliexpress-global" }),
    });
    const draftId = (await claim.json() as { items: Array<{ draftId: string }> }).items[0]!.draftId;

    await harness.worker.runUntilIdle();

    const listed = await draft(harness.baseUrl, draftId);
    expect(listed.copyGeneration).toBeUndefined();
    expect(ai.generateCopy).not.toHaveBeenCalled();
  });

  test("records a visible failure instead of blocking the claim when no provider is configured", async () => {
    const harness = await startHarness(recordingAdapter());
    const draftId = await claimSheinDraft(harness.baseUrl, "copy-product-5", "copy-d");

    await harness.worker.runUntilIdle();

    const listed = await draft(harness.baseUrl, draftId);
    expect(listed.copyGeneration).toMatchObject({
      status: "failed",
      reason: "draft_copy_ai_unavailable",
    });
  });

  test("requeues a job left running by a worker that went away", async () => {
    // 服务端用真实时钟排队作业；工人时钟稍微靠后一点，作业才算已经到期。
    let clock = new Date(Date.now() + 1_000);
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let calls = 0;
    const ai: DraftCopyAiBoundary = {
      generateCopy: vi.fn(async () => {
        calls += 1;
        if (calls === 1) await gate;
        return {
          title: "Recovered Title",
          description: "Recovered description.",
          provider: "commandcode",
          model: "commandcode/deepseek-v4.1-flash",
          promptVersion: "draft-copy-v1",
        };
      }),
    };
    const harness = await startHarness(recordingAdapter(), { draftCopyAi: ai, now: () => clock });
    const draftId = await claimSheinDraft(harness.baseUrl, "copy-product-6", "copy-e");

    // 第一个 worker 领取后“消失”：作业停在 running，没有任何进程会推进它。
    const abandoned = harness.worker.runOnce();
    await vi.waitFor(() => { expect(calls).toBe(1); });

    clock = new Date(clock.getTime() + 11 * 60_000);
    const replacement = harness.startWorker();
    await replacement.runOnce();

    const recovered = await draft(harness.baseUrl, draftId);
    expect(recovered.content.title).toMatchObject({ value: "Recovered Title", source: "ai_suggestion" });
    expect(recovered.copyGeneration).toMatchObject({ status: "pending_confirmation" });

    releaseFirst();
    await abandoned;
  });
});

async function claimSheinDraft(baseUrl: string, sourceProductId: string, key: string): Promise<string> {
  const claim = await request(baseUrl, "/v1/platform-drafts/claims", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({ sourceProductIds: [sourceProductId], platform: "shein-us-marketplace" }),
  });
  expect(claim.status).toBe(201);
  return (await claim.json() as { items: Array<{ draftId: string }> }).items[0]!.draftId;
}

async function draft(baseUrl: string, draftId: string) {
  const response = await request(baseUrl, `/v1/platform-drafts/${draftId}`);
  expect(response.status).toBe(200);
  return await response.json() as {
    validationIssues: string[];
    copyGeneration?: { status: string; reason?: string };
    content: {
      title: { value: string; source: string };
      description: { value: string; source: string };
      copyGeneration?: { status: string; provider?: string; model?: string; promptVersion?: string; baseRevisionId?: string };
    };
  };
}
