import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApiApp } from "../../../src/app.js";
import { createSchemaDatabase } from "../../../src/db/schema-db.js";
import {
  ingestMarketingExecutionFailure,
  ingestMarketingExecutionResult,
  ingestMarketingInspectionResult,
  triggerReadOnlyInspectionOnFirstListing,
} from "../../../src/modules/marketing/ingestion.js";
import { resolveSkcPricingPlans } from "../../../src/modules/marketing/pricing-resolver.js";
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

    // 4. Approve (with dryRun=true) -> sets approved & enqueues execute job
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
    expect(approvedBody.proposal.status).toBe("approved");
    expect(approvedBody.execution.dryRun).toBe(true);

    // Approving twice MUST reject non-pending_approval
    const doubleApprove = await app.request(`/api/marketing/proposals/${proposalId}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(doubleApprove.status).toBe(409);

    // 5. Execution completion receipt ingestion
    await ingestMarketingExecutionResult({
      marketingDb: mktDb,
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
          skuCount: 1,
          minDropPct: 30,
          maxDropPct: 30,
          mismatches: [],
          rows: [{ skc: "skc-t1", origUsd: 42.54, activityUsd: 29.77, dropPct: 30.02 }],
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
      proposal: { status: string; resultActivityId: string };
    };
    expect(afterExecBody.proposal.status).toBe("executed");
    expect(afterExecBody.proposal.resultActivityId).toBe("110602560");

    // 6. CAPTCHA failure ingestion marks blocked_captcha
    await ingestMarketingExecutionFailure({
      marketingDb: mktDb,
      jobPayload: { proposalId },
      errorCode: "blocked_captcha",
      errorDetail: "needs_human: captcha encountered",
      now,
    });
    const afterCaptcha = await app.request(`/api/marketing/proposals/${proposalId}`);
    expect(((await afterCaptcha.json()) as { proposal: { status: string } }).proposal.status).toBe(
      "blocked_captcha",
    );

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
  });
});
