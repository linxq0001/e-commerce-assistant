import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApiApp } from "../../../src/app.js";
import { createSchemaDatabase } from "../../../src/db/schema-db.js";
import { platformJobs } from "../../../src/db/schema/platform.js";
import { createIsolatedTestDatabase } from "../../helpers/test-db.js";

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
      "https://us.shein.com/Women-Suede-Clogs-Slippers-p-12345678.html,Women Suede Platform Clogs Slippers,26.99,https://img.shein.com/12345678.jpg,18,220,suede clogs",
      "https://us.shein.com/Women-Mesh-Ballet-Flats-p-87654321.html,Women Mesh Ballet Flats Soft Sole,24.50,https://img.shein.com/87654321.jpg,12,140,mesh flats",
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
    const listRunsBody = (await listRunsRes.json()) as { items: Array<{ runId: string }> };
    expect(listRunsBody.items.some((item) => item.runId === runId)).toBe(true);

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

    // 5. Patch candidate 1 to bind 1688 URL/price/weight & promote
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

    const promoteRes = await app.request(
      `/api/selection/auto-selection/candidates/${firstCand.candidateId}/promote`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      },
    );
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
      input: {
        productCode: "AUTO-SHOE-01",
      },
    });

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
});
