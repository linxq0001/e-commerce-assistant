import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApiApp } from "../../../src/app.js";
import { createSchemaDatabase } from "../../../src/db/schema-db.js";
import { enqueueJob, reclaimExpiredLeases } from "../../../src/jobs/queue.js";
import {
  ingestMarketingExecutionFailure,
  ingestMarketingExecutionResult,
  ingestMarketingInspectionResult,
  triggerReadOnlyInspectionOnFirstListing,
} from "../../../src/modules/marketing/ingestion.js";
import { resolveSkcPricingPlans } from "../../../src/modules/marketing/pricing-resolver.js";
import type { SheinOpenApiClient } from "../../../src/modules/store/openapi/types.js";
import { dispatchWorkerJobFailure } from "../../../src/worker-api/result-handlers.js";
import { createIsolatedTestDatabase } from "../../helpers/test-db.js";

describe("marketing API, 3-tier resolver, ingestion, and semi-auto safety gates", () => {
  let dbHandle: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
  let mediaDir: string;
  let app: ReturnType<typeof createApiApp>;
  const now = new Date("2026-12-31T04:00:00.000Z");

  beforeAll(async () => {
    dbHandle = await createIsolatedTestDatabase("eca_marketing_api");
    mediaDir = mkdtempSync(join(tmpdir(), "eca-mkt-media-"));
    app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      controlPlaneToken: "",
      internalApiToken: "test-internal-token",
      now: () => now,
    });

    const storeDb = createSchemaDatabase(dbHandle.ctx.pool, "store");
    const pubDb = createSchemaDatabase(dbHandle.ctx.pool, "publishing");
    const selDb = createSchemaDatabase(dbHandle.ctx.pool, "selection");

    // Seed store + Ziniao binding
    await storeDb.execute(
      `INSERT INTO stores (store_id, name, platform, platform_store_id, connection_status, created_at)
       VALUES ('store-shoe-01', '女鞋-001', 'shein-us-marketplace', 'GS1466983', 'connected', $1)`,
      [now.toISOString()],
    );
    await storeDb.execute(
      `INSERT INTO store_browser_bindings (store_id, provider, external_store_id, external_store_name, verified_at)
       VALUES ('store-shoe-01', 'ziniao', '27876245102674', '鞋01', $1)`,
      [now.toISOString()],
    );

    // Seed forwarder & selection settings
    await selDb.execute(
      `INSERT INTO forwarders (forwarder_id, name, international_freight_cny_per_kg, packing_fee_cny, operation_fee_cny, last_mile_fee_cny, enabled, created_at, updated_at)
       VALUES ('fwd-yuntu', '云途', 100, 5, 0, 42, 1, $1, $1)`,
      [now.toISOString()],
    );
    await selDb.execute(
      `INSERT INTO selection_settings (settings_id, primary_forwarder_id, updated_at)
       VALUES ('default', 'fwd-yuntu', $1)
       ON CONFLICT (settings_id) DO UPDATE SET primary_forwarder_id = 'fwd-yuntu'`,
      [now.toISOString()],
    );

    const insertSelection = async (input: {
      selectionId: string;
      productCode: string;
      sourceProductId: string | null;
      draftId: string | null;
      quoteUsd: number;
      discountRate: number;
      supplierPriceCny: number;
      planId: string;
      planName: string;
    }) => {
      await selDb.execute(
        `INSERT INTO product_selections (
          selection_id, category, product_code, supplier_product_url, supplier_price_cny,
          shipping_cost_cny, weight_kg, competitor_product_url, competitor_price_usd,
          pricing_quote_usd, pricing_discount_rate, parameters_json, calculations_json,
          recommendation_json, decision, idempotency_key, request_sha256,
          publishing_draft_id, source_product_id, forwarder_id, created_at, updated_at
        ) VALUES (
          $1, 'women_shoes', $2, 'https://detail.1688.com/offer/1.html', $3,
          0, 0.6, 'https://us.shein.com/p-1.html', 40,
          $4, $5, '{}', $6, '{}', 'selected', $7, 'sha',
          $8, $9, 'fwd-yuntu', $10, $10
        )`,
        [
          input.selectionId,
          input.productCode,
          input.supplierPriceCny,
          input.quoteUsd,
          input.discountRate,
          JSON.stringify({ totalCostCny: input.supplierPriceCny + 107 }),
          `idem-${input.selectionId}`,
          input.draftId,
          input.sourceProductId,
          now.toISOString(),
        ],
      );
      await selDb.execute(
        `INSERT INTO product_selection_forwarder_settings (
          selection_id, forwarder_id, supplier_price_cny, shipping_cost_cny, weight_kg,
          pricing_quote_usd, pricing_discount_rate, created_at, updated_at
        ) VALUES ($1, 'fwd-yuntu', $2, 0, 0.6, $3, $4, $5, $5)`,
        [input.selectionId, input.supplierPriceCny, input.quoteUsd, input.discountRate, now.toISOString()],
      );
      await selDb.execute(
        `INSERT INTO product_selection_pricing_plans (
          plan_id, selection_id, forwarder_id, name, quote_usd, discount_rate, is_current
        ) VALUES ($1, $2, 'fwd-yuntu', $3, $4, $5, 1)`,
        [input.planId, input.selectionId, input.planName, input.quoteUsd, input.discountRate],
      );
    };

    // Tier 1 target (active plan + deleted plan fallback)
    await insertSelection({
      selectionId: "sel-tier1",
      productCode: "CODE-T1",
      sourceProductId: "src-t1",
      draftId: "pp-t1",
      quoteUsd: 40.0,
      discountRate: 0.65,
      supplierPriceCny: 57,
      planId: "plan-t1",
      planName: "65% 折扣 · 10% 毛利",
    });
    // Alternate plan on sel-tier1 for quote drift diagnostic
    await selDb.execute(
      `INSERT INTO product_selection_pricing_plans (
        plan_id, selection_id, forwarder_id, name, quote_usd, discount_rate, is_current
      ) VALUES ('plan-t1-alt', 'sel-tier1', 'fwd-yuntu', '默认方案', 42.54, 0.70, 0)`,
    );

    // Tier 2 target
    await insertSelection({
      selectionId: "sel-tier2",
      productCode: "CODE-T2",
      sourceProductId: "src-t2",
      draftId: "pp-t2",
      quoteUsd: 36.0,
      discountRate: 0.75,
      supplierPriceCny: 40,
      planId: "plan-t2",
      planName: "75% 折扣 · 10% 毛利",
    });

    // Tier 3 target (product_code fallback only)
    await insertSelection({
      selectionId: "sel-tier3",
      productCode: "CODE-T3",
      sourceProductId: null,
      draftId: null,
      quoteUsd: 22.45,
      discountRate: 0.65,
      supplierPriceCny: 3.8,
      planId: "plan-t3",
      planName: "65% 折扣 · 10% 毛利",
    });

    // Seed publishing rows for Tier 1 and Tier 2
    await pubDb.execute(
      `INSERT INTO target_stores (store_id, name, platform, platform_store_id, submission_mode, connection_status, created_at)
       VALUES ('store-shoe-01', '女鞋-001', 'shein-us-marketplace', 'GS1466983', 'automatic', 'connected', $1)`,
      [now.toISOString()],
    );
    await pubDb.execute(
      `INSERT INTO platform_rule_versions (rule_version_id, store_id, category_id, parser_version, content_hash, rules_json, fetched_at)
       VALUES ('rv-m1', 'store-shoe-01', 'cat-1', 'v1', 'h1', '{}', $1)`,
      [now.toISOString()],
    );
    for (const [suffix, draftId, sourceId, spu, code] of [
      ["t1", "pp-t1", "src-t1", "SPU-T1", "CODE-T1"],
      ["t1d", "pp-t1d", "src-t1d", "SPU-T1-DELETED", "CODE-T1D"],
      ["t2", "pp-t2", "src-t2", "SPU-T2", "CODE-T2"],
    ] as const) {
      await pubDb.execute(
        `INSERT INTO placement_tasks (task_id, source_product_id, store_id, category_id, rule_version_id, status, platform_product_id, created_at)
         VALUES ($1, $2, 'store-shoe-01', 'cat-1', 'rv-m1', 'ready', $3, $4)`,
        [`task-${suffix}`, sourceId, draftId, now.toISOString()],
      );
      await pubDb.execute(
        `INSERT INTO publishing_drafts (draft_id, task_id, status, current_revision_id, created_at)
         VALUES ($1, $2, 'ready', $3, $4)`,
        [`draft-${suffix}`, `task-${suffix}`, `rev-${suffix}`, now.toISOString()],
      );
      await pubDb.execute(
        `INSERT INTO draft_revisions (revision_id, draft_id, version, rule_version_id, content_hash, content_json, created_at)
         VALUES ($1, $2, 1, 'rv-m1', 'h', '{"skus":[]}', $3)`,
        [`rev-${suffix}`, `draft-${suffix}`, now.toISOString()],
      );
      await pubDb.execute(
        `INSERT INTO publication_attempts (attempt_id, draft_id, revision_id, store_id, idempotency_key, request_hash, submission_mode, status, platform_product_id, product_code, created_at)
         VALUES ($1, $2, $3, 'store-shoe-01', $4, 'rh', 'automatic', 'published', $5, $6, $7)`,
        [`att-${suffix}`, `draft-${suffix}`, `rev-${suffix}`, `idem-pub-${suffix}`, spu, code, now.toISOString()],
      );
    }

    await pubDb.execute(
      `INSERT INTO first_listing_runs (attempt_id, store_id, spu, stage, plan_json)
       VALUES ('att-t1', 'store-shoe-01', 'SPU-T1', 'listed', $1)`,
      [JSON.stringify({ selectionId: "sel-tier1", forwarderId: "fwd-yuntu", planId: "plan-t1", quoteCents: 4000 })],
    );
    await pubDb.execute(
      `INSERT INTO first_listing_runs (attempt_id, store_id, spu, stage, plan_json)
       VALUES ('att-t1d', 'store-shoe-01', 'SPU-T1-DELETED', 'listed', $1)`,
      [
        JSON.stringify({
          selectionId: "sel-deleted",
          forwarderId: "fwd-yuntu",
          planId: "plan-deleted",
          quoteCents: 3800,
          discountRate: 0.5,
          planName: "历史50折快照",
        }),
      ],
    );
  });

  afterAll(async () => {
    await dbHandle?.cleanup();
    rmSync(mediaDir, { recursive: true, force: true });
  });

  test("3-tier DB pricing-plan resolver resolves first_listing (incl. deleted plan snapshot), publication_attempt, product_code_fallback, and unmatched", async () => {
    const pubDb = createSchemaDatabase(dbHandle.ctx.pool, "publishing");
    const selDb = createSchemaDatabase(dbHandle.ctx.pool, "selection");
    const resolved = await resolveSkcPricingPlans({
      publishingDb: pubDb,
      selectionDb: selDb,
      storeId: "store-shoe-01",
      skcs: [
        { spu: "SPU-T1", skc: "skc-t1", productCode: "CODE-T1", mainPriceUsd: 42.54 },
        { spu: "SPU-T1-DELETED", skc: "skc-t1d", productCode: "CODE-T1D", mainPriceUsd: 38.0 },
        { spu: "SPU-T2", skc: "skc-t2", productCode: "CODE-T2", mainPriceUsd: 36.0 },
        { spu: "SPU-T3", skc: "skc-t3", productCode: "CODE-T3", mainPriceUsd: 22.45 },
        { spu: "SPU-NONE", skc: "skc-none", productCode: "CODE-NONE", mainPriceUsd: 30.0 },
      ],
    });

    expect(resolved.get("skc-t1")).toMatchObject({
      matchSource: "first_listing",
      targetDropPct: 35,
      planQuoteUsd: 40.0,
    });
    expect(resolved.get("skc-t1")?.quoteDriftNote).toContain("默认方案");

    expect(resolved.get("skc-t1d")).toMatchObject({
      matchSource: "first_listing",
      targetDropPct: 50,
      planName: "历史50折快照",
      discountRate: 0.5,
    });

    expect(resolved.get("skc-t2")).toMatchObject({
      matchSource: "publication_attempt",
      targetDropPct: 25,
    });

    expect(resolved.get("skc-t3")).toMatchObject({
      matchSource: "product_code_fallback",
      targetDropPct: 35,
    });

    expect(resolved.get("skc-none")).toMatchObject({
      matchSource: "unmatched",
      targetDropPct: null,
    });
  });

  test("enforces read-only inspection, pending_approval -> approved -> execute safety gate, patch recalc, receipts, and CAPTCHA failure", async () => {
    const mktDb = createSchemaDatabase(dbHandle.ctx.pool, "marketing");
    const storeDb = createSchemaDatabase(dbHandle.ctx.pool, "store");
    const pubDb = createSchemaDatabase(dbHandle.ctx.pool, "publishing");
    const selDb = createSchemaDatabase(dbHandle.ctx.pool, "selection");

    // 1. Trigger read-only inspect via REST + dedup
    const inspectRes1 = await app.request("/api/marketing/stores/store-shoe-01/inspect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ includeOpenApi: true }),
    });
    expect(inspectRes1.status).toBe(202);
    const inspectBody1 = (await inspectRes1.json()) as { jobId: string; reused: boolean };
    expect(inspectBody1.reused).toBe(false);

    const inspectRes2 = await app.request("/api/marketing/stores/store-shoe-01/inspect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(inspectRes2.status).toBe(200);
    expect(((await inspectRes2.json()) as { reused: boolean; jobId: string }).jobId).toBe(inspectBody1.jobId);

    // Complete inspect job via ingestion (creates strictly pending_approval proposals, NO exec jobs)
    const ingested = await ingestMarketingInspectionResult({
      marketingDb: mktDb,
      storeDb,
      publishingDb: pubDb,
      selectionDb: selDb,
      jobPayload: { storeId: "store-shoe-01" },
      now,
      result: {
        storeId: "store-shoe-01",
        status: "ok",
        inspectedAt: now.toISOString(),
        skcSnapshots: [
          {
            spu: "SPU-T1",
            skc: "skc-t1",
            productCode: "CODE-T1",
            color: "黑色",
            shelfStatus: "online",
            mainPriceUsd: 42.54,
            ppPriceUsd: 21.27,
            mainInventory: 300,
            ppInventory: 1,
            totalInventory: 301,
          },
          {
            spu: "SPU-T3",
            skc: "skc-t3",
            productCode: "CODE-T3",
            color: "白色",
            shelfStatus: "online",
            mainPriceUsd: 22.45,
            ppPriceUsd: 11.23,
            mainInventory: 400,
            ppInventory: 0,
            totalInventory: 400,
          },
        ],
        discountCampaigns: [],
        platformCampaigns: [
          {
            campaignId: "34810",
            name: "平台优惠券",
            campaignType: "platform_coupon",
            status: "available",
            merchantFundedPct: 100,
            stacksWithLimitedDiscount: true,
            nonCancellable: true,
          },
          {
            campaignId: "65118",
            name: "超级爆品",
            campaignType: "platform_activity",
            status: "hosted",
            hostedCount: 50,
            eligibleCount: 50,
          },
        ],
      },
    });
    expect(ingested.proposalIds).toHaveLength(1);
    const proposalId = ingested.proposalIds[0]!;

    // Verify NO execution job was auto-enqueued
    const execJobsBefore = await dbHandle.ctx.pool.query(
      `SELECT id FROM "platform"."jobs" WHERE type = 'marketing.shein.execute_discount'`,
    );
    expect(execJobsBefore.rowCount).toBe(0);

    // Overview KPIs & 34810 skip warning
    const overviewRes = await app.request("/api/marketing/overview?storeId=store-shoe-01");
    expect(overviewRes.status).toBe(200);
    const overview = (await overviewRes.json()) as {
      kpis: {
        pendingProposalCount: number;
        skipRecommendedCampaignCount: number;
        hostedPlatformCampaignCount: number;
      };
    };
    expect(overview.kpis.pendingProposalCount).toBe(1);
    expect(overview.kpis.skipRecommendedCampaignCount).toBe(1);
    expect(overview.kpis.hostedPlatformCampaignCount).toBe(1);

    // 2. STRICT SERVER GUARD: execute MUST reject pending_approval proposal
    const forbiddenExec = await app.request(`/api/marketing/proposals/${proposalId}/execute`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dryRun: false }),
    });
    expect(forbiddenExec.status).toBe(409);
    expect(((await forbiddenExec.json()) as { code: string }).code).toBe("proposal_not_approved");

    // 3. PATCH drop % to 30% & exclude skc-t3
    const patchRes = await app.request(`/api/marketing/proposals/${proposalId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        targetDropPct: 30,
        items: [{ skc: "skc-t3", included: false }],
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = ((await patchRes.json()) as {
      proposal: { targetDropPct: number; summary: { includedSkcCount: number } };
    }).proposal;
    expect(patched.targetDropPct).toBe(30);
    expect(patched.summary.includedSkcCount).toBe(1);

    // 4. Approve (with dryRun=true) -> sets executing & enqueues execute job
    const approveRes = await app.request(`/api/marketing/proposals/${proposalId}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dryRun: true, approvedBy: "owner", enqueueExecution: true }),
    });
    expect(approveRes.status).toBe(200);
    const approvedBody = (await approveRes.json()) as {
      proposal: { status: string; dryRun: boolean };
      execution: { jobId: string; dryRun: boolean };
    };
    expect(approvedBody.proposal.status).toBe("executing");
    expect(approvedBody.execution.dryRun).toBe(true);

    // Approving twice MUST reject non-pending_approval
    const doubleApprove = await app.request(`/api/marketing/proposals/${proposalId}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(doubleApprove.status).toBe(409);

    // P0-2: duplicate /execute while executing MUST be rejected with 409
    const dupExec = await app.request(`/api/marketing/proposals/${proposalId}/execute`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dryRun: false }),
    });
    expect(dupExec.status).toBe(409);
    expect(((await dupExec.json()) as { code: string }).code).toBe("proposal_already_executing");

    // P0-2: PATCH and reject while executing MUST be rejected with 409
    const patchAfterApprove = await app.request(`/api/marketing/proposals/${proposalId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetDropPct: 20 }),
    });
    expect(patchAfterApprove.status).toBe(409);
    expect(((await patchAfterApprove.json()) as { code: string }).code).toBe("proposal_not_editable");

    const rejectWhileExecuting = await app.request(`/api/marketing/proposals/${proposalId}/reject`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: "too late" }),
    });
    expect(rejectWhileExecuting.status).toBe(409);

    // 5. Execution completion receipt ingestion (P2-3: PP row before main row -> takes Math.max)
    await ingestMarketingExecutionResult({
      marketingDb: mktDb,
      jobId: approvedBody.execution.jobId,
      jobPayload: {
        proposalId,
        storeId: "store-shoe-01",
        actionMode: "create_new",
        activityName: "#GS1466983#限时折扣#2026-12-31#降30%",
        targetDropPct: 30,
        skcs: ["skc-t1"],
      },
      result: {
        proposalId,
        storeId: "store-shoe-01",
        actionMode: "create_new",
        status: "verified",
        dryRun: false,
        needsHuman: false,
        activityId: "110602560",
        activityName: "#GS1466983#限时折扣#2026-12-31#降30%",
        submitClickCount: 1,
        preSubmitAudit: {
          passed: true,
          skcCount: 1,
          skuCount: 2,
          minDropPct: 30,
          maxDropPct: 30,
          mismatches: [],
          rows: [
            { skc: "skc-t1", sku: "pp-cn32", origUsd: 21.27, activityUsd: 14.88, dropPct: 30.04 },
            { skc: "skc-t1", sku: "main-38", origUsd: 42.54, activityUsd: 29.77, dropPct: 30.02 },
          ],
        },
        detailVerification: {
          verified: true,
          campaignStatus: "pending",
          stockMode: "unlimited",
          purchaseLimitMode: "unlimited",
          expectedSkcCount: 1,
          verifiedSkcCount: 1,
          missingSkcs: [],
          mismatchedSkcs: [],
        },
      },
      now,
    });

    const afterExec = await app.request(`/api/marketing/proposals/${proposalId}`);
    const afterExecBody = (await afterExec.json()) as {
      proposal: {
        status: string;
        resultActivityId: string;
        items: Array<{ skc: string; verifiedActivityUsd: number | null }>;
      };
    };
    expect(afterExecBody.proposal.status).toBe("executed");
    expect(afterExecBody.proposal.resultActivityId).toBe("110602560");
    // P2-3: must capture main-size 29.77, NOT PP 14.88
    expect(
      afterExecBody.proposal.items.find((i) => i.skc === "skc-t1")?.verifiedActivityUsd,
    ).toBe(29.77);

    // 6. P0-2: stale failure MUST NOT overwrite already-executed proposal
    const ignoredFailure = await ingestMarketingExecutionFailure({
      marketingDb: mktDb,
      jobId: approvedBody.execution.jobId,
      jobPayload: { proposalId },
      errorCode: "blocked_captcha",
      errorDetail: "needs_human: captcha encountered",
      now,
    });
    expect(ignoredFailure.status).toBe("ignored");
    const afterStaleFailure = await app.request(`/api/marketing/proposals/${proposalId}`);
    expect(
      ((await afterStaleFailure.json()) as { proposal: { status: string } }).proposal.status,
    ).toBe("executed");

    // 7. Read-only first_listing listed hook enqueues ONLY marketing.shein.inspect & deduplicates
    await dbHandle.ctx.pool.query(
      `UPDATE "platform"."jobs" SET status = 'succeeded' WHERE id = $1`,
      [inspectBody1.jobId],
    );
    const hook1 = await triggerReadOnlyInspectionOnFirstListing({
      appDb: dbHandle.ctx.db,
      storeDb,
      storeId: "store-shoe-01",
      spu: "SPU-NEW",
      skcNames: ["skc-new-1"],
      now,
    });
    expect(hook1.enqueued).toBe(true);
    const hook2 = await triggerReadOnlyInspectionOnFirstListing({
      appDb: dbHandle.ctx.db,
      storeDb,
      storeId: "store-shoe-01",
      spu: "SPU-NEW",
      skcNames: ["skc-new-1"],
      now,
    });
    expect(hook2.enqueued).toBe(false);
    expect(hook2.reason).toBe("already_queued");
    await dbHandle.ctx.pool.query(
      `UPDATE "platform"."jobs" SET status = 'cancelled' WHERE id = $1`,
      [hook1.jobId],
    );
  });

  test("P0-2/P1-6: concurrent double-approve enqueues once, CAPTCHA marks blocked_captcha, dry_run_verified promotes to live, and lease expiry marks uncertain", async () => {
    const mktDb = createSchemaDatabase(dbHandle.ctx.pool, "marketing");
    const storeDb = createSchemaDatabase(dbHandle.ctx.pool, "store");
    const pubDb = createSchemaDatabase(dbHandle.ctx.pool, "publishing");
    const selDb = createSchemaDatabase(dbHandle.ctx.pool, "selection");

    const seed = await ingestMarketingInspectionResult({
      marketingDb: mktDb,
      storeDb,
      publishingDb: pubDb,
      selectionDb: selDb,
      jobPayload: { storeId: "store-shoe-01" },
      now,
      result: {
        storeId: "store-shoe-01",
        status: "ok",
        inspectedAt: now.toISOString(),
        skcSnapshots: [
          {
            spu: "SPU-T1",
            skc: "skc-race-1",
            productCode: "CODE-T1",
            shelfStatus: "online",
            mainPriceUsd: 42.54,
            ppPriceUsd: 21.27,
            mainInventory: 100,
            ppInventory: 0,
            totalInventory: 100,
          },
        ],
        discountCampaigns: [],
        platformCampaigns: [],
      },
    });
    const propId = seed.proposalIds[0]!;

    // P2-2: PATCH updates risk_notes when drop % increases to >=50% (loss + high drop)
    const patchHighDrop = await app.request(`/api/marketing/proposals/${propId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetDropPct: 55 }),
    });
    expect(patchHighDrop.status).toBe(200);
    const patchedItem = ((await patchHighDrop.json()) as {
      proposal: { items: Array<{ riskNotes: string | null }> };
    }).proposal.items[0]!;
    expect(patchedItem.riskNotes).toContain("降幅 ≥50%");

    // P0-2: concurrent double-approve -> exactly one 200 and one 409
    const jobsBefore = await dbHandle.ctx.pool.query(
      `SELECT id FROM "platform"."jobs" WHERE type = 'marketing.shein.execute_discount'`,
    );
    const [r1, r2] = await Promise.all([
      app.request(`/api/marketing/proposals/${propId}/approve`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dryRun: true, enqueueExecution: true }),
      }),
      app.request(`/api/marketing/proposals/${propId}/approve`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dryRun: true, enqueueExecution: true }),
      }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const winnerBody = (await (r1.status === 200 ? r1 : r2).json()) as {
      execution: { jobId: string };
    };
    const jobsAfter = await dbHandle.ctx.pool.query(
      `SELECT id FROM "platform"."jobs" WHERE type = 'marketing.shein.execute_discount'`,
    );
    expect((jobsAfter.rowCount ?? 0) - (jobsBefore.rowCount ?? 0)).toBe(1);

    // P1-6: dry_run_verified can be explicitly promoted to live execution via POST /execute
    await ingestMarketingExecutionResult({
      marketingDb: mktDb,
      jobId: winnerBody.execution.jobId,
      jobPayload: { proposalId: propId, storeId: "store-shoe-01", actionMode: "create_new" },
      result: {
        proposalId: propId,
        storeId: "store-shoe-01",
        actionMode: "create_new",
        status: "dry_run_verified",
        dryRun: true,
        needsHuman: false,
        submitClickCount: 0,
      },
      now,
    });
    const promoteRes = await app.request(`/api/marketing/proposals/${propId}/execute`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dryRun: false }),
    });
    expect(promoteRes.status).toBe(202);
    const promoted = (await promoteRes.json()) as {
      proposal: { status: string; dryRun: boolean };
      execution: { jobId: string; dryRun: boolean };
    };
    expect(promoted.proposal.status).toBe("executing");
    expect(promoted.execution.dryRun).toBe(false);

    // P0-2: reclaimExpiredLeases invokes failure callback & flags lease_expired_uncertain
    await dbHandle.ctx.pool.query(
      `
        UPDATE "platform"."jobs"
        SET status = 'running', attempts = max_attempts, lease_expires_at = $2
        WHERE id = $1
      `,
      [promoted.execution.jobId, new Date(now.getTime() - 60_000)],
    );
    const reclaimed = await reclaimExpiredLeases(dbHandle.ctx.pool, now, {
      onJobFailed: async (job) => {
        await dispatchWorkerJobFailure(
          { marketingDb: mktDb },
          job,
          job.errorCode ?? "lease_expired",
          job.errorDetail ?? "Worker lease expired",
          now,
        );
      },
    });
    expect(reclaimed.failed).toBe(1);
    const afterLease = (await (await app.request(`/api/marketing/proposals/${propId}`)).json()) as {
      proposal: { status: string; errorCode: string | null };
    };
    expect(afterLease.proposal.status).toBe("failed");
    expect(afterLease.proposal.errorCode).toBe("lease_expired_uncertain");

    // Re-execute after lease_expired_uncertain MUST be rejected
    const retryAfterLease = await app.request(`/api/marketing/proposals/${propId}/execute`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dryRun: false }),
    });
    expect(retryAfterLease.status).toBe(409);

    // CAPTCHA failure on executing proposal transitions to blocked_captcha
    const seed2 = await ingestMarketingInspectionResult({
      marketingDb: mktDb,
      storeDb,
      publishingDb: pubDb,
      selectionDb: selDb,
      jobPayload: { storeId: "store-shoe-01", includeOpenApi: false },
      now,
      result: {
        storeId: "store-shoe-01",
        status: "ok",
        inspectedAt: now.toISOString(),
        discountCampaigns: [],
        platformCampaigns: [],
      },
    });
    // P1-3: includeOpenApi: false reused persisted store_skc_snapshots instead of wiping proposals
    expect(seed2.proposalIds).toHaveLength(1);
    const prop2 = seed2.proposalIds[0]!;
    const approve2 = await app.request(`/api/marketing/proposals/${prop2}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dryRun: false, enqueueExecution: true }),
    });
    expect(approve2.status).toBe(200);
    const exec2 = ((await approve2.json()) as { execution: { jobId: string } }).execution;
    await ingestMarketingExecutionFailure({
      marketingDb: mktDb,
      jobId: exec2.jobId,
      jobPayload: { proposalId: prop2 },
      errorCode: "blocked_captcha",
      errorDetail: "needs_human: captcha encountered",
      now,
    });
    const afterCaptcha = await app.request(`/api/marketing/proposals/${prop2}`);
    expect(((await afterCaptcha.json()) as { proposal: { status: string } }).proposal.status).toBe(
      "blocked_captcha",
    );
  });

  test("P1-1/P1-2/P1-3/P1-6: append_existing preserves SKCs/dates, enforces server safety gates, reconciles ended campaigns, and supersedes dry_run_verified", async () => {
    const mktDb = createSchemaDatabase(dbHandle.ctx.pool, "marketing");
    const storeDb = createSchemaDatabase(dbHandle.ctx.pool, "store");
    const pubDb = createSchemaDatabase(dbHandle.ctx.pool, "publishing");
    const selDb = createSchemaDatabase(dbHandle.ctx.pool, "selection");

    const origStart = "2026-12-20T12:00:00.000Z";
    const origEnd = "2027-01-18T12:00:00.000Z";
    const seeded = await ingestMarketingInspectionResult({
      marketingDb: mktDb,
      storeDb,
      publishingDb: pubDb,
      selectionDb: selDb,
      jobPayload: { storeId: "store-shoe-01" },
      now,
      result: {
        storeId: "store-shoe-01",
        status: "ok",
        inspectedAt: now.toISOString(),
        skcSnapshots: [
          {
            spu: "SPU-T1",
            skc: "skc-append-new",
            productCode: "CODE-T1",
            shelfStatus: "online",
            mainPriceUsd: 42.54,
            mainInventory: 100,
            totalInventory: 100,
          },
        ],
        discountCampaigns: [
          {
            activityId: "109737025",
            name: "#GS1466983#不限量降35%",
            status: "active",
            dropPct: 35,
            stockMode: "unlimited",
            purchaseLimitMode: "unlimited",
            startAt: origStart,
            endAt: origEnd,
            skcCount: 2,
            skcNames: ["skc-old-1", "skc-old-2"],
          },
          {
            activityId: "109737999",
            name: "#GS1466983#即将消失",
            status: "active",
            dropPct: 30,
            stockMode: "unlimited",
            purchaseLimitMode: "unlimited",
            startAt: origStart,
            endAt: origEnd,
            skcCount: 1,
            skcNames: ["skc-gone"],
          },
        ],
        platformCampaigns: [
          {
            campaignId: "34810",
            name: "平台优惠券",
            status: "available",
            merchantFundedPct: 100,
            stacksWithLimitedDiscount: true,
            nonCancellable: true,
          },
        ],
      },
    });
    const appendPropId = seeded.proposalIds[0]!;

    // P1-2: PATCH rejects drop/schedule edits on append_existing
    const badPatch = await app.request(`/api/marketing/proposals/${appendPropId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetDropPct: 40 }),
    });
    expect(badPatch.status).toBe(409);
    expect(((await badPatch.json()) as { code: string }).code).toBe(
      "append_existing_immutable_schedule_or_drop",
    );

    // P1-2: approve rejects append_existing when target campaign became limited
    await mktDb.execute(
      `UPDATE discount_campaigns SET stock_mode = 'limited' WHERE store_id = 'store-shoe-01' AND activity_id = '109737025'`,
    );
    const limitedReject = await app.request(`/api/marketing/proposals/${appendPropId}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(limitedReject.status).toBe(409);
    expect(((await limitedReject.json()) as { code: string }).code).toBe(
      "limited_stock_campaign_forbidden",
    );

    // Restore unlimited and verify >500 SKC capacity check rejects
    await mktDb.execute(
      `UPDATE discount_campaigns SET stock_mode = 'unlimited', skc_count = 500 WHERE store_id = 'store-shoe-01' AND activity_id = '109737025'`,
    );
    const overflowReject = await app.request(`/api/marketing/proposals/${appendPropId}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(overflowReject.status).toBe(409);
    expect(((await overflowReject.json()) as { code: string }).code).toBe(
      "campaign_capacity_exceeded",
    );

    // Restore count=2, approve + execute receipt -> P1-1 preserves existing SKCs and start/end dates
    await mktDb.execute(
      `UPDATE discount_campaigns SET skc_count = 2 WHERE store_id = 'store-shoe-01' AND activity_id = '109737025'`,
    );
    const okApprove = await app.request(`/api/marketing/proposals/${appendPropId}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dryRun: false, enqueueExecution: true }),
    });
    expect(okApprove.status).toBe(200);
    const okJobId = ((await okApprove.json()) as { execution: { jobId: string } }).execution.jobId;
    await ingestMarketingExecutionResult({
      marketingDb: mktDb,
      jobId: okJobId,
      jobPayload: {
        proposalId: appendPropId,
        storeId: "store-shoe-01",
        actionMode: "append_existing",
        targetActivityId: "109737025",
        targetDropPct: 35,
        plannedStartAt: now.toISOString(),
        plannedEndAt: "2027-01-29T00:00:00.000Z",
        skcs: ["skc-append-new"],
      },
      result: {
        proposalId: appendPropId,
        storeId: "store-shoe-01",
        actionMode: "append_existing",
        status: "verified",
        dryRun: false,
        needsHuman: false,
        activityId: "109737025",
        submitClickCount: 1,
        detailVerification: {
          verified: true,
          campaignStatus: "active",
          stockMode: "unlimited",
          purchaseLimitMode: "unlimited",
          expectedSkcCount: 3,
          verifiedSkcCount: 3,
          missingSkcs: [],
          mismatchedSkcs: [],
        },
      },
      now,
    });
    const campAfter = await mktDb.queryOne<{
      skcNamesJson: string[];
      startAt: Date | string;
      endAt: Date | string;
    }>(
      `SELECT skc_names_json AS "skcNamesJson", start_at AS "startAt", end_at AS "endAt" FROM discount_campaigns WHERE store_id = 'store-shoe-01' AND activity_id = '109737025'`,
    );
    expect(campAfter?.skcNamesJson).toEqual(["skc-old-1", "skc-old-2", "skc-append-new"]);
    expect(new Date(campAfter!.startAt).toISOString()).toBe(origStart);
    expect(new Date(campAfter!.endAt).toISOString()).toBe(origEnd);

    // P1-3: fresh inspect reconciles missing campaigns (109737999 & 34810) as ended
    // and P1-6 supersedes dry_run_verified proposals
    await mktDb.execute(
      `INSERT INTO discount_proposals (proposal_id, store_id, action_mode, status, activity_name, target_drop_pct, dry_run)
       VALUES ('prop-dry-old', 'store-shoe-01', 'create_new', 'dry_run_verified', 'old-dry', 35, TRUE)`,
    );
    await ingestMarketingInspectionResult({
      marketingDb: mktDb,
      storeDb,
      publishingDb: pubDb,
      selectionDb: selDb,
      jobPayload: { storeId: "store-shoe-01", includeOpenApi: false },
      now,
      result: {
        storeId: "store-shoe-01",
        status: "ok",
        inspectedAt: now.toISOString(),
        discountCampaigns: [],
        platformCampaigns: [],
      },
    });
    const goneDiscount = await mktDb.queryOne<{ status: string }>(
      `SELECT status FROM discount_campaigns WHERE store_id = 'store-shoe-01' AND activity_id = '109737999'`,
    );
    const gonePlatform = await mktDb.queryOne<{ status: string }>(
      `SELECT status FROM platform_campaigns WHERE store_id = 'store-shoe-01' AND campaign_id = '34810'`,
    );
    const dryOld = await mktDb.queryOne<{ status: string }>(
      `SELECT status FROM discount_proposals WHERE proposal_id = 'prop-dry-old'`,
    );
    expect(goneDiscount?.status).toBe("ended");
    expect(gonePlatform?.status).toBe("ended");
    expect(dryOld?.status).toBe("superseded");

    // P1-3: failedSpuCount > 0 upserts without deleting existing SKCs
    await storeDb.execute(
      `INSERT INTO store_openapi_credentials (store_id, provider, open_key_id, secret_key, environment, authorized_at, updated_at)
       VALUES ('store-shoe-01', 'shein-openapi', 'k1', 's1', 'prod', $1, $1)
       ON CONFLICT (store_id) DO NOTHING`,
      [now.toISOString()],
    );
    await ingestMarketingInspectionResult({
      marketingDb: mktDb,
      storeDb,
      publishingDb: pubDb,
      selectionDb: selDb,
      sheinOpenApi: {
        env: "prod",
        readOnlineSkcSnapshots: async () => ({
          scannedAt: now.toISOString(),
          expectedSpuCount: 2,
          scannedSpuCount: 1,
          failedSpuCount: 1,
          items: [
            {
              spu: "SPU-PARTIAL",
              skc: "skc-partial-new",
              productCode: "CODE-P",
              title: "Partial",
              color: "红",
              imageUrl: "",
              shelfStatus: "online",
              firstShelfTime: null,
              mainPriceUsd: 35,
              ppPriceUsd: 17.5,
              mainInventory: 10,
              ppInventory: 0,
              totalInventory: 10,
              regularSizePricesUsd: [35],
              skus: [],
            },
          ],
        }),
      } as unknown as SheinOpenApiClient,
      jobPayload: { storeId: "store-shoe-01", includeOpenApi: true },
      now,
      result: {
        storeId: "store-shoe-01",
        status: "ok",
        inspectedAt: now.toISOString(),
        discountCampaigns: [],
        platformCampaigns: [],
      },
    });
    const skcAfterPartial = await mktDb.query<{ skc: string }>(
      `SELECT skc FROM store_skc_snapshots WHERE store_id = 'store-shoe-01' ORDER BY skc`,
    );
    expect(skcAfterPartial.map((r) => r.skc)).toEqual(["skc-append-new", "skc-partial-new"]);

    // P1-3: OpenAPI error during /api/worker/jobs/:id/complete fails job with domain_sync_failed (not succeeded)
    const failApp = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      controlPlaneToken: "",
      internalApiToken: "test-internal-token",
      sheinOpenApi: {
        env: "prod",
        readOnlineSkcSnapshots: async () => {
          throw new Error("openapi_503_boom");
        },
      } as unknown as SheinOpenApiClient,
      now: () => now,
    });
    const inspectJob = await enqueueJob(dbHandle.ctx.db, {
      type: "marketing.shein.inspect",
      capability: "ziniao",
      maxAttempts: 1,
      payload: { storeId: "store-shoe-01", includeOpenApi: true },
    });
    await dbHandle.ctx.pool.query(
      `UPDATE "platform"."jobs" SET status = 'running', worker_id = 'w-test', attempts = 1 WHERE id = $1`,
      [inspectJob.id],
    );
    const completeRes = await failApp.request(`/api/worker/jobs/${inspectJob.id}/complete`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-internal-token": "test-internal-token",
      },
      body: JSON.stringify({
        workerId: "w-test",
        result: {
          storeId: "store-shoe-01",
          status: "ok",
          inspectedAt: now.toISOString(),
          discountCampaigns: [],
          platformCampaigns: [],
        },
      }),
    });
    expect(completeRes.status).toBeGreaterThanOrEqual(500);
    const jobAfter = await dbHandle.ctx.pool.query<{ status: string; error_code: string }>(
      `SELECT status, error_code FROM "platform"."jobs" WHERE id = $1`,
      [inspectJob.id],
    );
    expect(jobAfter.rows[0]?.status).toBe("failed");
    expect(jobAfter.rows[0]?.error_code).toBe("domain_sync_failed");
  });

  test("P2-4: Tier 1 resolver prefers snapshot quoteCents/100 when snapshotDiscountRate is present", async () => {
    const pubDb = createSchemaDatabase(dbHandle.ctx.pool, "publishing");
    const selDb = createSchemaDatabase(dbHandle.ctx.pool, "selection");
    await pubDb.execute(
      `INSERT INTO first_listing_runs (attempt_id, store_id, spu, stage, plan_json)
       VALUES ('att-t2', 'store-shoe-01', 'SPU-SNAP-DRIFT', 'listed', $1)`,
      [
        JSON.stringify({
          selectionId: "sel-tier1",
          forwarderId: "fwd-yuntu",
          planId: "plan-t1",
          quoteCents: 3900,
          discountRate: 0.6,
          planName: "上架时快照",
        }),
      ],
    );
    const resolved = await resolveSkcPricingPlans({
      publishingDb: pubDb,
      selectionDb: selDb,
      storeId: "store-shoe-01",
      skcs: [{ spu: "SPU-SNAP-DRIFT", skc: "skc-snap", productCode: "CODE-T1", mainPriceUsd: 39.0 }],
    });
    expect(resolved.get("skc-snap")).toMatchObject({
      discountRate: 0.6,
      targetDropPct: 40,
      planQuoteUsd: 39.0,
    });
  });

  test("P1-R1: stale create_new proposals roll forward on PATCH/approve/execute while explicit past start and expired seamless_renewal still reject", async () => {
    const mktDb = createSchemaDatabase(dbHandle.ctx.pool, "marketing");
    const storeDb = createSchemaDatabase(dbHandle.ctx.pool, "store");
    const pubDb = createSchemaDatabase(dbHandle.ctx.pool, "publishing");
    const selDb = createSchemaDatabase(dbHandle.ctx.pool, "selection");

    const inspectTime = new Date(now.getTime() - 45 * 60_000);
    const staleCreate = await ingestMarketingInspectionResult({
      marketingDb: mktDb,
      storeDb,
      publishingDb: pubDb,
      selectionDb: selDb,
      jobPayload: { storeId: "store-shoe-01", includeOpenApi: false },
      now: inspectTime,
      result: {
        storeId: "store-shoe-01",
        status: "ok",
        inspectedAt: inspectTime.toISOString(),
        discountCampaigns: [],
        platformCampaigns: [],
      },
    });
    const stalePropId = staleCreate.proposalIds[0]!;
    const beforeRow = await mktDb.queryOne<{ plannedStartAt: Date | string }>(
      `SELECT planned_start_at AS "plannedStartAt" FROM discount_proposals WHERE proposal_id = $1`,
      [stalePropId],
    );
    expect(new Date(beforeRow!.plannedStartAt).getTime()).toBeLessThan(now.getTime());

    // Explicit PATCH with a past plannedStartAt MUST still be rejected with 400 invalid_schedule_window
    const explicitPastPatch = await app.request(`/api/marketing/proposals/${stalePropId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        plannedStartAt: new Date(now.getTime() - 60_000).toISOString(),
      }),
    });
    expect(explicitPastPatch.status).toBe(400);
    expect(((await explicitPastPatch.json()) as { code: string }).code).toBe(
      "invalid_schedule_window",
    );

    // PATCH drop % (no explicit plannedStartAt) succeeds and rolls plannedStartAt/plannedEndAt forward
    const patchRolledRes = await app.request(`/api/marketing/proposals/${stalePropId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetDropPct: 32 }),
    });
    expect(patchRolledRes.status).toBe(200);
    const patchRolled = ((await patchRolledRes.json()) as {
      proposal: { targetDropPct: number; plannedStartAt: string; plannedEndAt: string };
    }).proposal;
    expect(patchRolled.targetDropPct).toBe(32);
    expect(Date.parse(patchRolled.plannedStartAt)).toBe(now.getTime() + 15 * 60_000);
    expect(Date.parse(patchRolled.plannedEndAt)).toBe(
      now.getTime() + 15 * 60_000 + 29 * 86_400_000,
    );

    // Make it stale again (simulate >30 min waiting before approve)
    const olderStart = new Date(now.getTime() - 30 * 60_000).toISOString();
    const olderEnd = new Date(now.getTime() - 30 * 60_000 + 29 * 86_400_000).toISOString();
    await mktDb.execute(
      `UPDATE discount_proposals SET planned_start_at = $2, planned_end_at = $3, activity_name = '#GS1466983#限时折扣#2026-12-30#降32%' WHERE proposal_id = $1`,
      [stalePropId, olderStart, olderEnd],
    );

    const approveDryRes = await app.request(`/api/marketing/proposals/${stalePropId}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dryRun: true, enqueueExecution: true }),
    });
    expect(approveDryRes.status).toBe(200);
    const dryBody = (await approveDryRes.json()) as {
      proposal: { plannedStartAt: string; activityName: string };
      execution: { jobId: string };
    };
    expect(Date.parse(dryBody.proposal.plannedStartAt)).toBe(now.getTime() + 15 * 60_000);
    expect(dryBody.proposal.activityName).toContain("2026-12-30");

    // Ingest dry_run_verified, push schedule back into the past again, and promote via POST /execute
    await ingestMarketingExecutionResult({
      marketingDb: mktDb,
      jobId: dryBody.execution.jobId,
      jobPayload: { proposalId: stalePropId, storeId: "store-shoe-01", actionMode: "create_new" },
      result: {
        proposalId: stalePropId,
        storeId: "store-shoe-01",
        actionMode: "create_new",
        status: "dry_run_verified",
        dryRun: true,
        needsHuman: false,
        submitClickCount: 0,
      },
      now,
    });
    await mktDb.execute(
      `UPDATE discount_proposals SET planned_start_at = $2, planned_end_at = $3 WHERE proposal_id = $1`,
      [stalePropId, olderStart, olderEnd],
    );
    const promoteRes = await app.request(`/api/marketing/proposals/${stalePropId}/execute`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dryRun: false }),
    });
    expect(promoteRes.status).toBe(202);
    const promoted = (await promoteRes.json()) as {
      proposal: { status: string; plannedStartAt: string; plannedEndAt: string };
      execution: { jobId: string };
    };
    expect(promoted.proposal.status).toBe("executing");
    expect(Date.parse(promoted.proposal.plannedStartAt)).toBe(now.getTime() + 15 * 60_000);
    const jobPayloadRow = await dbHandle.ctx.pool.query<{ payload: { plannedStartAt: string; plannedEndAt: string } }>(
      `SELECT payload FROM "platform"."jobs" WHERE id = $1`,
      [promoted.execution.jobId],
    );
    expect(Date.parse(jobPayloadRow.rows[0]!.payload.plannedStartAt)).toBe(
      now.getTime() + 15 * 60_000,
    );

    // Polish Note 1: domain_sync_failed on execute_discount transitions proposal out of executing to failed
    await dbHandle.ctx.pool.query(
      `UPDATE "platform"."jobs" SET status = 'running', worker_id = 'w-exec', attempts = 1 WHERE id = $1`,
      [promoted.execution.jobId],
    );
    const badCompleteRes = await app.request(
      `/api/worker/jobs/${promoted.execution.jobId}/complete`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-internal-token": "test-internal-token",
        },
        body: JSON.stringify({
          workerId: "w-exec",
          result: {
            proposalId: stalePropId,
            storeId: "store-shoe-01",
            actionMode: "create_new",
            status: "NOT_A_VALID_STATUS",
          },
        }),
      },
    );
    expect(badCompleteRes.status).toBeGreaterThanOrEqual(400);
    const failedPropRes = await app.request(`/api/marketing/proposals/${stalePropId}`);
    const failedProp = ((await failedPropRes.json()) as {
      proposal: { status: string; errorCode: string | null };
    }).proposal;
    expect(failedProp.status).toBe("failed");
    expect(failedProp.errorCode).toBe("domain_sync_failed");
    const retryAfterFail = await app.request(`/api/marketing/proposals/${stalePropId}/execute`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dryRun: false }),
    });
    expect(retryAfterFail.status).toBe(409);

    // Expired seamless_renewal sourceEndAt MUST still be strictly rejected with 409
    await mktDb.execute(
      `
        INSERT INTO discount_campaigns (store_id, activity_id, name, status, stock_mode, purchase_limit_mode, end_at, skc_count, skc_names_json)
        VALUES ('store-shoe-01', '105063999', '#GS1466983#已过期原活动', 'active', 'unlimited', 'unlimited', $1, 1, '["skc-exp"]'::jsonb)
        ON CONFLICT (store_id, activity_id) DO UPDATE SET end_at = excluded.end_at
      `,
      [new Date(now.getTime() - 60_000).toISOString()],
    );
    await mktDb.execute(
      `
        INSERT INTO discount_proposals (proposal_id, store_id, action_mode, status, activity_name, source_activity_id, target_drop_pct, duration_days, planned_start_at, planned_end_at)
        VALUES ('prop-expired-renewal', 'store-shoe-01', 'seamless_renewal', 'pending_approval', 'exp-renewal', '105063999', 50, 29, $1, $2)
      `,
      [olderStart, olderEnd],
    );
    await mktDb.execute(
      `
        INSERT INTO discount_proposal_items (proposal_id, skc, spu, included, target_drop_pct)
        VALUES ('prop-expired-renewal', 'skc-exp', 'SPU-EXP', TRUE, 50)
      `,
    );
    const expiredRenewalApprove = await app.request(
      `/api/marketing/proposals/prop-expired-renewal/approve`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dryRun: false }),
      },
    );
    expect(expiredRenewalApprove.status).toBe(409);
    expect(((await expiredRenewalApprove.json()) as { code: string }).code).toBe(
      "seamless_renewal_source_expired",
    );
  });
});
