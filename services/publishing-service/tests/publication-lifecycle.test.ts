import { afterEach, describe, expect, test, vi } from "vitest";
import type { PublishingPlatformAdapter } from "../src/publishing-browser.js";
import {
  attempt,
  closePublicationFixtures,
  confirmDraft,
  createReadyDraft,
  durableStepAdapter,
  readyDraft,
  readyPlatformDraft,
  recordingAdapter,
  request,
  rules,
  startHarness,
} from "./support/publication-fixture.js";

afterEach(closePublicationFixtures);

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

    // 重新连接本身就恢复原任务，不要求运营人员再发起一次发布，也不新建尝试。
    const reconnected = await request(
      harness.baseUrl,
      `/v1/target-stores/${storeId}/connect`,
      { method: "POST" },
    );
    expect(reconnected.status).toBe(200);
    expect(await attempts()).toEqual([expect.objectContaining({ status: "queued", platformReason: null })]);

    await harness.worker.runUntilIdle();
    const afterRetry = await attempts();
    expect(afterRetry).toEqual([expect.objectContaining({
      attemptId: stalled[0]!.attemptId,
      status: "awaiting_manual_submit",
    })]);
  });

  test("automatically resumes the same publication after the store logs back in", async () => {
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
          reason: "The SHEIN store session needs login.",
        })
        .mockResolvedValue({ verified: true as const }),
      submit: vi.fn(async () => ({ state: "platform_processing" as const })),
      syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
    };
    const harness = await startHarness(adapter);
    const { storeId, platformProductId, revisionId } = await readyPlatformDraft(
      harness.baseUrl,
      "login-resume",
    );
    const published = await request(
      harness.baseUrl,
      `/v1/platform-drafts/${platformProductId}/publish`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "login-resume" },
        body: JSON.stringify({ confirmed: true, revisionId, storeIds: [storeId] }),
      },
    );
    const attemptId = (await published.json() as {
      items: Array<{ attemptId: string }>;
    }).items[0]!.attemptId;

    await harness.worker.runUntilIdle();
    expect(await (await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}`)).json())
      .toMatchObject({
        attemptId,
        status: "awaiting_connection",
        platformReason: "The SHEIN store session needs login.",
      });
    expect(await (await request(harness.baseUrl, "/v1/target-stores")).json())
      .toMatchObject({ items: [expect.objectContaining({ storeId, connectionStatus: "needs_login" })] });

    const reconnected = await request(
      harness.baseUrl,
      `/v1/target-stores/${storeId}/connect`,
      { method: "POST" },
    );
    expect(reconnected.status).toBe(200);
    expect(await (await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}`)).json())
      .toMatchObject({ attemptId, status: "queued", platformReason: null });

    await harness.worker.runUntilIdle();
    expect(await (await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}`)).json())
      .toMatchObject({ attemptId, status: "awaiting_manual_submit" });
    expect(adapter.fillAndVerify).toHaveBeenCalledTimes(2);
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

  test("keeps the media step queued while bounded upload units advance one file at a time", async () => {
    const { adapter } = durableStepAdapter();
    const baseStep = adapter.runPublicationStep!;
    adapter.runPublicationStep = vi.fn(async (input: Parameters<typeof baseStep>[0]) =>
      input.step === "media_upload"
        ? {
          state: "progressed" as const,
          verified: false as const,
          reason: "media:progressed:color-1:detail:2/3:cream.jpg",
        }
        : await baseStep(input));
    const harness = await startHarness(adapter);
    const { draftId } = await readyDraft(harness.baseUrl, "media-progress");
    const attemptId = await confirmDraft(harness.baseUrl, draftId, "media-progress");

    // editor_binding → … → sales_package_data 之后进入媒体步骤。
    for (let cycle = 0; cycle < 6; cycle += 1) await harness.worker.runOnce();

    // 有界进度单元结束时步骤未完成：保持当前步骤、立刻重新排队，不写成等待也不写成完成。
    expect(await attempt(harness.baseUrl, attemptId)).toMatchObject({
      status: "queued",
      executionState: null,
      currentStep: "media_upload",
      nextAttemptAt: null,
      lockedBy: null,
    });
    const tasks = await (await request(harness.baseUrl, "/v1/publication-tasks")).json() as {
      items: Array<{
        attemptId: string;
        currentStep: string | null;
        steps: Array<{ step: string; status: string }>;
        events: Array<{ action: string; reason?: string }>;
      }>;
    };
    const task = tasks.items.find((item) => item.attemptId === attemptId)!;
    expect(task.currentStep).toBe("media_upload");
    // 每个成功进度都留在调度台可见的进展记录里，包含具体颜色和槽位。
    expect(task.events.some((event) =>
      event.action === "publication_step_progress"
      && event.reason === "media:progressed:color-1:detail:2/3:cream.jpg")).toBe(true);
    expect(task.steps.find((step) => step.step === "media_upload")?.status).not.toBe("completed");
  });

  test("backs off when a browser command times out instead of leaving the task stuck", async () => {
    let clock = new Date("2026-09-14T10:00:00.000Z");
    const { adapter } = durableStepAdapter();
    const baseStep = adapter.runPublicationStep!;
    adapter.runPublicationStep = vi.fn(async (input: Parameters<typeof baseStep>[0]) =>
      input.step === "media_upload"
        ? {
          state: "resource_timeout" as const,
          verified: false as const,
          reason: "media:timeout:color-1:detail:upload",
        }
        : await baseStep(input));
    const harness = await startHarness(adapter, { now: () => clock });
    const { draftId } = await readyDraft(harness.baseUrl, "media-timeout");
    const attemptId = await confirmDraft(harness.baseUrl, draftId, "media-timeout");

    for (let cycle = 0; cycle < 6; cycle += 1) await harness.worker.runOnce();
    const deferred = await attempt(harness.baseUrl, attemptId);
    expect(deferred).toMatchObject({
      status: "queued",
      executionState: "waiting_for_upload_dialog",
      currentStep: "media_upload",
      lockedBy: null,
    });
    expect(deferred.nextAttemptAt).toEqual(expect.any(String));
    // 超时会退避，不空转重试。
    const callsBefore = (adapter.runPublicationStep as ReturnType<typeof vi.fn>).mock.calls.length;
    await harness.worker.runOnce();
    expect((adapter.runPublicationStep as ReturnType<typeof vi.fn>).mock.calls.length).toBe(callsBefore);

    clock = new Date(clock.getTime() + 6_000);
    await harness.worker.runOnce();
    expect((adapter.runPublicationStep as ReturnType<typeof vi.fn>).mock.calls.length).toBe(callsBefore + 1);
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

  test("keeps the collected packaging source when a store draft resubmits the same values", async () => {
    const harness = await startHarness(recordingAdapter());
    const { storeId } = await readyDraft(harness.baseUrl, "package-keep");
    // 采集端逐 SKU 的件重尺（43 码 890 g、40 × 30 × 16 cm）才是这份草稿的权威包装值。
    const draftId = await createReadyDraft(harness.baseUrl, storeId, "sku-package-product", "package-keep-2");
    const [revision] = await draftRevisions(harness.baseUrl, draftId);
    expect(revision!.content.package).toEqual({
      weightGrams: 890,
      dimensionsCm: { length: 40, width: 30, height: 16 },
      volumeCubicCm: 19_200,
      weightSource: "collected_product",
      dimensionsSource: "collected_product",
    });

    // 表单原样回传：来源不能被改写成人工值。
    const resubmitted = await saveDraftRevision(harness.baseUrl, draftId, {
      ...revision!.content,
      title: { value: "Renamed necklace", source: "manual" },
    });
    expect(resubmitted.content.package).toMatchObject({
      weightGrams: 890,
      weightSource: "collected_product",
      dimensionsSource: "collected_product",
    });

    // 只有真正改过的那一项才标成人工值，未改动的长宽高仍保留采集来源。
    const edited = await saveDraftRevision(harness.baseUrl, draftId, {
      ...resubmitted.content,
      package: { ...resubmitted.content.package, weightGrams: 620 },
    });
    expect(edited.content.package).toMatchObject({
      weightGrams: 620,
      dimensionsCm: { length: 40, width: 30, height: 16 },
      weightSource: "manual",
      dimensionsSource: "collected_product",
    });
  });

  test("keeps the generated packaging source when a platform draft resubmits the same defaults", async () => {
    const harness = await startHarness(recordingAdapter());
    const target = await readyPlatformDraft(harness.baseUrl, "package-source");
    const before = await platformDraft(harness.baseUrl, target.platformProductId);
    expect(before.content.package).toMatchObject({
      weightGrams: 500,
      dimensionsCm: { length: 25, width: 15, height: 10 },
      weightSource: "generated",
      dimensionsSource: "generated",
    });

    const resubmitted = await savePlatformDraftRevision(harness.baseUrl, target.platformProductId, {
      ...before.content,
      title: { value: "Renamed necklace", source: "manual" },
    });
    expect(resubmitted.content.package).toMatchObject({
      weightSource: "generated",
      dimensionsSource: "generated",
    });

    const edited = await savePlatformDraftRevision(harness.baseUrl, target.platformProductId, {
      ...resubmitted.content,
      package: {
        ...resubmitted.content.package,
        weightGrams: 620,
        dimensionsCm: { length: 28, width: 18, height: 11 },
      },
    });
    expect(edited.content.package).toMatchObject({
      weightGrams: 620,
      dimensionsCm: { length: 28, width: 18, height: 11 },
      volumeCubicCm: 5_544,
      weightSource: "manual",
      dimensionsSource: "manual",
    });
  });

  test("refuses to confirm the publication instead of reading the platform during confirmation", async () => {
    const adapter = recordingAdapter();
    const harness = await startHarness(adapter);
    const target = await readyPlatformDraft(harness.baseUrl, "confirm-preflight");
    const draft = await platformDraft(harness.baseUrl, target.platformProductId);
    // 换成这家店铺还没有缓存过规则的类目：预检没跑过就不能确认。
    const changed = await savePlatformDraftRevision(harness.baseUrl, target.platformProductId, {
      ...draft.content,
      categoryId: "boots",
    });
    const rulesReads = (adapter.readRules as ReturnType<typeof vi.fn>).mock.calls.length;

    const response = await request(
      harness.baseUrl,
      `/v1/platform-drafts/${target.platformProductId}/publish`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "confirm-preflight-1" },
        body: JSON.stringify({
          confirmed: true, revisionId: changed.revisionId, storeIds: [target.storeId],
        }),
      },
    );

    expect(response.status).toBe(202);
    const body = await response.json() as { items: Array<Record<string, unknown>> };
    expect(body.items[0]).toMatchObject({ ok: false, code: "preflight_required" });
    // 最终确认只做数据库编排：平台规则必须在预检阶段就绪。
    expect((adapter.readRules as ReturnType<typeof vi.fn>).mock.calls.length).toBe(rulesReads);
  });

  test("publishes the collected packaging values the confirmed draft revision already binds", async () => {
    const contents: Array<Record<string, unknown>> = [];
    const adapter: PublishingPlatformAdapter = {
      platform: "aliexpress-global",
      connect: vi.fn(async () => "connected" as const),
      readRules: vi.fn(async () => rules()),
      fillAndVerify: vi.fn(async (input: Parameters<PublishingPlatformAdapter["fillAndVerify"]>[0]) => {
        contents.push(input.content as Record<string, unknown>);
        return { verified: true as const };
      }),
      submit: vi.fn(async () => ({ state: "platform_processing" as const })),
      syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
    };
    const harness = await startHarness(adapter, { withCollectionService: true });
    const store = await request(harness.baseUrl, "/v1/target-stores", {
      method: "POST", headers: { "content-type": "application/json", "idempotency-key": "store-package-enrich" },
      body: JSON.stringify({ name: "store-package-enrich", platform: "aliexpress-global" }),
    });
    const { storeId } = await store.json() as { storeId: string };
    await request(harness.baseUrl, `/v1/target-stores/${storeId}/connect`, { method: "POST" });
    await request(harness.baseUrl, `/v1/target-stores/${storeId}/rules`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "necklaces" }),
    });
    await request(harness.baseUrl, `/v1/target-stores/${storeId}/defaults`, {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        shipFrom: "US", warehouse: "default", currency: "USD",
        logisticsTemplate: "standard", serviceTemplate: "standard",
      }),
    });
    // createReadyDraft 的修订体只带标题、价格等字段：包装值必须来自草稿本身，
    // 而不是 worker 在执行阶段临时补一个运营人员没确认过的值。
    const draftId = await createReadyDraft(harness.baseUrl, storeId, "sku-package-product", "package-enrich");
    const draft = await (await request(harness.baseUrl, `/v1/drafts/${draftId}`)).json() as {
      revision: { content: { package?: unknown } };
    };
    expect(draft.revision.content.package).toEqual({
      weightGrams: 890,
      dimensionsCm: { length: 40, width: 30, height: 16 },
      volumeCubicCm: 19_200,
      weightSource: "collected_product",
      dimensionsSource: "collected_product",
    });

    await confirmDraft(harness.baseUrl, draftId, "package-enrich");
    await harness.worker.runUntilIdle();

    expect(contents[0]?.package).toEqual({
      weightGrams: 890,
      dimensionsCm: { length: 40, width: 30, height: 16 },
      volumeCubicCm: 19200,
      weightSource: "collected_product",
      dimensionsSource: "collected_product",
    });
  });
});

/** 草稿修订体的最小形状：能原样回传，也能读出绑定的包装值。 */
type DraftRevision = {
  revisionId: string;
  content: Record<string, unknown> & { package?: Record<string, unknown> };
};

/** 店铺草稿的修订列表，用来读当前绑定的包装值与来源。 */
async function draftRevisions(
  baseUrl: string,
  draftId: string,
): Promise<DraftRevision[]> {
  const response = await request(baseUrl, `/v1/drafts/${draftId}/revisions`);
  expect(response.status).toBe(200);
  const body = await response.json() as { items: DraftRevision[] };
  return body.items;
}

async function saveDraftRevision(
  baseUrl: string,
  draftId: string,
  content: Record<string, unknown>,
): Promise<DraftRevision> {
  const response = await request(baseUrl, `/v1/drafts/${draftId}/revisions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(content),
  });
  expect(response.status).toBe(201);
  const [revision] = await draftRevisions(baseUrl, draftId);
  return revision!;
}

async function platformDraft(
  baseUrl: string,
  platformProductId: string,
): Promise<DraftRevision> {
  const response = await request(baseUrl, `/v1/platform-drafts/${platformProductId}`);
  expect(response.status).toBe(200);
  return await response.json() as DraftRevision;
}

async function savePlatformDraftRevision(
  baseUrl: string,
  platformProductId: string,
  content: Record<string, unknown>,
): Promise<DraftRevision> {
  const response = await request(baseUrl, `/v1/platform-drafts/${platformProductId}/revisions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(content),
  });
  expect(response.status).toBe(201);
  return await platformDraft(baseUrl, platformProductId);
}
