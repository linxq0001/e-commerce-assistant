import { afterEach, describe, expect, test, vi } from "vitest";
import {
  closePublicationFixtures,
  recordingAdapter,
  request,
  startHarness,
} from "./support/publication-fixture.js";
import { createPublishingWorker } from "../src/worker-runtime.js";
import type { DraftCopyVisionBoundary } from "../src/draft-copy-vision.js";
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
          searchKeywords: ["women slip on loafers", "soft upper casual shoes"],
          provider: "commandcode",
          model: "commandcode/deepseek-v4.1-flash",
          promptVersion: "draft-copy-v4",
        };
      }),
    };
    const vision: DraftCopyVisionBoundary = {
      extractStyleTags: vi.fn(async () => ({
        briefVersion: "visual-brief-v2" as const,
        productPositioning: "minimalist square-toe buckle loafers",
        tags: ["square toe", "metal buckle"],
        silhouetteAndDetails: ["block heel", "metal strap accent"],
        wearingOccasions: ["office wear", "casual weekend"],
        misleadingSourceTerms: ["2026新款"],
        extractedAt: "2026-12-08T10:00:00.000Z",
        model: "Qwen/Qwen3-VL-8B-Instruct",
      })),
    };
    const harness = await startHarness(recordingAdapter(), {
      draftCopyAi: ai,
      draftCopyVision: vision,
      withCollectionService: true,
    });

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
    expect(calls[0]).toMatchObject({
      platform: "shein-us-marketplace",
      visualTags: ["square toe", "metal buckle"],
      visualBrief: {
        productPositioning: "minimalist square-toe buckle loafers",
        misleadingSourceTerms: ["2026新款"],
      },
    });
    expect(generated.content.title).toEqual({
      value: "Women Slip On Loafers With Soft Upper",
      source: "ai_suggestion",
    });
    expect(generated.content.description.source).toBe("ai_suggestion");
    expect(generated.content.searchKeywords).toEqual({
      value: ["women slip on loafers", "soft upper casual shoes"],
      source: "ai_suggestion",
    });
    expect(generated.content.visualStyleTags).toEqual({
      briefVersion: "visual-brief-v2",
      productPositioning: "minimalist square-toe buckle loafers",
      tags: ["square toe", "metal buckle"],
      silhouetteAndDetails: ["block heel", "metal strap accent"],
      wearingOccasions: ["office wear", "casual weekend"],
      misleadingSourceTerms: ["2026新款"],
      extractedAt: "2026-12-08T10:00:00.000Z",
      model: "Qwen/Qwen3-VL-8B-Instruct",
    });
    expect(generated.validationIssues).not.toContain("copy:ai-pending");
    expect(generated.content.copyGeneration).toMatchObject({
      status: "auto_confirmed",
      provider: "commandcode",
      model: "commandcode/deepseek-v4.1-flash",
      promptVersion: "draft-copy-v4",
      baseRevisionId: expect.any(String),
    });

    const confirmed = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/copy/adopt-all`, {
      method: "POST",
    });
    expect(confirmed.status).toBe(200);
    const afterConfirm = await draft(harness.baseUrl, draftId);
    expect(afterConfirm.content.copyGeneration).toMatchObject({ status: "manual_confirmed" });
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
          searchKeywords: ["late keyword"],
          provider: "commandcode",
          model: "commandcode/deepseek-v4.1-flash",
          promptVersion: "draft-copy-v4",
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

    const retries = await Promise.all([1, 2].map(() =>
      request(harness.baseUrl, `/v1/platform-drafts/${draftId}/copy/regenerate`, { method: "POST" }),
    ));
    expect(retries.map((retry) => retry.status)).toEqual([202, 202]);
    const [first, second] = await Promise.all(retries.map((retry) => retry.json() as Promise<{ jobId: string }>));
    expect(first?.jobId).toBeTruthy();
    expect(second?.jobId).toBe(first?.jobId);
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
          searchKeywords: ["recovered keyword"],
          provider: "commandcode",
          model: "commandcode/deepseek-v4.1-flash",
          promptVersion: "draft-copy-v4",
        };
      }),
    };
    const harness = await startHarness(recordingAdapter(), { draftCopyAi: ai, now: () => clock });
    const draftId = await claimSheinDraft(harness.baseUrl, "copy-product-6", "copy-e");

    // 第一个 worker 领取后“消失”：作业停在 running，没有任何进程会推进它。
    const abandoned = harness.worker.runOnce();
    await vi.waitFor(() => { expect(calls).toBe(1); });

    clock = new Date(clock.getTime() + 11 * 60_000);
    const replacement = await harness.startWorker();
    await replacement.runOnce();

    const recovered = await draft(harness.baseUrl, draftId);
    expect(recovered.content.title).toMatchObject({ value: "Recovered Title", source: "ai_suggestion" });
    expect(recovered.copyGeneration).toMatchObject({ status: "auto_confirmed" });

    releaseFirst();
    await abandoned;
  });

  test("preserves ai_suggestion when unchanged and clears pending_confirmation once manually rewritten", async () => {
    const ai: DraftCopyAiBoundary = {
      generateCopy: vi.fn(async () => ({
        title: "AI Generated Title",
        description: "AI generated description.",
        searchKeywords: ["ai keyword 1", "ai keyword 2"],
        provider: "commandcode",
        model: "commandcode/deepseek-v4.1-flash",
        promptVersion: "draft-copy-v4",
      })),
    };
    const harness = await startHarness(recordingAdapter(), { draftCopyAi: ai });
    const draftId = await claimSheinDraft(harness.baseUrl, "copy-product-manual-rewrite", "copy-rewrite");
    await harness.worker.runUntilIdle();

    const unchanged = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: { value: "AI Generated Title" },
        description: { value: "AI generated description." },
        categoryId: "1881",
      }),
    });
    expect(unchanged.status).toBe(201);
    const unchangedDraft = await draft(harness.baseUrl, draftId);
    expect(unchangedDraft.content.title.source).toBe("ai_suggestion");
    expect(unchangedDraft.validationIssues).not.toContain("copy:ai-pending");

    const rewritten = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: { value: "Merchant Custom Title" },
        description: { value: "Merchant custom description." },
        categoryId: "1881",
      }),
    });
    expect(rewritten.status).toBe(201);
    const rewrittenDraft = await draft(harness.baseUrl, draftId);
    expect(rewrittenDraft.content.title.source).toBe("manual");
    expect(rewrittenDraft.copyGeneration?.status).toBe("manual_confirmed");
    expect(rewrittenDraft.validationIssues).not.toContain("copy:ai-pending");

    // 人工改写后点击「重新生成标题和描述」，仍然允许生成新的 AI 候选。
    const regenerate = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/copy/regenerate`, {
      method: "POST",
    });
    expect(regenerate.status).toBe(202);
    await harness.worker.runUntilIdle();
    const regenerated = await draft(harness.baseUrl, draftId);
    expect(regenerated.content.title).toEqual({ value: "AI Generated Title", source: "ai_suggestion" });
    expect(regenerated.content.description.source).toBe("ai_suggestion");
    expect(regenerated.copyGeneration?.status).toBe("auto_confirmed");
  });

  test("applies generated copy when only categoryId or non-copy fields changed in the meantime", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const ai: DraftCopyAiBoundary = {
      generateCopy: vi.fn(async () => {
        await gate;
        return {
          title: "Women Casual Loafers Comfortable",
          description: "Comfortable casual loafers with soft lining.",
          searchKeywords: ["women casual loafers", "comfortable loafers"],
          provider: "zhipu",
          model: "glm-4.6v-flash",
          promptVersion: "draft-copy-v4",
        };
      }),
    };
    const harness = await startHarness(recordingAdapter(), { draftCopyAi: ai });
    const draftId = await claimSheinDraft(harness.baseUrl, "copy-product-non-copy-revision", "copy-non-copy");

    const cycle = harness.worker.runOnce();
    await vi.waitFor(() => { expect(ai.generateCopy).toHaveBeenCalled(); });
    // 类目识别或人工先完善类目，不应阻断正在生成的英文文案落库。
    const savedCategory = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "1881" }),
    });
    expect(savedCategory.status).toBe(201);
    release();
    await cycle;

    const after = await draft(harness.baseUrl, draftId);
    expect(after.content.title).toEqual({ value: "Women Casual Loafers Comfortable", source: "ai_suggestion" });
    expect(after.content.description).toEqual({ value: "Comfortable casual loafers with soft lining.", source: "ai_suggestion" });
    expect(after.copyGeneration).toMatchObject({ status: "auto_confirmed" });
  });

  test("backfills SHEIN drafts that failed with draft_copy_ai_unavailable once AI becomes available", async () => {
    const firstHarness = await startHarness(recordingAdapter());
    const draftId = await claimSheinDraft(firstHarness.baseUrl, "copy-product-backfill", "copy-backfill");
    await firstHarness.worker.runUntilIdle();
    expect((await draft(firstHarness.baseUrl, draftId)).copyGeneration).toMatchObject({
      status: "failed",
      reason: "draft_copy_ai_unavailable",
    });

    const ai: DraftCopyAiBoundary = {
      generateCopy: vi.fn(async () => ({
        title: "Backfilled English Title",
        description: "Backfilled English description.",
        searchKeywords: ["backfilled keyword"],
        provider: "zhipu",
        model: "glm-4.6v-flash",
        promptVersion: "draft-copy-v4",
      })),
    };
    const recoveryWorker = await createPublishingWorker({
      dataDir: firstHarness.dataDir,
      adapters: {
        "aliexpress-global": recordingAdapter(),
        "shein-us-marketplace": { ...recordingAdapter(), platform: "shein-us-marketplace" },
      },
      draftCopyAi: ai,
    });
    try {
      await recoveryWorker.runUntilIdle();
    } finally {
      await recoveryWorker.close();
    }

    const backfilled = await draft(firstHarness.baseUrl, draftId);
    expect(backfilled.content.title).toEqual({ value: "Backfilled English Title", source: "ai_suggestion" });
    expect(backfilled.content.description).toEqual({ value: "Backfilled English description.", source: "ai_suggestion" });
    expect(backfilled.copyGeneration).toMatchObject({ status: "auto_confirmed" });
  });

  test("filters wholesale shipping, origin, model code, and generic other attributes from copy evidence", async () => {
    const observedParameters: Array<Array<{ name: string; value: string }>> = [];
    const harness = await startHarness(recordingAdapter(), {
      withCollectionService: true,
      draftCopyAi: {
        generateCopy: vi.fn(async (evidence) => {
          observedParameters.push(evidence.sourceParameters);
          return {
            title: "Women's Fluffy Home Slippers Open Toe Soft Non-Slip Indoor Outdoor Beach Slides Plus Size",
            description: "Design Highlights:\nSoft plush upper.\nOccasion & Styling:\nIndoor and outdoor.\nFit & Confirmed Specs:\nEVA outsole.",
            searchKeywords: ["fluffy slippers", "home slides", "non slip sandals"],
            provider: "zhipu",
            model: "glm-4.7-flash",
            promptVersion: "draft-copy-v4",
          };
        }),
      },
    });

    await claimSheinDraft(harness.baseUrl, "1688-slipper-copy-product", "claim-slipper-copy-filter");
    await harness.worker.runUntilIdle();

    expect(observedParameters).toEqual([[
      { name: "鞋面材质", value: "毛绒" },
      { name: "拖鞋种类", value: "套趾拖鞋" },
    ]]);
  });

  test("refreshes a v2 visual brief and forwards the new evidence-based occasion when regenerating copy", async () => {
    const extractStyleTags = vi.fn()
      .mockResolvedValueOnce({
        briefVersion: "visual-brief-v2" as const,
        tags: ["open toe"],
        wearingOccasions: ["indoor lounging"],
        extractedAt: "2026-12-08T10:00:00.000Z",
        model: "Qwen/Qwen3-VL-8B-Instruct",
      })
      .mockResolvedValueOnce({
        briefVersion: "visual-brief-v3" as const,
        productPositioning: "fluffy open-toe plush house slides",
        tags: ["open toe", "plush upper"],
        silhouetteAndDetails: ["wide plush strap", "flat sole"],
        wearingOccasions: ["indoor lounging"],
        occasionSuggestion: "Wear these slides while lounging indoors.",
        misleadingSourceTerms: ["2026新款"],
        extractedAt: "2026-12-08T10:05:00.000Z",
        model: "Qwen/Qwen3-VL-8B-Instruct",
      });
    const observedBriefs: unknown[] = [];
    const harness = await startHarness(recordingAdapter(), {
      withCollectionService: true,
      draftCopyVision: { extractStyleTags },
      draftCopyAi: {
        generateCopy: vi.fn(async (evidence) => {
          observedBriefs.push(evidence.visualBrief ?? null);
          return {
            title: "Women's Fluffy Open-Toe House Slippers, Cozy Faux Fur Indoor Outdoor Slides",
            description: "Slip into cloud-like warmth.\n• Plush open-toe strap\n• Non-slip sole",
            searchKeywords: ["fluffy house slippers", "open toe slides"],
            provider: "commandcode",
            model: "commandcode/deepseek-v4.1-flash",
            promptVersion: "draft-copy-v4",
          };
        }),
      },
    });

    const draftId = await claimSheinDraft(harness.baseUrl, "copy-product-visual-upgrade", "claim-visual-upgrade");
    await harness.worker.runUntilIdle();
    expect(extractStyleTags).toHaveBeenCalledTimes(1);
    expect(observedBriefs[0]).toEqual({ wearingOccasions: ["indoor lounging"] });

    const regenerate = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/copy/regenerate`, {
      method: "POST",
    });
    expect(regenerate.status).toBe(202);
    await harness.worker.runUntilIdle();

    expect(extractStyleTags).toHaveBeenCalledTimes(2);
    expect(observedBriefs[1]).toEqual({
      productPositioning: "fluffy open-toe plush house slides",
      silhouetteAndDetails: ["wide plush strap", "flat sole"],
      wearingOccasions: ["indoor lounging"],
      occasionSuggestion: "Wear these slides while lounging indoors.",
      misleadingSourceTerms: ["2026新款"],
    });
    const refreshed = await draft(harness.baseUrl, draftId);
    expect(refreshed.content.visualStyleTags).toMatchObject({
      briefVersion: "visual-brief-v3",
      occasionSuggestion: "Wear these slides while lounging indoors.",
      productPositioning: "fluffy open-toe plush house slides",
    });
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
      searchKeywords?: { value: string[]; source: string };
      visualStyleTags?: {
        briefVersion?: string;
        productPositioning?: string;
        tags: string[];
        extractedAt: string;
        model: string;
      };
      copyGeneration?: { status: string; provider?: string; model?: string; promptVersion?: string; baseRevisionId?: string };
    };
  };
}
