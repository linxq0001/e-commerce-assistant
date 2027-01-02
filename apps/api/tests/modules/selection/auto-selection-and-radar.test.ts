import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createApiApp } from "../../../src/app.js";
import { createSchemaDatabase } from "../../../src/db/schema-db.js";
import { platformJobs } from "../../../src/db/schema/platform.js";
import { createIsolatedTestDatabase } from "../../helpers/test-db.js";
import { selectBestForwarderForCandidate } from "../../../src/modules/selection/auto-selection-store.js";

function verifiedShoe(productId: string) {
  return {
    productId, sales: "近30天成交100双", target: "黑色 36", exact: true, dropship: true,
    singlePair: true, dispatch48h: true, packedWeight: true, unitPrice: true, freight: true, inStock: true,
  };
}

describe("auto-selection & radar Hono modules", () => {
  let mediaDir = "";
  let dbHandle: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;

  beforeAll(async () => {
    mediaDir = await mkdtemp(join(tmpdir(), "eca-radar-media-"));
    dbHandle = await createIsolatedTestDatabase("eca_auto_radar_test");
  });

  afterAll(async () => {
    await dbHandle?.cleanup();
    if (mediaDir) await rm(mediaDir, { recursive: true, force: true });
  });

  test("imports competitors CSV, manages runs/candidates, and promotes/rejects cleanly", async () => {
    const now = new Date("2026-10-15T10:00:00.000Z");
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      now: () => now,
    });

    // 1. Import competitors CSV -> creates run & candidates
    const csvText = [
      "url,title,priceUsd,imageUrl,reviews,sales,keyword",
      "https://us.shein.com/Women-Suede-Clogs-Slippers-p-12345678.html,Women Suede Platform Clogs Slippers,,https://img.shein.com/12345678.jpg,18,220,suede clogs",
      "https://us.shein.com/Women-Mesh-Ballet-Flats-p-87654321.html,Women Mesh Ballet Flats Soft Sole,,https://img.shein.com/87654321.jpg,12,140,mesh flats",
    ].join("\n");

    const importRes = await app.request("/api/selection/auto-selection/runs/import-competitors", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ csvText }),
    });
    expect(importRes.status).toBe(201);
    const importBody = (await importRes.json()) as {
      item: { runId: string; status: string };
    };
    const runId = importBody.item.runId;
    expect(runId).toBeTruthy();

    // 2. List & get run
    const listRunsRes = await app.request("/api/selection/auto-selection/runs?limit=10");
    expect(listRunsRes.status).toBe(200);
    const listRunsBody = (await listRunsRes.json()) as {
      items: Array<{ runId: string; pendingCount?: number }>;
      total: number;
      hasMore: boolean;
    };
    expect(listRunsBody.items.some((item) => item.runId === runId)).toBe(true);
    expect(listRunsBody.total).toBeGreaterThanOrEqual(1);
    expect(typeof listRunsBody.hasMore).toBe("boolean");

    const filteredRunsRes = await app.request(
      "/api/selection/auto-selection/runs?limit=1&offset=0&status=queued,running",
    );
    expect(filteredRunsRes.status).toBe(200);
    const filteredRunsBody = (await filteredRunsRes.json()) as {
      items: Array<{ runId: string }>;
      total: number;
      hasMore: boolean;
    };
    expect(filteredRunsBody.items.length).toBeLessThanOrEqual(1);

    const getRunRes = await app.request(`/api/selection/auto-selection/runs/${runId}`);
    expect(getRunRes.status).toBe(200);
    expect(await getRunRes.json()).toMatchObject({ item: { runId } });

    // 3. Cancel run & test resume transition from paused_auth
    const cancelRes = await app.request(`/api/selection/auto-selection/runs/${runId}/cancel`, {
      method: "POST",
    });
    expect(cancelRes.status).toBe(200);
    expect(await cancelRes.json()).toMatchObject({ item: { runId, status: "cancelled" } });

    const selectionDb = createSchemaDatabase(dbHandle.ctx.pool, "selection");
    await selectionDb.execute(
      `UPDATE auto_selection_runs SET status = 'paused_auth', pause_platform = 'shein' WHERE run_id = $1`,
      [runId],
    );
    const resumeRes = await app.request(`/api/selection/auto-selection/runs/${runId}/resume`, {
      method: "POST",
    });
    expect(resumeRes.status).toBe(200);
    expect(await resumeRes.json()).toMatchObject({ item: { runId, status: "running" } });

    // 4. List candidates
    const listCandsRes = await app.request(
      `/api/selection/auto-selection/candidates?runId=${encodeURIComponent(runId)}&limit=20`,
    );
    expect(listCandsRes.status).toBe(200);
    const candsBody = (await listCandsRes.json()) as {
      items: Array<{ candidateId: string; competitorProductId: string }>;
    };
    expect(candsBody.items).toHaveLength(2);
    const firstCand = candsBody.items[0]!;
    const secondCand = candsBody.items[1]!;

    const unchanged = await app.request(`/api/selection/auto-selection/candidates/${firstCand.candidateId}`, {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ competitorPriceUsd: 25, priceManuallyVerified: true }),
    });
    expect(await unchanged.json()).toMatchObject({ item: { priceEstimated: true } });

    // 5. Patch candidate 1 to bind 1688 URL/price/weight & supplierMatches, then promote
    const patchRes = await app.request(
      `/api/selection/auto-selection/candidates/${firstCand.candidateId}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          supplierProductUrl: "https://detail.1688.com/offer/777888999000.html",
          supplierPriceCny: 36,
          shippingCostCny: 0,
          weightKg: 0.45,
          productCode: "AUTO-SHOE-01",
          supplierMatches: [
            {
              productId: "777888999000",
              canonicalUrl: "https://detail.1688.com/offer/777888999000.html",
              title: "Primary match",
              priceCny: 36,
            },
            {
              productId: "777888999001",
              canonicalUrl: "https://detail.1688.com/offer/777888999001.html",
              title: "Backup match 1",
              priceCny: 37,
            },
            {
              productId: "777888999002",
              canonicalUrl: "https://detail.1688.com/offer/777888999002.html",
              title: "Backup match 2",
              priceCny: 38,
            },
          ],
        }),
      },
    );
    expect(patchRes.status).toBe(200);
    expect(await patchRes.json()).toMatchObject({
      item: {
        candidateId: firstCand.candidateId,
        supplierPriceCny: 36,
        weightKg: 0.45,
      },
    });

    for (const action of ["promote", "reject"]) {
      const blocked = await app.request(`/api/selection/auto-selection/candidates/${firstCand.candidateId}/${action}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ batch: true }),
      });
      expect(blocked.status).toBe(409);
    }
    await dbHandle.ctx.pool.query(
      `UPDATE selection.auto_selection_candidates SET ai_score_detail_json =
        jsonb_set(ai_score_detail_json::jsonb, '{vlm}', '{"status":"completed","matchLevel":"exact"}')::text
        WHERE candidate_id = $1`, [firstCand.candidateId],
    );
    const switchSource = async (body: object) => {
      const res = await app.request(`/api/selection/auto-selection/candidates/${firstCand.candidateId}`, {
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      expect(res.status).toBe(200);
      return res.json();
    };
    expect(await switchSource({ supplierProductUrl: "https://detail.1688.com/offer/777888999001.html", supplierPriceCny: 24 }))
      .not.toMatchObject({ item: { aiScoreDetail: { vlm: { matchLevel: "exact" } } } });
    expect(await switchSource({ selectedSupplierIndex: 1 }))
      .toMatchObject({ item: { aiScoreDetail: { vlm: { matchLevel: "exact" } } } });
    const wrongSource = await app.request(`/api/selection/auto-selection/candidates/${firstCand.candidateId}`, {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ shoeVerification: verifiedShoe("777888999001") }),
    });
    expect(wrongSource.status).toBe(409);
    const verify = await app.request(`/api/selection/auto-selection/candidates/${firstCand.candidateId}`, {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ shoeVerification: verifiedShoe("777888999000") }),
    });
    expect(verify.status).toBe(200);
    expect(await verify.json()).toMatchObject({ item: {
      priceEstimated: true, moq: 1, aiScoreDetail: { gateFailures: [] },
      currentPricingPlan: { discountRate: 0.65 },
    } });
    await switchSource({ selectedSupplierIndex: 0 });
    expect(await switchSource({ selectedSupplierIndex: 1, supplierPriceCny: 37, shippingCostCny: 6, weightKg: 0.75 }))
      .toMatchObject({ item: {
        aiScoreDetail: { gateFailures: ["GATE_SHOE_REVIEW_REQUIRED"] },
        supplierMatches: [expect.anything(), { shoeVerification: { unitPrice: false, freight: false, packedWeight: false } }],
      } });
    await switchSource({ supplierPriceCny: 36, shippingCostCny: 0, weightKg: 0.45, shoeVerification: verifiedShoe("777888999000") });
    vi.stubEnv("SHEIN_US_SHOE_STORE_IDS", "s1,s2,s3,s4,s5,s6,s7");
    const promoteRes = await app.request(
      `/api/selection/auto-selection/candidates/${firstCand.candidateId}/promote`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    vi.unstubAllEnvs();
    expect(promoteRes.status).toBe(201);
    const promoteBody = (await promoteRes.json()) as {
      candidate: { candidateId: string; reviewStatus: string; promotedSelectionId: string };
      selection: { selectionId: string };
    };
    expect(promoteBody.candidate.reviewStatus).toBe("promoted");
    expect(promoteBody.candidate.promotedSelectionId).toBe(promoteBody.selection.selectionId);

    // Verify product_selections record created via formal API
    const getSelectionRes = await app.request(
      `/api/selection/product-selections/${promoteBody.selection.selectionId}`,
    );
    expect(getSelectionRes.status).toBe(200);
    expect(await getSelectionRes.json()).toMatchObject({
      selectionId: promoteBody.selection.selectionId,
      decision: "selected",
      backupSupplierProductUrls: [],
      input: {
        productCode: "AUTO-SHOE-01",
      },
    });

    const db4 = createSchemaDatabase(dbHandle.ctx.pool, "selection");
    const collection = {
      createBatch: vi.fn(async () => ({ batchId: "unexpected" })),
      getBatch: async (batchId: string) => ({ batchId, status: "succeeded", items: [{ status: "succeeded", sourceProductId: "actual" }] }),
    };
    const claimed = vi.fn(async (sourceProductId: string, platform: string, key: string) => ({
      items: [{ sourceProductId, platform, draftId: key, platformProductId: key, existing: false }],
    }));
    const { processProductSelectionPublishing } = await import("../../../src/modules/selection/product-selection.js");
    const tick = () => processProductSelectionPublishing(db4, now, collection, { claimPublishingDraft: claimed });
    await Promise.all([tick(), tick()]);
    await tick();
    expect(collection.createBatch).not.toHaveBeenCalled();
    expect(claimed).toHaveBeenCalledTimes(7);
    expect(new Set(claimed.mock.calls.map(c => c[2])).size).toBe(7);

    const reviewShoeDraft = vi.fn(async (_draft:string, store:string, revision?:string) => {
      if (revision && store==="s2") throw new Error("模拟超时");
      return revision ? {ok:true,attemptId:"attempt-"+store,detail:"已提交"} : {ok:true,revisionId:"v1",detail:"通过"};
    });
    const api = createApiApp({dbCtx:dbHandle.ctx,mediaDir,selectionCollectionPort:collection,
      selectionPublishingPort:{claimPublishingDraft:claimed,reviewShoeDraft,
        shoeAttempt:async()=>({status:"published",detail:"已发布"})}});
    const act = (action:string,storeId:string,confirmed=false,revisionId="v1") =>
      api.request(`/api/selection/product-selections/${promoteBody.selection.selectionId}/shoe-publishing`,{
        method:"POST", headers:{"content-type":"application/json"},body:JSON.stringify({action,storeId,confirmed,revisionId}),
      });
    expect((await act("publish","s1",true)).status).toBe(409);
    expect((await act("preflight","s1")).status).toBe(200);
    expect((await act("publish","s1")).status).toBe(409);
    expect((await act("publish","s1",true,"old")).status).toBe(409);
    expect(reviewShoeDraft).toHaveBeenCalledTimes(1);
    const confirmed=await Promise.all([act("publish","s1",true),act("publish","s1",true)]);
    expect(confirmed.map(r=>r.status).sort()).toEqual([200,409]);
    expect(reviewShoeDraft).toHaveBeenCalledTimes(2);
    expect(await (await act("refresh","s1")).json()).toMatchObject({publishing:{result:{
      stores:expect.arrayContaining([expect.objectContaining({storeId:"s1",status:"published"})])}}});
    await act("preflight","s2");
    expect(await (await act("publish","s2",true)).json()).toMatchObject({publishing:{result:{
      stores:expect.arrayContaining([expect.objectContaining({storeId:"s2",status:"unknown"})])}}});
    expect((await act("publish","s2",true)).status).toBe(409);
    expect(claimed).toHaveBeenCalledTimes(7);

    // 6. Reject second candidate
    const rejectRes = await app.request(
      `/api/selection/auto-selection/candidates/${secondCand.candidateId}/reject`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason: "temporary", cooldownDays: 14 }),
      },
    );
    expect(rejectRes.status).toBe(200);
    expect(await rejectRes.json()).toMatchObject({
      item: {
        candidateId: secondCand.candidateId,
        reviewStatus: "rejected",
        rejectionReason: "temporary",
      },
    });

    // 7. Delete run: blocked while running (409), succeeds after cancel (200), 404 thereafter
    const deleteRunningRes = await app.request(
      `/api/selection/auto-selection/runs/${encodeURIComponent(runId)}`,
      { method: "DELETE" },
    );
    expect(deleteRunningRes.status).toBe(409);

    const cancelBeforeDeleteRes = await app.request(
      `/api/selection/auto-selection/runs/${encodeURIComponent(runId)}/cancel`,
      { method: "POST" },
    );
    expect(cancelBeforeDeleteRes.status).toBe(200);

    const deleteRes = await app.request(
      `/api/selection/auto-selection/runs/${encodeURIComponent(runId)}`,
      { method: "DELETE" },
    );
    expect(deleteRes.status).toBe(200);
    expect(await deleteRes.json()).toMatchObject({
      runId,
      deletedCandidates: 2,
    });

    const getDeletedRes = await app.request(
      `/api/selection/auto-selection/runs/${encodeURIComponent(runId)}`,
    );
    expect(getDeletedRes.status).toBe(404);

    const deleteMissingRes = await app.request(
      "/api/selection/auto-selection/runs/non-existent-run-id",
      { method: "DELETE" },
    );
    expect(deleteMissingRes.status).toBe(404);

    // 8. Batch delete: skips running/queued, cleans up cancelled/failed via mode
    const seedBatchRes = await app.request("/api/selection/auto-selection/runs/import-competitors", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        category: "women_shoes",
        competitors: [
          {
            productId: "batch-del-1",
            canonicalUrl: "https://us.shein.com/product-p-999001.html",
            title: "Batch Delete Test Shoe",
            priceUsd: 29.99,
            reviewCount: 12,
            mainImageUrl: "https://img.example.com/999001.jpg",
            isNewArrival: true,
          },
        ],
      }),
    });
    expect(seedBatchRes.status).toBe(201);
    const batchRunId = ((await seedBatchRes.json()) as { item: { runId: string } }).item.runId;

    const batchSkipRes = await app.request("/api/selection/auto-selection/runs/batch-delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ runIds: [batchRunId] }),
    });
    expect(batchSkipRes.status).toBe(200);
    expect(await batchSkipRes.json()).toMatchObject({
      deletedRunIds: [],
      skippedRunIds: [batchRunId],
      deletedCandidates: 0,
    });

    await app.request(`/api/selection/auto-selection/runs/${encodeURIComponent(batchRunId)}/cancel`, {
      method: "POST",
    });
    const protectedBatch = await app.request("/api/selection/auto-selection/runs/batch-delete", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "failed_or_cancelled" }),
    });
    expect(await protectedBatch.json()).toMatchObject({ skippedRunIds: [batchRunId], deletedCandidates: 0 });
    await dbHandle.ctx.pool.query(
      "UPDATE selection.auto_selection_candidates SET review_status = 'rejected' WHERE run_id = $1", [batchRunId],
    );
    const setStatus = (status: string) => dbHandle.ctx.pool.query(
      "UPDATE selection.auto_selection_runs SET status = $1 WHERE run_id = $2", [status, batchRunId],
    );
    await setStatus("paused_auth");
    const paused = await app.request("/api/selection/auto-selection/runs/batch-delete", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ runIds: [batchRunId] }),
    });
    expect(await paused.json()).toMatchObject({ skippedRunIds: [batchRunId], deletedCandidates: 0 });
    await setStatus("cancelled");
    const batchCleanRes = await app.request("/api/selection/auto-selection/runs/batch-delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "failed_or_cancelled" }),
    });
    expect(batchCleanRes.status).toBe(200);
    const batchCleanBody = (await batchCleanRes.json()) as {
      deletedRunIds: string[];
      deletedCandidates: number;
    };
    expect(batchCleanBody.deletedRunIds).toContain(batchRunId);
    expect(batchCleanBody.deletedCandidates).toBeGreaterThanOrEqual(1);
  });

  test("manages radar strategy packs, CSV signals, risk rules, watchlist, job queue & in-process calibration", async () => {
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      now: () => now,
    });

    // 1. Default strategy pack seeded + custom pack create/update
    const listPacksRes = await app.request("/api/selection/radar/strategy-packs");
    expect(listPacksRes.status).toBe(200);
    const listPacksBody = (await listPacksRes.json()) as {
      items: Array<{ id: string; config: { categoryCode: string } }>;
    };
    expect(listPacksBody.items.some((p) => p.id === "shein-us-women-shoes")).toBe(true);

    const createPackRes = await app.request("/api/selection/radar/strategy-packs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        displayName: "SHEIN US 女靴专项",
        categoryCode: "women_boots",
        minNetMarginPct: 22,
      }),
    });
    expect(createPackRes.status).toBe(201);
    const createdPack = (await createPackRes.json()) as { id: string };
    expect(createdPack.id).toBe("shein-us-women-boots");

    const updatePackRes = await app.request(`/api/selection/radar/strategy-packs/${createdPack.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        returnBufferRate: 0.14,
        categoryScope: { searchAnchorTerm: "women boots" },
      }),
    });
    expect(updatePackRes.status).toBe(200);
    expect(await updatePackRes.json()).toMatchObject({
      id: createdPack.id,
      config: { returnBufferRate: 0.14 },
    });

    // 2. Import CSV signals & rebuild niches
    const signalCsv = [
      "rank,original_search_term,translation,category,search_popularity,search_growth_rate",
      "1,womens suede clogs,女士麂皮穆勒拖鞋,Women Shoes,15000,140%",
      "2,platform shearling clogs,女士厚底毛绒勃肯鞋,Women Shoes,12000,120%",
    ].join("\n");

    const importSigRes = await app.request("/api/selection/radar/signals/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        strategyPackId: "shein-us-women-shoes",
        csvText: signalCsv,
      }),
    });
    expect(importSigRes.status).toBe(201);
    const importSigBody = (await importSigRes.json()) as {
      nicheCount: number;
      snapshot: { id: string };
    };
    expect(importSigBody.nicheCount).toBeGreaterThan(0);

    const nichesRes = await app.request(
      "/api/selection/radar/niches?strategyPackId=shein-us-women-shoes",
    );
    expect(nichesRes.status).toBe(200);
    const nichesBody = (await nichesRes.json()) as { items: Array<{ id: string }> };
    expect(nichesBody.items.length).toBeGreaterThan(0);

    // 3. Risk rules CRUD
    const createRuleRes = await app.request("/api/selection/radar/risk-rules", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        strategyPackId: "shein-us-women-shoes",
        ruleType: "trademark_term",
        pattern: "acme_luxury_brand",
        severity: "block",
      }),
    });
    expect(createRuleRes.status).toBe(201);
    const createdRule = (await createRuleRes.json()) as { id: string };

    const listRulesRes = await app.request(
      "/api/selection/radar/risk-rules?strategyPackId=shein-us-women-shoes",
    );
    expect(listRulesRes.status).toBe(200);
    const listRulesBody = (await listRulesRes.json()) as { items: Array<{ id: string }> };
    expect(listRulesBody.items.some((r) => r.id === createdRule.id)).toBe(true);

    const deleteRuleRes = await app.request(`/api/selection/radar/risk-rules/${createdRule.id}`, {
      method: "DELETE",
    });
    expect(deleteRuleRes.status).toBe(200);
    expect(await deleteRuleRes.json()).toEqual({ deleted: true });

    // 4. 1688 Supplier Watchlist CRUD
    const createSupRes = await app.request("/api/selection/radar/supplier-watchlist", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        strategyPackId: "shein-us-women-shoes",
        supplierName: "温州精品女鞋厂",
        supplierUrl: "https://shop123.1688.com",
        reliabilityTier: "gold",
      }),
    });
    expect(createSupRes.status).toBe(201);
    const createdSup = (await createSupRes.json()) as { id: string };

    const listSupRes = await app.request(
      "/api/selection/radar/supplier-watchlist?strategyPackId=shein-us-women-shoes",
    );
    expect(listSupRes.status).toBe(200);
    const listSupBody = (await listSupRes.json()) as { items: Array<{ id: string }> };
    expect(listSupBody.items.some((s) => s.id === createdSup.id)).toBe(true);

    const deleteSupRes = await app.request(
      `/api/selection/radar/supplier-watchlist/${createdSup.id}`,
      { method: "DELETE" },
    );
    expect(deleteSupRes.status).toBe(200);
    expect(await deleteSupRes.json()).toEqual({ deleted: true });

    // 5. Watchlist enroll + snapshot + timeline
    const enrollRes = await app.request("/api/selection/radar/watchlist/enroll", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        strategyPackId: "shein-us-women-shoes",
        title: "Watched Platform Clogs",
        productUrl: "https://us.shein.com/Watched-Platform-Clogs-p-55667788.html",
        priceUsd: 29.99,
        reviewCount: 15,
        rating: 4.8,
      }),
    });
    expect(enrollRes.status).toBe(201);
    const enrolled = (await enrollRes.json()) as { candidateId: string };

    const snapRes = await app.request("/api/selection/radar/watchlist/snapshots", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        candidateId: enrolled.candidateId,
        observedDate: today,
        priceUsd: 28.99,
        rating: 4.85,
        reviewCount: 22,
      }),
    });
    expect(snapRes.status).toBe(201);

    const timelineRes = await app.request(
      "/api/selection/radar/watchlist/timeline?strategyPackId=shein-us-women-shoes",
    );
    expect(timelineRes.status).toBe(200);
    const timelineBody = (await timelineRes.json()) as {
      items: Array<{ candidateId: string }>;
    };
    expect(timelineBody.items.some((t) => t.candidateId === enrolled.candidateId)).toBe(true);

    // 6. Cloud-to-Local-Agent job queue: /signals/refresh & /runs/pull
    const refreshRes = await app.request("/api/selection/radar/signals/refresh", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ strategyPackId: "shein-us-women-shoes" }),
    });
    expect(refreshRes.status).toBe(202);
    const refreshBody = (await refreshRes.json()) as {
      queued: boolean;
      jobId: string;
      status: string;
      requiredCapabilities: string[];
    };
    expect(refreshBody).toMatchObject({
      queued: true,
      status: "queued",
      requiredCapabilities: ["ziniao"],
    });

    const pullRes = await app.request("/api/selection/radar/runs/pull", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ strategyPackId: "shein-us-women-shoes", limit: 5 }),
    });
    expect(pullRes.status).toBe(202);
    const pullBody = (await pullRes.json()) as {
      queued: boolean;
      jobId: string;
      status: string;
      requiredCapabilities: string[];
    };
    expect(pullBody).toMatchObject({
      queued: true,
      status: "queued",
      requiredCapabilities: ["1688", "shein"],
    });

    const refreshJobs = await dbHandle.ctx.db
      .select()
      .from(platformJobs)
      .where(eq(platformJobs.id, refreshBody.jobId));
    expect(refreshJobs[0]).toMatchObject({
      id: refreshBody.jobId,
      type: "selection.radar.command",
      capability: "ziniao",
    });

    const getJobRes = await app.request(`/api/control-plane/jobs/${refreshBody.jobId}`);
    expect(getJobRes.status).toBe(200);
    const getJobBody = (await getJobRes.json()) as { job: { id: string; status: string } };
    expect(getJobBody.job).toMatchObject({
      id: refreshBody.jobId,
      status: "queued",
    });

    const missingJobRes = await app.request(
      "/api/control-plane/jobs/00000000-0000-0000-0000-000000000000",
    );
    expect(missingJobRes.status).toBe(404);

    const invalidJobRes = await app.request("/api/control-plane/jobs/not-a-uuid");
    expect(invalidJobRes.status).toBe(404);

    const pullJobs = await dbHandle.ctx.db
      .select()
      .from(platformJobs)
      .where(eq(platformJobs.id, pullBody.jobId))
      .orderBy(desc(platformJobs.createdAt));
    expect(pullJobs[0]).toMatchObject({
      id: pullBody.jobId,
      type: "selection.radar.command",
      capability: "1688",
    });

    // 7. In-process settlement calibration proposal generation
    const calibRes = await app.request("/api/selection/radar/calibration/proposals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        strategyPackId: "shein-us-women-shoes",
        periodStart: thirtyDaysAgo,
        periodEnd: today,
      }),
    });
    expect(calibRes.status).toBe(201);
    expect(await calibRes.json()).toMatchObject({
      strategyPackId: "shein-us-women-shoes",
      status: "pending",
    });
  });

  test("shoe promotion keeps the task forwarder despite a conflicting request", async () => {
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      now: () => new Date("2026-10-16T10:00:00.000Z"),
    });

    const createPrimaryRes = await app.request("/api/selection/forwarders", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "主货代测试",
        internationalFreightCnyPerKg: 80,
        packingFeeCny: 2,
        operationFeeCny: 4,
        lastMileFeeCny: 42,
      }),
    });
    expect(createPrimaryRes.status).toBe(201);
    const primaryFwd = (await createPrimaryRes.json()) as { forwarderId: string };

    const createCheapRes = await app.request("/api/selection/forwarders", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "低价货代测试",
        internationalFreightCnyPerKg: 60,
        packingFeeCny: 1,
        operationFeeCny: 1,
        lastMileFeeCny: 35,
      }),
    });
    expect(createCheapRes.status).toBe(201);
    const cheapFwd = (await createCheapRes.json()) as { forwarderId: string };

    const setPrimaryRes = await app.request("/api/selection/primary-forwarder", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ forwarderId: primaryFwd.forwarderId }),
    });
    expect(setPrimaryRes.status).toBe(200);

    const selectionDb = createSchemaDatabase(dbHandle.ctx.pool, "selection");
    const picked = await selectBestForwarderForCandidate(selectionDb, {
      category: "women_shoes",
      competitorPriceUsd: 29.99,
      supplierPriceCny: 25,
      shippingCostCny: 5,
      weightKg: 0.45,
    });
    expect(picked?.forwarderId).toBe(primaryFwd.forwarderId);

    const csvText = [
      "url,title,priceUsd,imageUrl,reviews,sales,keyword",
      "https://us.shein.com/Women-Primary-Fwd-A-p-11112222.html,Women Primary Forwarder Shoe A,29.99,https://img.shein.com/11112222.jpg,10,100,primary shoe a",
      "https://us.shein.com/Women-Primary-Fwd-B-p-33334444.html,Women Primary Forwarder Shoe B,29.99,https://img.shein.com/33334444.jpg,10,100,primary shoe b",
    ].join("\n");
    const importRes = await app.request("/api/selection/auto-selection/runs/import-competitors", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ csvText }),
    });
    expect(importRes.status).toBe(201);
    const { item: run } = (await importRes.json()) as { item: { runId: string } };

    const candsRes = await app.request(
      `/api/selection/auto-selection/candidates?runId=${encodeURIComponent(run.runId)}&limit=10`,
    );
    expect(candsRes.status).toBe(200);
    const { items: cands } = (await candsRes.json()) as { items: Array<{ candidateId: string }> };
    const candA = cands[0]!;
    const candB = cands[1]!;

    // A conflicting draft must not override the task forwarder.
    for (const [idx, cand] of [candA, candB].entries()) {
      const offerId = idx === 0 ? "999000111222" : "999000333444";
      const patchRes = await app.request(
        `/api/selection/auto-selection/candidates/${cand.candidateId}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            supplierProductUrl: `https://detail.1688.com/offer/${offerId}.html`,
            supplierPriceCny: 25,
            shippingCostCny: 5,
            weightKg: 0.45,
            forwarderId: cheapFwd.forwarderId,
            shoeVerification: verifiedShoe(offerId),
          }),
        },
      );
      expect(patchRes.status).toBe(200);
    }

    // Promoting without explicit forwarderId must use the configured primary forwarder
    const promoteDefaultRes = await app.request(
      `/api/selection/auto-selection/candidates/${candA.candidateId}/promote`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    expect(promoteDefaultRes.status).toBe(201);
    const promoteDefaultBody = (await promoteDefaultRes.json()) as {
      candidate: { forwarderId: string };
      selection: { selectionId: string; forwarder: { forwarderId: string } };
    };
    expect(promoteDefaultBody.candidate.forwarderId).toBe(primaryFwd.forwarderId);
    expect(promoteDefaultBody.selection.forwarder.forwarderId).toBe(primaryFwd.forwarderId);

    // Promotion must use the same task forwarder as recalculation.
    const promoteExplicitRes = await app.request(
      `/api/selection/auto-selection/candidates/${candB.candidateId}/promote`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ forwarderId: cheapFwd.forwarderId }),
      },
    );
    expect(promoteExplicitRes.status).toBe(201);
    const promoteExplicitBody = (await promoteExplicitRes.json()) as {
      candidate: { forwarderId: string };
      selection: { selectionId: string; forwarder: { forwarderId: string } };
    };
    expect(promoteExplicitBody.candidate.forwarderId).toBe(primaryFwd.forwarderId);
    expect(promoteExplicitBody.selection.forwarder.forwarderId).toBe(primaryFwd.forwarderId);
  });
});
