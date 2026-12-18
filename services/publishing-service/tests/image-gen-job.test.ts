import sharp from "sharp";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  closePublicationFixtures,
  recordingAdapter,
  request,
  startHarness,
} from "./support/publication-fixture.js";
import { ImageGenAiError, type ImageGenAiBoundary } from "../src/image-gen-ai.js";

afterEach(closePublicationFixtures);

describe("platform draft AI image generation job", () => {
  test("queues on-demand AI image generation, serves candidate preview, and applies to square and detail slots", async () => {
    const pngBytes = await sharp({ create: { width: 512, height: 512, channels: 3, background: "#f5f5f5" } })
      .png()
      .toBuffer();
    const imageGenAi: ImageGenAiBoundary = {
      generateImage: vi.fn(async () => ({
        bytes: new Uint8Array(pngBytes),
        mimeType: "image/png" as const,
        provider: "openai-compatible",
        model: "gpt-image-1",
        promptVersion: "image-gen-v1",
      })),
    };
    const harness = await startHarness(recordingAdapter(), { imageGenAi });
    const claim = await request(harness.baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "img-claim-1" },
      body: JSON.stringify({ sourceProductIds: ["img-prod-1"], platform: "shein-us-marketplace" }),
    });
    expect(claim.status).toBe(201);
    const { draftId, revisionId: initialRevisionId } = (await claim.json() as {
      items: Array<{ draftId: string; revisionId: string }>;
    }).items[0]!;

    // 认领时不会自动触发 AI 生图。
    expect(imageGenAi.generateImage).not.toHaveBeenCalled();

    const triggerSquare = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/ai-images`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ template: "studio_cleanup", targetSlot: "square" }),
    });
    expect(triggerSquare.status).toBe(202);
    const queuedBody = await triggerSquare.json() as {
      candidates: Array<{ candidateId: string; status: string }>;
    };
    expect(queuedBody.candidates[0]?.status).toBe("queued");

    await harness.worker.runUntilIdle();

    const afterGen = await (await request(harness.baseUrl, `/v1/platform-drafts/${draftId}`)).json() as {
      revisionId: string;
      aiGeneratedMedia?: Array<{ candidateId: string; status: string; width: number; height: number }>;
    };
    // 生成期间不递增草稿 revisionId，直到运营确认应用。
    expect(afterGen.revisionId).toBe(initialRevisionId);
    const candidateId = afterGen.aiGeneratedMedia?.[0]?.candidateId ?? "";
    expect(candidateId).toBeTruthy();
    expect(afterGen.aiGeneratedMedia?.[0]).toMatchObject({
      status: "pending_review",
      width: 512,
      height: 512,
    });

    const preview = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/ai-images/${candidateId}`);
    expect(preview.status).toBe(200);
    expect(preview.headers.get("content-type")).toBe("image/png");

    // 应用到 square 槽位：递增修订并可通过 /generated-media 读取。
    const appliedSquare = await request(
      harness.baseUrl,
      `/v1/platform-drafts/${draftId}/ai-images/${candidateId}/apply`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ targetSlot: "square" }),
      },
    );
    expect(appliedSquare.status).toBe(200);
    const afterSquare = await appliedSquare.json() as {
      revisionId: string;
      content: { generatedSkcMedia?: { colors: Array<{ colorValueId: string; square?: { assetRef: string } }> } };
      aiGeneratedMedia?: Array<{ status: string }>;
    };
    expect(afterSquare.revisionId).not.toBe(initialRevisionId);
    expect(afterSquare.aiGeneratedMedia?.[0]?.status).toBe("applied");
    const colorId = afterSquare.content.generatedSkcMedia?.colors[0]?.colorValueId ?? "";
    expect(colorId).toBeTruthy();
    const generatedServe = await request(
      harness.baseUrl,
      `/v1/platform-drafts/${draftId}/generated-media?colorValueId=${encodeURIComponent(colorId)}&slot=square`,
    );
    expect(generatedServe.status).toBe(200);

    // 也可以应用为首张 detail 图并从 /media/:resourceId 读取。
    const appliedDetail = await request(
      harness.baseUrl,
      `/v1/platform-drafts/${draftId}/ai-images/${candidateId}/apply`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ targetSlot: "detail", position: "first" }),
      },
    );
    expect(appliedDetail.status).toBe(200);
    const detailDraft = await appliedDetail.json() as {
      content: { media: Array<{ sourceResourceId: string; origin?: string }> };
    };
    expect(detailDraft.content.media[0]).toMatchObject({
      sourceResourceId: `ai-gen:${candidateId}`,
      origin: "ai_generated",
    });
    const detailServe = await request(
      harness.baseUrl,
      `/v1/platform-drafts/${draftId}/media/${encodeURIComponent(`ai-gen:${candidateId}`)}`,
    );
    expect(detailServe.status).toBe(200);
  });

  test("records visible failure when unconfigured or provider rejects, and supports discard", async () => {
    const imageGenAi: ImageGenAiBoundary = {
      generateImage: vi.fn(async () => {
        throw new ImageGenAiError("Unauthorized", false, "provider_unauthorized");
      }),
    };
    const harness = await startHarness(recordingAdapter(), { imageGenAi });
    const claim = await request(harness.baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "img-claim-2" },
      body: JSON.stringify({ sourceProductIds: ["img-prod-2"], platform: "shein-us-marketplace" }),
    });
    const draftId = (await claim.json() as { items: Array<{ draftId: string }> }).items[0]!.draftId;

    await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/ai-images`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ template: "model_wear" }),
    });
    await harness.worker.runUntilIdle();

    const failedDraft = await (await request(harness.baseUrl, `/v1/platform-drafts/${draftId}`)).json() as {
      aiGeneratedMedia?: Array<{ candidateId: string; status: string; reason?: string }>;
    };
    expect(failedDraft.aiGeneratedMedia?.[0]).toMatchObject({
      status: "failed",
      reason: "provider_unauthorized",
    });

    const candidateId = failedDraft.aiGeneratedMedia![0]!.candidateId;
    const discard = await request(
      harness.baseUrl,
      `/v1/platform-drafts/${draftId}/ai-images/${candidateId}/discard`,
      { method: "POST" },
    );
    expect(discard.status).toBe(200);
    expect((await discard.json() as { aiGeneratedMedia?: Array<{ status: string }> }).aiGeneratedMedia?.[0]?.status)
      .toBe("discarded");
  });

  test("rejects AI image generation upfront with 409 when IMAGE_GEN_AI is not configured", async () => {
    const previousKey = process.env.IMAGE_GEN_AI_API_KEY;
    delete process.env.IMAGE_GEN_AI_API_KEY;
    try {
      const harness = await startHarness(recordingAdapter());
      const claim = await request(harness.baseUrl, "/v1/platform-drafts/claims", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "img-claim-unconfigured" },
        body: JSON.stringify({ sourceProductIds: ["img-prod-3"], platform: "shein-us-marketplace" }),
      });
      const draftId = (await claim.json() as { items: Array<{ draftId: string }> }).items[0]!.draftId;

      const trigger = await request(harness.baseUrl, `/v1/platform-drafts/${draftId}/ai-images`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ template: "studio_cleanup" }),
      });
      expect(trigger.status).toBe(409);
      expect(await trigger.json()).toMatchObject({ code: "image_gen_ai_unavailable" });
    } finally {
      if (previousKey !== undefined) process.env.IMAGE_GEN_AI_API_KEY = previousKey;
    }
  });
});
