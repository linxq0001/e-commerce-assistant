import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import type { PublishingPlatformAdapter } from "../src/publishing-browser.js";
import { createPublishingService } from "../src/service.js";
import { createPublishingWorker } from "../src/worker-runtime.js";
import { startCollectionFixture } from "./collection-fixture.js";

const resources: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => Promise.all(resources.splice(0).map((item) => item.close())));

describe("publication lifecycle", () => {
  test("refuses to delete a store that already submitted a publication", async () => {
    const adapter: PublishingPlatformAdapter = {
      platform: "aliexpress-global",
      connect: vi.fn(async () => "connected" as const),
      readRules: vi.fn(async () => ({
        parserVersion: "fixture-1",
        categories: [{ id: "necklaces", label: "Necklaces" }],
        fields: [{ id: "brand", required: true, options: ["no-brand"] }],
        media: { minimumWidth: 1000, minimumHeight: 1000 },
      })),
      fillAndVerify: vi.fn(async () => ({ verified: true })),
      submit: vi.fn(async () => ({ state: "platform_processing" as const, platformProductId: "p-1" })),
      syncStatus: vi.fn(async () => ({ state: "published" as const, platformProductId: "p-1" })),
    };
    const harness = await startHarness(adapter);
    const { storeId, draftId } = await readyDraft(harness.baseUrl, "delete-guard");

    const confirmed = await request(harness.baseUrl, `/v1/drafts/${draftId}/confirm`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "delete-guard-publish" },
      body: JSON.stringify({ confirmed: true }),
    });
    expect(confirmed.status).toBe(202);

    const deleted = await request(harness.baseUrl, `/v1/target-stores/${storeId}`, { method: "DELETE" });
    expect(deleted.status).toBe(409);
    expect(await deleted.json()).toMatchObject({ code: "store_has_publishing_history" });
  });

  test("publishes through the manual endpoint, syncs status, then unlocks automatic mode", async () => {
    const adapter: PublishingPlatformAdapter = {
      platform: "aliexpress-global",
      connect: vi.fn(async () => "connected" as const),
      readRules: vi.fn(async () => ({
        parserVersion: "fixture-1",
        categories: [{ id: "necklaces", label: "Necklaces" }],
        fields: [{ id: "brand", required: true, options: ["no-brand"] }],
        media: { minimumWidth: 1000, minimumHeight: 1000 },
      })),
      fillAndVerify: vi.fn(async () => ({ verified: true })),
      submit: vi.fn(async () => ({ state: "platform_processing" as const, platformProductId: "p-1" })),
      syncStatus: vi.fn(async () => ({ state: "published" as const, platformProductId: "p-1" })),
    };
    const harness = await startHarness(adapter);
    const { storeId, draftId } = await readyDraft(harness.baseUrl);

    const confirmed = await request(harness.baseUrl, `/v1/drafts/${draftId}/confirm`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "publish-1" },
      body: JSON.stringify({ confirmed: true }),
    });
    expect(confirmed.status).toBe(202);
    const { attemptId } = await confirmed.json() as { attemptId: string };

    await harness.worker.runUntilIdle();
    expect(await (await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}`)).json())
      .toMatchObject({ status: "awaiting_manual_submit" });

    await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}/manual-result`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "platform_processing", platformProductId: "p-1" }),
    });
    const submittedDraft = await (await request(
      harness.baseUrl,
      `/v1/drafts/${draftId}`,
    )).json() as { revision: { content: Record<string, unknown> & {
      skus: Array<Record<string, unknown>>;
    } } };
    const changedSku = await request(harness.baseUrl, `/v1/drafts/${draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...submittedDraft.revision.content,
        skus: submittedDraft.revision.content.skus.map((sku, index) =>
          index ? sku : { ...sku, storeSku: "changed-after-submit" }),
      }),
    });
    expect(changedSku.status).toBe(409);
    expect(await changedSku.json()).toMatchObject({ code: "submitted_sku_locked" });
    const synced = await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}/sync`, {
      method: "POST",
    });
    expect(await synced.json()).toMatchObject({ status: "published", platformProductId: "p-1" });

    const automatic = await request(harness.baseUrl, `/v1/target-stores/${storeId}/submission-mode`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "automatic", confirmed: true }),
    });
    expect(automatic.status).toBe(200);
    expect(await automatic.json()).toMatchObject({ submissionMode: "automatic" });

    adapter.submit = vi.fn(async () => ({
      state: "result_unknown" as const,
      reason: "SHEIN did not expose a verifiable submission result.",
    }));
    const automaticSteps: string[] = [];
    adapter.runPublicationStep = vi.fn(async (input) => {
      automaticSteps.push(input.step);
      return input.step === "automatic_submission"
        ? {
          state: "result_unknown" as const,
          verified: false as const,
          reason: "SHEIN did not expose a verifiable submission result.",
          identity: {
            storeId: input.storeId,
            attemptId: input.attemptId,
            step: input.step,
            externalStoreId: input.storeId,
            platformStoreId: input.platformStoreId,
            targetId: "target-A",
            revisionId: input.revisionId,
            productCode: input.productCode,
          },
        }
        : { state: "verified" as const, verified: true as const };
    });
    const automaticDraftId = await createReadyDraft(
      harness.baseUrl,
      storeId,
      "collected-product-automatic",
      "automatic",
    );
    const automaticConfirmed = await request(
      harness.baseUrl,
      `/v1/drafts/${automaticDraftId}/confirm`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "publish-automatic" },
        body: JSON.stringify({ confirmed: true }),
      },
    );
    const automaticAttemptId = (await automaticConfirmed.json() as { attemptId: string }).attemptId;
    for (let cycle = 0; cycle < 8; cycle += 1) await harness.worker.runOnce();
    expect(await (await request(
      harness.baseUrl,
      `/v1/publication-attempts/${automaticAttemptId}`,
    )).json()).toMatchObject({ status: "result_unknown" });
    expect(automaticSteps.at(-1)).toBe("automatic_submission");
    expect(adapter.submit).not.toHaveBeenCalled();
  });

  test("does not enable the automatic endpoint before a successful manual loop", async () => {
    const adapter: PublishingPlatformAdapter = {
      platform: "aliexpress-global",
      connect: vi.fn(async () => "connected" as const),
      readRules: vi.fn(async () => ({
        parserVersion: "fixture-1",
        categories: [{ id: "necklaces", label: "Necklaces" }],
        fields: [{ id: "brand", required: true, options: ["no-brand"] }],
      })),
      fillAndVerify: vi.fn(async () => ({ verified: true })),
      submit: vi.fn(async () => ({ state: "platform_processing" as const })),
      syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
    };
    const harness = await startHarness(adapter);
    const { storeId } = await readyDraft(harness.baseUrl, "automatic-gate");

    const automatic = await request(harness.baseUrl, `/v1/target-stores/${storeId}/submission-mode`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "automatic", confirmed: true }),
    });

    expect(automatic.status).toBe(409);
    expect(await automatic.json()).toMatchObject({ code: "automatic_endpoint_gate_not_met" });
  });

  test("processes different stores concurrently while keeping one job per store", async () => {
    let active = 0;
    let maximumActive = 0;
    let releaseBoth!: () => void;
    const bothStarted = new Promise<void>((resolve) => { releaseBoth = resolve; });
    const adapter: PublishingPlatformAdapter = {
      platform: "aliexpress-global",
      connect: vi.fn(async () => "connected" as const),
      readRules: vi.fn(async () => ({
        parserVersion: "fixture-1",
        categories: [{ id: "necklaces", label: "Necklaces" }],
        fields: [{ id: "brand", required: true, options: ["no-brand"] }],
        media: { minimumWidth: 1000, minimumHeight: 1000 },
      })),
      fillAndVerify: vi.fn(async () => {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        if (active === 2) releaseBoth();
        await bothStarted;
        active -= 1;
        return { verified: true };
      }),
      submit: vi.fn(async () => ({ state: "platform_processing" as const })),
      syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
    };
    const harness = await startHarness(adapter);
    const first = await readyDraft(harness.baseUrl, "a");
    const second = await readyDraft(harness.baseUrl, "b");
    const attemptIds = await Promise.all([first, second].map(async ({ draftId }, index) => {
      const response = await request(harness.baseUrl, `/v1/drafts/${draftId}/confirm`, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": `publish-${index}` },
        body: JSON.stringify({ confirmed: true }),
      });
      return (await response.json() as { attemptId: string }).attemptId;
    }));

    await harness.worker.runOnce();

    expect(maximumActive).toBe(2);
    for (const attemptId of attemptIds) {
      expect(await (await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}`)).json())
        .toMatchObject({ status: "awaiting_manual_submit" });
    }
  });

  test("pauses for Ziniao upload authorization and resumes the same attempt after confirmation", async () => {
    const challenge = {
      challengeId: "challenge-1",
      kind: "local_file_upload" as const,
      message: "允许本次店铺会话上传商品图片",
      screenshotFilePath: "/tmp/challenge.png",
      expiresAt: "2099-09-09T12:10:00.000Z",
    };
    const adapter: PublishingPlatformAdapter = {
      platform: "aliexpress-global",
      connect: vi.fn(async () => "connected" as const),
      readRules: vi.fn(async () => ({
        parserVersion: "fixture-1",
        categories: [{ id: "necklaces", label: "Necklaces" }],
        fields: [{ id: "brand", required: true, options: ["no-brand"] }],
        media: { minimumWidth: 1000, minimumHeight: 1000 },
      })),
      fillAndVerify: vi.fn(async () => ({
        verified: false as const,
        state: "authorization_required" as const,
        challenge,
      })),
      confirmAuthorization: vi.fn(async () => ({ verified: true as const, state: "verified" as const })),
      submit: vi.fn(async () => ({ state: "platform_processing" as const })),
      syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
    };
    const harness = await startHarness(adapter);
    const { draftId } = await readyDraft(harness.baseUrl, "authorization");
    const confirmed = await request(harness.baseUrl, `/v1/drafts/${draftId}/confirm`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "publish-authorization" },
      body: JSON.stringify({ confirmed: true }),
    });
    const { attemptId } = await confirmed.json() as { attemptId: string };

    await harness.worker.runOnce();
    expect(await (await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}`)).json())
      .toMatchObject({ status: "awaiting_upload_authorization", browserChallenge: challenge });

    const authorized = await request(
      harness.baseUrl,
      `/v1/publication-attempts/${attemptId}/browser-authorization`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ challengeId: "challenge-1", confirmed: true }),
      },
    );
    expect(authorized.status).toBe(200);
    expect(await authorized.json()).toMatchObject({ status: "queued", browserChallenge: null });
    expect(adapter.confirmAuthorization).toHaveBeenCalledWith(expect.objectContaining({
      challengeId: "challenge-1",
    }));
  });

  test("refreshes platform rules before confirmation and blocks a stale draft", async () => {
    let ruleReadCount = 0;
    const adapter: PublishingPlatformAdapter = {
      platform: "aliexpress-global",
      connect: vi.fn(async () => "connected" as const),
      readRules: vi.fn(async () => {
        ruleReadCount += 1;
        return {
          parserVersion: "fixture-1",
          categories: [{ id: "necklaces", label: "Necklaces" }],
          fields: [
            { id: "brand", required: true, options: ["no-brand"] },
            ...(ruleReadCount > 1
              ? [{ id: "occasion", required: true, options: ["party", "daily"] }]
              : []),
          ],
          media: { minimumWidth: 1000, minimumHeight: 1000 },
        };
      }),
      fillAndVerify: vi.fn(async () => ({ verified: true })),
      submit: vi.fn(async () => ({ state: "platform_processing" as const })),
      syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
    };
    const harness = await startHarness(adapter);
    const { draftId } = await readyDraft(harness.baseUrl, "changed-rules");

    const confirmed = await request(harness.baseUrl, `/v1/drafts/${draftId}/confirm`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "changed-rules" },
      body: JSON.stringify({ confirmed: true }),
    });

    expect(confirmed.status).toBe(409);
    expect(await confirmed.json()).toMatchObject({ code: "draft_not_ready" });
    const refreshed = await (await request(harness.baseUrl, `/v1/drafts/${draftId}`)).json() as {
      status: string;
      revision: { content: { dynamicFields: Record<string, { value: unknown }> } };
    };
    expect(refreshed).toMatchObject({ status: "needs_input" });
    expect(refreshed.revision.content.dynamicFields).not.toHaveProperty("occasion");
    const listed = await (await request(harness.baseUrl, "/v1/drafts")).json() as {
      items: Array<{ draftId: string; validationIssues: string[] }>;
    };
    expect(listed.items.find((item) => item.draftId === draftId)?.validationIssues)
      .toContain("field:occasion:required");
    expect(adapter.fillAndVerify).not.toHaveBeenCalled();
  });

  test("restarts a publication that stalled before the store session was ready", async () => {
    const adapter: PublishingPlatformAdapter = {
      platform: "aliexpress-global",
      connect: vi.fn(async () => "connected" as const),
      readRules: vi.fn(async () => ({
        parserVersion: "fixture-1",
        categories: [{ id: "necklaces", label: "Necklaces" }],
        fields: [{ id: "brand", required: true, options: ["no-brand"] }],
      })),
      fillAndVerify: vi.fn()
        .mockResolvedValueOnce({
          verified: false as const,
          state: "connection_required" as const,
          reason: "The open SHEIN session belongs to a different store.",
        })
        .mockResolvedValue({ verified: true as const }),
      submit: vi.fn(async () => ({ state: "platform_processing" as const })),
      syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
    };
    const harness = await startHarness(adapter);
    const { storeId, platformProductId, revisionId } = await readyPlatformDraft(harness.baseUrl, "stalled");

    const first = await request(harness.baseUrl, `/v1/platform-drafts/${platformProductId}/publish`, {
      method: "POST", headers: { "content-type": "application/json", "idempotency-key": "stalled-first" },
      body: JSON.stringify({ confirmed: true, revisionId, storeIds: [storeId] }),
    });
    expect(first.status).toBe(202);
    await harness.worker.runUntilIdle();

    const attempts = () => request(harness.baseUrl, "/v1/publication-attempts").then(async (response) =>
      (await response.json() as { items: Array<{ attemptId: string; status: string; platformReason?: string }> }).items);
    const stalled = await attempts();
    expect(stalled).toEqual([expect.objectContaining({
      attemptId: expect.any(String),
      status: "awaiting_connection",
      platformReason: "The open SHEIN session belongs to a different store.",
    })]);

    // 这家店铺的发布在会话建立前就中断过，重试时必须还能重新开始，而不是被旧尝试永久拦住。
    const retry = await request(harness.baseUrl, `/v1/platform-drafts/${platformProductId}/publish`, {
      method: "POST", headers: { "content-type": "application/json", "idempotency-key": "stalled-retry" },
      body: JSON.stringify({ confirmed: true, revisionId, storeIds: [storeId] }),
    });
    expect(retry.status).toBe(202);
    const retried = (await retry.json() as { items: Array<{ storeId: string; ok: boolean; attemptId?: string }> }).items[0]!;
    expect(retried).toMatchObject({ storeId, ok: true, attemptId: expect.any(String) });
    // 同一次发布复用原来的尝试，重新排队后由 worker 继续，不再重复建一条记录。
    expect(retried.attemptId).toBe(stalled[0]!.attemptId);
    expect(await attempts()).toEqual([expect.objectContaining({ status: "queued", platformReason: null })]);

    await harness.worker.runUntilIdle();
    const afterRetry = await attempts();
    expect(afterRetry).toEqual([expect.objectContaining({
      attemptId: stalled[0]!.attemptId,
      status: "awaiting_manual_submit",
    })]);
  });

  test("requeues a failed attempt instead of reporting a started publication that never runs", async () => {
    const adapter: PublishingPlatformAdapter = {
      platform: "aliexpress-global",
      connect: vi.fn(async () => "connected" as const),
      readRules: vi.fn(async () => ({
        parserVersion: "fixture-1",
        categories: [{ id: "necklaces", label: "Necklaces" }],
        fields: [{ id: "brand", required: true, options: ["no-brand"] }],
      })),
      fillAndVerify: vi.fn(async () => ({ verified: false as const, mismatches: ["title", "field:47"] })),
      submit: vi.fn(async () => ({ state: "platform_processing" as const })),
      syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
    };
    const harness = await startHarness(adapter);
    const { storeId, platformProductId, revisionId } = await readyPlatformDraft(harness.baseUrl, "failed-retry");
    const attempts = () => request(harness.baseUrl, "/v1/publication-attempts").then(async (response) =>
      (await response.json() as { items: Array<{ attemptId: string; status: string; platformReason?: string }> }).items);
    const publish = (key: string) => request(harness.baseUrl, `/v1/platform-drafts/${platformProductId}/publish`, {
      method: "POST", headers: { "content-type": "application/json", "idempotency-key": key },
      body: JSON.stringify({ confirmed: true, revisionId, storeIds: [storeId] }),
    });

    expect((await publish("failed-first")).status).toBe(202);
    await harness.worker.runUntilIdle();
    expect(await attempts()).toEqual([expect.objectContaining({
      status: "failed",
      platformReason: "title, field:47",
    })]);

    // 再次确认必须重新排队这条尝试；原样返回一条已经失败的记录会让「进入发布页面」彻底没反应。
    const retry = await publish("failed-retry");
    expect(retry.status).toBe(202);
    expect((await retry.json() as { items: Array<{ ok: boolean }> }).items[0]).toMatchObject({ ok: true });
    expect(await attempts()).toEqual([expect.objectContaining({ status: "queued", platformReason: null })]);

    await harness.worker.runUntilIdle();
    expect(adapter.fillAndVerify).toHaveBeenCalledTimes(2);
    expect(await attempts()).toEqual([expect.objectContaining({ status: "failed" })]);
  });

  test("runs at most two stores per cycle and leaves the third due attempt unclaimed", async () => {
    let active = 0;
    let maximumActive = 0;
    let release!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const adapter: PublishingPlatformAdapter = {
      platform: "aliexpress-global",
      connect: vi.fn(async () => "connected" as const),
      readRules: vi.fn(async () => rules()),
      fillAndVerify: vi.fn(async () => {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        await hold;
        active -= 1;
        return { verified: true as const };
      }),
      submit: vi.fn(async () => ({ state: "platform_processing" as const })),
      syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
    };
    const harness = await startHarness(adapter);
    const attemptIds: string[] = [];
    for (const suffix of ["first", "second", "third"]) {
      const { draftId } = await readyDraft(harness.baseUrl, suffix);
      attemptIds.push(await confirmDraft(harness.baseUrl, draftId, suffix));
    }

    const cycle = harness.worker.runOnce();
    await vi.waitFor(() => expect(adapter.fillAndVerify).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 30));
    // 初始并发上限是 2：第三个店铺这一步不会在本周期开始。
    expect(adapter.fillAndVerify).toHaveBeenCalledTimes(2);
    expect(maximumActive).toBe(2);
    release();
    await cycle;

    expect(await attempt(harness.baseUrl, attemptIds[0]!)).toMatchObject({ status: "awaiting_manual_submit" });
    expect(await attempt(harness.baseUrl, attemptIds[1]!)).toMatchObject({ status: "awaiting_manual_submit" });
    // 第三家店铺只是还没轮到，不是失败，也没有被改写成终态。
    expect(await attempt(harness.baseUrl, attemptIds[2]!)).toMatchObject({ status: "queued", executionState: null });
  });

  test("never runs the same attempt twice when two workers race one cycle", async () => {
    const adapter = recordingAdapter();
    const harness = await startHarness(adapter);
    const { draftId } = await readyDraft(harness.baseUrl, "race");
    const attemptId = await confirmDraft(harness.baseUrl, draftId, "race");

    const second = harness.startWorker();
    await Promise.all([harness.worker.runOnce(), second.runOnce()]);
    expect(adapter.fillAndVerify).toHaveBeenCalledOnce();

    await harness.worker.runUntilIdle();
    expect(await attempt(harness.baseUrl, attemptId)).toMatchObject({ status: "awaiting_manual_submit" });
  });

  test("defers the media step while uploads are busy and retries that same step later", async () => {
    let clock = new Date("2026-09-14T10:00:00.000Z");
    const adapter = recordingAdapter();
    adapter.fillAndVerify = vi.fn()
      .mockResolvedValueOnce({
        verified: false as const, state: "upload_busy" as const,
        reason: "店铺 store-b 正在执行另一次上传。",
      })
      .mockResolvedValue({ verified: true as const });
    const harness = await startHarness(adapter, { now: () => clock });
    const { draftId } = await readyDraft(harness.baseUrl, "upload-busy");
    const attemptId = await confirmDraft(harness.baseUrl, draftId, "upload-busy");

    await harness.worker.runOnce();
    expect(await attempt(harness.baseUrl, attemptId)).toMatchObject({
      status: "queued",
      executionState: "waiting_for_upload_dialog",
      currentStep: "browser_form",
      lockedBy: null,
    });
    // 资源等待会退避，不空转。
    expect(adapter.fillAndVerify).toHaveBeenCalledOnce();
    await harness.worker.runOnce();
    expect(adapter.fillAndVerify).toHaveBeenCalledOnce();

    clock = new Date(clock.getTime() + 6_000);
    await harness.worker.runOnce();
    expect(adapter.fillAndVerify).toHaveBeenCalledTimes(2);
    expect(await attempt(harness.baseUrl, attemptId)).toMatchObject({
      status: "awaiting_manual_submit",
      executionState: null,
      lockedBy: null,
    });
  });

  test("defers the step while the browser provider is switching", async () => {
    const adapter = recordingAdapter();
    adapter.fillAndVerify = vi.fn()
      .mockResolvedValueOnce({
        verified: false as const, state: "provider_busy" as const,
        reason: "The browser provider is switching.",
      })
      .mockResolvedValue({ verified: true as const });
    const harness = await startHarness(adapter);
    const { draftId } = await readyDraft(harness.baseUrl, "provider-switch");
    const attemptId = await confirmDraft(harness.baseUrl, draftId, "provider-switch");

    await harness.worker.runOnce();
    expect(await attempt(harness.baseUrl, attemptId)).toMatchObject({
      status: "queued",
      executionState: "waiting_for_provider_switch",
      lockedBy: null,
    });
  });

  test("releases the store claim on every exit path", async () => {
    const scenarios: Array<{
      name: string;
      result?: Awaited<ReturnType<NonNullable<PublishingPlatformAdapter["fillAndVerify"]>>>;
      thrown?: Error;
      expected: string;
    }> = [
      { name: "manual-review", expected: "awaiting_manual_submit" },
      {
        name: "login-required",
        result: { verified: false, state: "connection_required", reason: "Reconnect this store first." },
        expected: "awaiting_connection",
      },
      {
        name: "upload-authorization",
        result: {
          verified: false, state: "authorization_required",
          challenge: {
            challengeId: "challenge-1", kind: "local_file_upload",
            message: "允许本次上传", expiresAt: "2099-09-09T12:10:00.000Z",
          },
        },
        expected: "awaiting_upload_authorization",
      },
      { name: "mismatch", result: { verified: false, mismatches: ["title"] }, expected: "failed" },
      { name: "thrown", thrown: new Error("bridge crashed"), expected: "failed" },
    ];
    for (const scenario of scenarios) {
      const adapter = recordingAdapter();
      adapter.fillAndVerify = scenario.thrown
        ? vi.fn(async () => { throw scenario.thrown; })
        : scenario.result
          ? vi.fn(async () => scenario.result!)
          : vi.fn(async () => ({ verified: true as const }));
      const harness = await startHarness(adapter);
      const { draftId } = await readyDraft(harness.baseUrl, scenario.name);
      const attemptId = await confirmDraft(harness.baseUrl, draftId, scenario.name);

      await harness.worker.runOnce();
      expect(await attempt(harness.baseUrl, attemptId)).toMatchObject({
        status: scenario.expected,
        lockedBy: null,
        heartbeatAt: null,
      });
    }
  });

  test("keeps store B's status when store A's browser step throws", async () => {
    let failingStoreId = "";
    const adapter = recordingAdapter();
    adapter.fillAndVerify = vi.fn(async (input) => {
      if (input.storeId === failingStoreId) throw new Error("store A bridge timeout");
      return { verified: true as const };
    });
    const harness = await startHarness(adapter);
    const first = await readyDraft(harness.baseUrl, "isolation-a");
    const second = await readyDraft(harness.baseUrl, "isolation-b");
    failingStoreId = first.storeId;
    const attemptIds = [
      await confirmDraft(harness.baseUrl, first.draftId, "isolation-a"),
      await confirmDraft(harness.baseUrl, second.draftId, "isolation-b"),
    ];

    await harness.worker.runUntilIdle();
    expect(await attempt(harness.baseUrl, attemptIds[0]!)).toMatchObject({
      status: "failed", lockedBy: null,
    });
    expect(await attempt(harness.baseUrl, attemptIds[1]!)).toMatchObject({
      status: "awaiting_manual_submit", lockedBy: null,
    });
  });

  test("records the store's browser binding on the attempt", async () => {
    const adapter = recordingAdapter();
    adapter.fillAndVerify = vi.fn(async (input) => ({
      verified: true as const,
      binding: {
        externalStoreId: "zn-1",
        platformStoreId: input.platformStoreId,
        targetId: "target-A",
        revisionId: input.revisionId ?? "",
        productCode: input.productCode ?? "",
      },
    }));
    const harness = await startHarness(adapter);
    const { draftId } = await readyDraft(harness.baseUrl, "binding");
    const attemptId = await confirmDraft(harness.baseUrl, draftId, "binding");

    await harness.worker.runOnce();
    // 发布服务要把认领时固定的修订交给店铺服务，绑定才能和这次认领对上。
    expect(adapter.fillAndVerify).toHaveBeenCalledWith(expect.objectContaining({
      attemptId,
      revisionId: expect.any(String),
    }));
    const recorded = await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}`)
      .then(async (response) => await response.json() as {
        status: string;
        browserBinding: Record<string, string> | null;
      });
    expect(recorded.status).toBe("awaiting_manual_submit");
    expect(recorded.browserBinding).toMatchObject({ targetId: "target-A" });
  });

  test("stops the attempt when the browser binding belongs to another revision", async () => {
    const adapter = recordingAdapter();
    adapter.fillAndVerify = vi.fn(async (input) => ({
      verified: true as const,
      binding: {
        externalStoreId: "zn-1",
        platformStoreId: input.platformStoreId,
        targetId: "target-A",
        revisionId: "a-different-revision",
        productCode: "",
      },
    }));
    const harness = await startHarness(adapter);
    const { draftId } = await readyDraft(harness.baseUrl, "binding-mismatch");
    const attemptId = await confirmDraft(harness.baseUrl, draftId, "binding-mismatch");

    await harness.worker.runOnce();
    const recorded = await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}`)
      .then(async (response) => await response.json() as {
        status: string;
        platformReason: string | null;
        browserBinding: unknown;
      });
    // 旧页面的绑定不能填进新的修订，识别不一致时只停这家店铺。
    expect(recorded.status).toBe("failed");
    expect(recorded.platformReason).toContain("a-different-revision");
    expect(recorded.browserBinding).toBeNull();
  });

  test("persists one durable publication step per worker cycle and stops at manual review", async () => {
    const adapter = recordingAdapter();
    const steps: string[] = [];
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
    const harness = await startHarness(adapter);
    const { draftId } = await readyDraft(harness.baseUrl, "durable-steps");
    const attemptId = await confirmDraft(harness.baseUrl, draftId, "durable-steps");
    const expected = [
      "editor_binding",
      "basic_information",
      "attributes",
      "variants",
      "sales_package_data",
      "media_upload",
      "sku_verification",
      "manual_review",
    ];

    for (let index = 0; index < expected.length; index += 1) {
      await harness.worker.runOnce();
      expect(steps).toEqual(expected.slice(0, index + 1));
    }

    const recorded = await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}`)
      .then(async (response) => await response.json() as {
        status: string;
        currentStep: string;
        steps: Array<{ step: string; status: string }>;
      });
    expect(recorded).toMatchObject({
      status: "awaiting_manual_submit",
      currentStep: "manual_review",
    });
    expect(recorded.steps).toEqual(expected.map((step) => ({ step, status: "completed" })));
    expect(adapter.fillAndVerify).not.toHaveBeenCalled();
    expect(adapter.submit).not.toHaveBeenCalled();
  });

  test("does not reuse completed step evidence after upstream content creates a new revision", async () => {
    const adapter = recordingAdapter();
    Object.assign(adapter, {
      runPublicationStep: vi.fn(async () => ({ state: "verified" as const, verified: true as const })),
    });
    const harness = await startHarness(adapter);
    const { draftId } = await readyDraft(harness.baseUrl, "revision-evidence");
    const firstAttemptId = await confirmDraft(harness.baseUrl, draftId, "revision-evidence-1");
    await harness.worker.runOnce();
    expect(await attempt(harness.baseUrl, firstAttemptId)).toMatchObject({ currentStep: "basic_information" });

    const draft = await request(harness.baseUrl, `/v1/drafts/${draftId}`)
      .then(async (response) => await response.json() as {
        revision: { content: Record<string, unknown> };
      });
    const revised = await request(harness.baseUrl, `/v1/drafts/${draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...draft.revision.content,
        title: { value: "Changed upstream title", source: "manual" },
      }),
    });
    expect(revised.status).toBe(201);
    const secondAttemptId = await confirmDraft(harness.baseUrl, draftId, "revision-evidence-2");

    expect(secondAttemptId).not.toBe(firstAttemptId);
    const second = await request(harness.baseUrl, `/v1/publication-attempts/${secondAttemptId}`)
      .then(async (response) => await response.json() as { currentStep: string | null; steps: unknown[] });
    expect(second).toMatchObject({ currentStep: null, steps: [] });
  });

  test("retries only the durable step that is waiting for an upload resource", async () => {
    let clock = new Date("2026-09-14T10:00:00.000Z");
    const adapter = recordingAdapter();
    const steps: string[] = [];
    let mediaAttempts = 0;
    Object.assign(adapter, {
      runPublicationStep: vi.fn(async (input: { step: string }) => {
        steps.push(input.step);
        if (input.step === "media_upload" && mediaAttempts++ === 0) {
          return { state: "upload_busy" as const, verified: false as const, reason: "upload busy" };
        }
        return { state: "verified" as const, verified: true as const };
      }),
    });
    const harness = await startHarness(adapter, { now: () => clock });
    const { draftId } = await readyDraft(harness.baseUrl, "step-retry");
    const attemptId = await confirmDraft(harness.baseUrl, draftId, "step-retry");

    for (let cycle = 0; cycle < 6; cycle += 1) await harness.worker.runOnce();
    expect(steps).toEqual([
      "editor_binding", "basic_information", "attributes", "variants",
      "sales_package_data", "media_upload",
    ]);
    expect(await attempt(harness.baseUrl, attemptId)).toMatchObject({
      status: "queued",
      currentStep: "media_upload",
      executionState: "waiting_for_upload_dialog",
    });

    clock = new Date(clock.getTime() + 6_000);
    await harness.worker.runOnce();
    expect(steps).toEqual([
      "editor_binding", "basic_information", "attributes", "variants",
      "sales_package_data", "media_upload", "media_upload",
    ]);
    expect(await attempt(harness.baseUrl, attemptId)).toMatchObject({
      status: "queued",
      currentStep: "sku_verification",
    });
  });

  test("serializes expected and observed browser identities in redacted failure operations", async () => {
    const adapter = recordingAdapter();
    Object.assign(adapter, {
      runPublicationStep: vi.fn(async (input: {
        storeId: string; attemptId: string; step: "editor_binding";
        platformStoreId: string; revisionId: string;
      }) => ({
        state: "identity_mismatch" as const,
        verified: false as const,
        reason: "The browser target belongs to another store.",
        identity: {
          storeId: input.storeId,
          attemptId: input.attemptId,
          step: input.step,
          externalStoreId: "zn-1",
          platformStoreId: input.platformStoreId,
          targetId: "target-A",
          revisionId: input.revisionId,
          productCode: "PRODUCT-1",
        },
        expectedIdentity: { platformStoreId: input.platformStoreId, targetId: "target-A" },
        observedIdentity: {
          platformStoreId: "GS99999",
          targetId: "target-B",
          confirmationToken: "must-not-leak",
        },
      })),
    });
    const harness = await startHarness(adapter);
    const { draftId } = await readyDraft(harness.baseUrl, "identity-log");
    const attemptId = await confirmDraft(harness.baseUrl, draftId, "identity-log");

    await harness.worker.runOnce();
    const response = await request(
      harness.baseUrl,
      "/v1/operations?action=publication_browser_failed&result=failed",
    );
    const body = await response.json() as { items: Array<{ targetId: string; details: Record<string, unknown> }> };
    expect(body.items[0]).toMatchObject({
      targetId: attemptId,
      details: {
        step: "editor_binding",
        identity: {
          storeId: expect.any(String),
          attemptId,
          step: "editor_binding",
          externalStoreId: "zn-1",
          platformStoreId: expect.any(String),
          targetId: "target-A",
          revisionId: expect.any(String),
          productCode: "",
        },
        expectedIdentity: { targetId: "target-A" },
        observedIdentity: { targetId: "target-B", confirmationToken: "[REDACTED]" },
      },
    });
    expect(JSON.stringify(body)).not.toContain("must-not-leak");
  });
});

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

async function startHarness(adapter: PublishingPlatformAdapter, options: { now?: () => Date } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "publishing-lifecycle-"));
  const collection = await startCollectionFixture((resource) => resources.push(resource));
  const adapters = {
    "aliexpress-global": adapter,
    "shein-us-marketplace": { ...adapter, platform: "shein-us-marketplace" as const },
  };
  const service = createPublishingService({
    dataDir, token: "publishing-secret", adapters,
    collectionService: { baseUrl: collection.baseUrl, token: "collection-secret" },
  });
  const workers = [createPublishingWorker({ dataDir, adapters, ...options })];
  const worker = workers[0]!;
  const baseUrl = await listen(service.server);
  resources.push({ close: async () => {
    for (const started of workers) started.close();
    await close(service.server); service.close();
    await rm(dataDir, { recursive: true, force: true });
  } });
  // 第二个 worker 连同一个数据库文件，用来验证跨进程 claim 不会重复执行。
  const startWorker = () => {
    const extra = createPublishingWorker({ dataDir, adapters, ...options });
    workers.push(extra);
    return extra;
  };
  return { baseUrl, worker, startWorker };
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
