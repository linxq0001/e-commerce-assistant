import {
  marketingExecuteDiscountJobResultSchema,
  marketingInspectJobResultSchema,
  type MarketingRiskFlag,
  type ScrapedSkcSnapshot,
} from "@commerce/contracts";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { AppDatabase } from "../../db/pool.js";
import { platformJobs } from "../../db/schema/platform.js";
import type { SchemaDatabase } from "../../db/schema-db.js";
import { enqueueJob } from "../../jobs/queue.js";
import type { SheinOpenApiClient } from "../store/openapi/types.js";
import { getStore, getStoreBrowserBinding, getStoreOpenApiCredentials } from "../store/stores.js";
import {
  classifyPlatformCampaignRisk,
  DEFAULT_FALLBACK_DROP_PCT,
} from "./pricing-engine.js";
import { resolveSkcPricingPlans } from "./pricing-resolver.js";
import {
  generateDiscountProposals,
  type ProposalCampaignInput,
  type ProposalSkcInput,
} from "./proposal-engine.js";
import {
  insertGeneratedProposals,
  listRawStoreSkcSnapshots,
  reconcileMissingDiscountCampaigns,
  reconcileMissingPlatformCampaigns,
  replaceStoreSkcSnapshots,
  supersedePendingProposals,
  upsertDiscountCampaigns,
  upsertPlatformCampaigns,
  upsertStoreSkcSnapshots,
  type UpsertSkcSnapshotInput,
} from "./store.js";

const SHEIN_LA_TIMEZONE = "America/Los_Angeles";

function getLaOffsetMinutes(utcDate: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: SHEIN_LA_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(utcDate);
  const pick = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const rawHour = pick("hour");
  const hour = rawHour === 24 ? 0 : rawHour;
  const asUtcMs = Date.UTC(
    pick("year"),
    pick("month") - 1,
    pick("day"),
    hour,
    pick("minute"),
    pick("second"),
  );
  return Math.round((asUtcMs - utcDate.getTime()) / 60_000);
}

function parseLaDateTimeToIso(raw: string | null | undefined): string | null {
  const text = (raw ?? "").trim();
  if (!text) return null;
  if (/[zZ]|[+-]\d{2}:\d{2}$/.test(text)) {
    const ms = Date.parse(text);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  const match = /^(\d{4})[-/](\d{2})[-/](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(text);
  if (!match) {
    const ms = Date.parse(text);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  const [, y, m, d, hh, mm, ss = "00"] = match;
  const naiveUtcMs = Date.UTC(
    Number(y),
    Number(m) - 1,
    Number(d),
    Number(hh),
    Number(mm),
    Number(ss),
  );
  const pass1 = new Date(naiveUtcMs - getLaOffsetMinutes(new Date(naiveUtcMs)) * 60_000);
  const resolvedMs = naiveUtcMs - getLaOffsetMinutes(pass1) * 60_000;
  return Number.isFinite(resolvedMs) ? new Date(resolvedMs).toISOString() : null;
}

function toIsoOrNull(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : [];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export interface IngestMarketingInspectionInput {
  marketingDb: SchemaDatabase;
  storeDb?: SchemaDatabase;
  publishingDb?: SchemaDatabase;
  selectionDb?: SchemaDatabase;
  sheinOpenApi?: SheinOpenApiClient;
  jobPayload: Record<string, unknown>;
  result: Record<string, unknown>;
  now: Date;
}

/**
 * Ingests a strictly read-only `marketing.shein.inspect` job completion:
 * - Refreshes on-shelf SKC snapshots via OpenAPI (or payload fallback)
 * - Runs the 3-tier pricing-plan resolver
 * - Mirrors SellerHub discount & platform campaigns (with stacking coupon risk flags)
 * - Supersedes old `pending_approval` proposals and creates fresh `pending_approval` proposals
 *
 * NEVER creates `approved` proposals and NEVER enqueues discount execution jobs.
 */
export async function ingestMarketingInspectionResult(
  input: IngestMarketingInspectionInput,
): Promise<{
  status: string;
  skcCount: number;
  discountCampaignCount: number;
  platformCampaignCount: number;
  proposalIds: string[];
}> {
  const parsed = marketingInspectJobResultSchema.parse({
    ...input.result,
    storeId: asString(input.result.storeId) ?? asString(input.jobPayload.storeId) ?? "",
    inspectedAt: asString(input.result.inspectedAt) ?? input.now.toISOString(),
  });

  if (parsed.status !== "ok") {
    return {
      status: parsed.status,
      skcCount: 0,
      discountCampaignCount: 0,
      platformCampaignCount: 0,
      proposalIds: [],
    };
  }

  const storeId = parsed.storeId;
  const includeOpenApi = input.jobPayload.includeOpenApi !== false;
  let storeCode = storeId;
  let rawSkcs: ScrapedSkcSnapshot[] = parsed.skcSnapshots ?? [];
  let hasFreshSnapshots = Array.isArray(parsed.skcSnapshots) && parsed.skcSnapshots.length > 0;
  let failedSpuCount = 0;

  if (input.storeDb) {
    const store = await getStore(input.storeDb, storeId).catch(() => null);
    if (store) {
      storeCode = store.platformStoreId || store.name || storeId;
    }
    if (includeOpenApi && input.sheinOpenApi) {
      const creds = await getStoreOpenApiCredentials(input.storeDb, storeId).catch(() => null);
      if (creds && creds.environment === input.sheinOpenApi.env && input.sheinOpenApi.readOnlineSkcSnapshots) {
        const openApiSnapshots = await input.sheinOpenApi.readOnlineSkcSnapshots(creds);
        failedSpuCount = openApiSnapshots.failedSpuCount ?? 0;
        hasFreshSnapshots = true;
        rawSkcs = openApiSnapshots.items.map((item) => ({
          spu: item.spu,
          skc: item.skc,
          productCode: item.productCode,
          title: item.title,
          color: item.color,
          imageUrl: item.imageUrl,
          shelfStatus: item.shelfStatus,
          firstShelfTime: item.firstShelfTime,
          mainPriceUsd: item.mainPriceUsd,
          ppPriceUsd: item.ppPriceUsd,
          mainInventory: item.mainInventory,
          ppInventory: item.ppInventory,
          totalInventory: item.totalInventory,
          regularSizePricesUsd: item.regularSizePricesUsd,
        }));
      }
    }
  }

  let snapshotInputs: UpsertSkcSnapshotInput[] = [];
  if (hasFreshSnapshots) {
    const resolvedPlans =
      input.publishingDb && input.selectionDb && rawSkcs.length > 0
        ? await resolveSkcPricingPlans({
            publishingDb: input.publishingDb,
            selectionDb: input.selectionDb,
            storeId,
            skcs: rawSkcs.map((skc) => ({
              spu: skc.spu,
              skc: skc.skc,
              productCode: skc.productCode,
              mainPriceUsd: skc.mainPriceUsd,
            })),
          })
        : new Map();

    snapshotInputs = rawSkcs.map((skc) => {
      const plan = resolvedPlans.get(skc.skc);
      return {
        storeId,
        skc: skc.skc,
        spu: skc.spu,
        productCode: skc.productCode,
        title: skc.title,
        color: skc.color,
        imageUrl: skc.imageUrl,
        shelfStatus: skc.shelfStatus,
        firstShelfTime: skc.firstShelfTime ?? null,
        mainPriceUsd: skc.mainPriceUsd,
        ppPriceUsd: skc.ppPriceUsd ?? null,
        mainInventory: skc.mainInventory,
        ppInventory: skc.ppInventory,
        totalInventory: skc.totalInventory,
        regularSizePricesUsd: skc.regularSizePricesUsd,
        matchedSelectionId: plan?.selectionId ?? null,
        matchedPlanId: plan?.planId ?? null,
        matchedPlanName: plan?.planName ?? null,
        matchedPlanQuoteUsd: plan?.planQuoteUsd ?? null,
        matchedDiscountRate: plan?.discountRate ?? null,
        targetDropPct: plan?.targetDropPct ?? null,
        matchSource: plan?.matchSource ?? "unmatched",
        totalCostCny: plan?.totalCostCny ?? null,
        quoteDriftNote: plan?.quoteDriftNote ?? null,
        capturedAt: input.now,
      };
    });
  } else {
    const persisted = await listRawStoreSkcSnapshots(input.marketingDb, storeId);
    snapshotInputs = persisted.map((row) => ({
      storeId: row.storeId,
      skc: row.skc,
      spu: row.spu,
      productCode: row.productCode,
      title: row.title,
      color: row.color,
      imageUrl: row.imageUrl,
      shelfStatus: row.shelfStatus,
      firstShelfTime: row.firstShelfTime,
      mainPriceUsd: row.mainPriceUsd,
      ppPriceUsd: row.ppPriceUsd,
      mainInventory: row.mainInventory,
      ppInventory: row.ppInventory,
      totalInventory: row.totalInventory,
      regularSizePricesUsd: row.regularSizePricesUsd,
      matchedSelectionId: row.matchedSelectionId,
      matchedPlanId: row.matchedPlanId,
      matchedPlanName: row.matchedPlanName,
      matchedPlanQuoteUsd: row.matchedPlanQuoteUsd,
      matchedDiscountRate: row.matchedDiscountRate,
      targetDropPct: row.targetDropPct,
      matchSource: row.matchSource,
      totalCostCny: row.totalCostCny,
      quoteDriftNote: row.quoteDriftNote,
      capturedAt: new Date(row.capturedAt),
    }));
  }

  const discountCampaignInputs = parsed.discountCampaigns.map((c) => {
    const skcNames = [
      ...new Set([
        ...c.skcNames,
        ...c.skcDetails.map((d) => d.skc),
      ].filter(Boolean)),
    ];
    return {
      storeId,
      activityId: c.activityId,
      name: c.name,
      status: c.status,
      toolId: c.toolId || "30",
      dropPct: c.dropPct,
      stockMode: c.stockMode,
      purchaseLimitMode: c.purchaseLimitMode,
      startAt: c.startAt ?? null,
      endAt: c.endAt ?? null,
      skcCount: Math.max(c.skcCount, skcNames.length),
      skcNames,
      skcDetails: c.skcDetails,
      detailUrl: c.detailUrl ?? null,
      syncedAt: input.now,
    };
  });

  const platformCampaignInputs = parsed.platformCampaigns.map((c) => {
    const risk = classifyPlatformCampaignRisk({
      campaignId: c.campaignId,
      name: c.name,
      campaignType: c.campaignType,
      status: c.status,
      merchantFundedPct: c.merchantFundedPct ?? null,
      stacksWithLimitedDiscount: c.stacksWithLimitedDiscount,
      nonCancellable: c.nonCancellable,
    });
    return {
      storeId,
      campaignId: c.campaignId,
      name: c.name,
      campaignType: c.campaignType,
      status: c.status,
      hostedCount: c.hostedCount ?? null,
      eligibleCount: c.eligibleCount ?? null,
      merchantFundedPct: c.merchantFundedPct ?? null,
      stacksWithLimitedDiscount: c.stacksWithLimitedDiscount,
      nonCancellable: c.nonCancellable,
      startAt: c.startAt ?? null,
      endAt: c.endAt ?? null,
      recommendation: risk.recommendation,
      riskFlags: risk.riskFlags,
      riskReason: risk.riskReason,
      rawJson: c.rawSummary ?? {},
      syncedAt: input.now,
    };
  });

  const proposalSkcs: ProposalSkcInput[] = snapshotInputs.map((s) => ({
    skc: s.skc,
    spu: s.spu,
    productCode: s.productCode,
    color: s.color,
    title: s.title,
    shelfStatus: s.shelfStatus,
    mainPriceUsd: s.mainPriceUsd,
    ppPriceUsd: s.ppPriceUsd,
    mainInventory: s.mainInventory,
    ppInventory: s.ppInventory,
    totalInventory: s.totalInventory,
    matchedPlanId: s.matchedPlanId,
    matchedPlanName: s.matchedPlanName,
    matchedPlanQuoteUsd: s.matchedPlanQuoteUsd,
    matchedDiscountRate: s.matchedDiscountRate,
    planTargetDropPct: s.targetDropPct ?? (s.matchSource === "unmatched" ? DEFAULT_FALLBACK_DROP_PCT : null),
    matchSource: s.matchSource,
    totalCostCny: s.totalCostCny,
    quoteDriftNote: s.quoteDriftNote,
  }));

  const proposalCampaigns: ProposalCampaignInput[] = discountCampaignInputs.map((c) => ({
    activityId: c.activityId,
    name: c.name,
    status: c.status,
    dropPct: c.dropPct,
    stockMode: c.stockMode,
    purchaseLimitMode: c.purchaseLimitMode,
    startAt: c.startAt,
    endAt: c.endAt,
    skcCount: c.skcCount,
    skcNames: c.skcNames,
  }));

  const generated = generateDiscountProposals({
    storeCode,
    skcSnapshots: proposalSkcs,
    campaigns: proposalCampaigns,
    now: input.now,
  });

  const proposalIds = await input.marketingDb.transaction(async (tx) => {
    if (hasFreshSnapshots && snapshotInputs.length > 0) {
      if (failedSpuCount > 0) {
        await upsertStoreSkcSnapshots(tx, snapshotInputs);
      } else {
        await replaceStoreSkcSnapshots(tx, storeId, snapshotInputs);
      }
    }
    if (discountCampaignInputs.length > 0) {
      await upsertDiscountCampaigns(tx, discountCampaignInputs);
    }
    await reconcileMissingDiscountCampaigns(
      tx,
      storeId,
      discountCampaignInputs.map((c) => c.activityId),
      input.now,
    );
    if (platformCampaignInputs.length > 0) {
      await upsertPlatformCampaigns(tx, platformCampaignInputs);
    }
    await reconcileMissingPlatformCampaigns(
      tx,
      storeId,
      platformCampaignInputs.map((c) => c.campaignId),
      input.now,
    );
    await supersedePendingProposals(tx, storeId, input.now);
    return await insertGeneratedProposals(tx, storeId, generated, input.now);
  });

  return {
    status: "ok",
    skcCount: snapshotInputs.length,
    discountCampaignCount: discountCampaignInputs.length,
    platformCampaignCount: platformCampaignInputs.length,
    proposalIds,
  };
}

export async function ingestMarketingExecutionResult(input: {
  marketingDb: SchemaDatabase;
  jobId?: string;
  jobPayload: Record<string, unknown>;
  result: Record<string, unknown>;
  now: Date;
}): Promise<{ proposalId: string; status: string }> {
  const parsed = marketingExecuteDiscountJobResultSchema.parse({
    ...input.result,
    proposalId: asString(input.result.proposalId) ?? asString(input.jobPayload.proposalId) ?? "",
    storeId: asString(input.result.storeId) ?? asString(input.jobPayload.storeId) ?? "",
    actionMode: asString(input.result.actionMode) ?? asString(input.jobPayload.actionMode) ?? "create_new",
  });

  const nextStatus =
    parsed.status === "verified"
      ? "executed"
      : parsed.status === "dry_run_verified"
        ? "dry_run_verified"
        : parsed.status === "blocked_captcha"
          ? "blocked_captcha"
          : "failed";
  const timestamp = input.now.toISOString();
  const jobIdFilter = input.jobId ?? null;
  let applied = false;

  await input.marketingDb.transaction(async (tx) => {
    const updateRes = await tx.execute(
      `
        UPDATE discount_proposals
        SET
          status = $2,
          dry_run = $3,
          result_activity_id = COALESCE($4, result_activity_id),
          receipt_json = $5::jsonb,
          error_code = $6,
          error_detail = $7,
          executed_at = CASE WHEN $2 IN ('executed', 'dry_run_verified') THEN $8 ELSE executed_at END,
          updated_at = $8
        WHERE proposal_id = $1
          AND status IN ('approved', 'executing')
          AND ($9::text IS NULL OR execution_job_id IS NULL OR execution_job_id = $9)
      `,
      [
        parsed.proposalId,
        nextStatus,
        parsed.dryRun,
        parsed.activityId ?? null,
        JSON.stringify(parsed),
        parsed.errorCode ?? null,
        parsed.errorDetail ?? null,
        timestamp,
        jobIdFilter,
      ],
    );
    if (updateRes.rowCount !== 1) {
      return;
    }
    applied = true;

    if (parsed.preSubmitAudit?.rows?.length) {
      const priceBySkc = new Map<string, number>();
      for (const row of parsed.preSubmitAudit.rows) {
        const prev = priceBySkc.get(row.skc);
        if (prev === undefined || row.activityUsd > prev) {
          priceBySkc.set(row.skc, row.activityUsd);
        }
      }
      const missingSet = new Set(parsed.detailVerification?.missingSkcs ?? []);
      const mismatchedSet = new Set(parsed.detailVerification?.mismatchedSkcs ?? []);
      for (const [skc, activityUsd] of priceBySkc.entries()) {
        const verified =
          parsed.status === "verified"
            ? !missingSet.has(skc) && !mismatchedSet.has(skc)
            : null;
        await tx.execute(
          `
            UPDATE discount_proposal_items
            SET verified = COALESCE($3, verified), verified_activity_usd = $4
            WHERE proposal_id = $1 AND skc = $2
          `,
          [parsed.proposalId, skc, verified, activityUsd],
        );
      }
    }

    if (parsed.status === "verified" && parsed.activityId) {
      const skcs = Array.isArray(input.jobPayload.skcs)
        ? input.jobPayload.skcs.filter((s): s is string => typeof s === "string")
        : [];
      const targetDropPct =
        typeof input.jobPayload.targetDropPct === "number" ? input.jobPayload.targetDropPct : null;
      const existingCampaign = await tx.queryOne<{
        name: string | null;
        dropPct: number | null;
        startAt: Date | string | null;
        endAt: Date | string | null;
        skcCount: number | null;
        skcNamesJson: unknown;
        skcDetailsJson: unknown;
      }>(
        `
          SELECT
            name,
            drop_pct AS "dropPct",
            start_at AS "startAt",
            end_at AS "endAt",
            skc_count AS "skcCount",
            skc_names_json AS "skcNamesJson",
            skc_details_json AS "skcDetailsJson"
          FROM discount_campaigns
          WHERE store_id = $1 AND activity_id = $2
        `,
        [parsed.storeId, parsed.activityId],
      );

      const existingSkcNames = asStringArray(existingCampaign?.skcNamesJson);
      const detailSkcNames = asStringArray(parsed.detailVerification?.skcNames);
      const mergedSkcNames =
        parsed.actionMode === "append_existing"
          ? [...new Set([...existingSkcNames, ...detailSkcNames, ...skcs])]
          : detailSkcNames.length > 0
            ? [...new Set([...detailSkcNames, ...skcs])]
            : skcs;

      const existingDetails = Array.isArray(existingCampaign?.skcDetailsJson)
        ? existingCampaign.skcDetailsJson
        : [];
      const newDetails = parsed.preSubmitAudit?.rows ?? [];
      let mergedSkcDetails: unknown[] = newDetails;
      if (parsed.actionMode === "append_existing" && existingDetails.length > 0) {
        const bySkc = new Map<string, unknown>();
        for (const item of existingDetails) {
          const rec = asRecord(item);
          const skc = asString(rec.skc);
          if (skc) bySkc.set(skc, item);
        }
        for (const item of newDetails) {
          bySkc.set(item.skc, item);
        }
        mergedSkcDetails = [...bySkc.values()];
      }

      const detailStartIso = parseLaDateTimeToIso(parsed.detailVerification?.startLa);
      const detailEndIso = parseLaDateTimeToIso(parsed.detailVerification?.endLa);
      const existingStartIso = toIsoOrNull(existingCampaign?.startAt);
      const existingEndIso = toIsoOrNull(existingCampaign?.endAt);
      const fallbackStartIso = parsed.plannedStartAt ?? asString(input.jobPayload.plannedStartAt) ?? null;
      const fallbackEndIso = parsed.plannedEndAt ?? asString(input.jobPayload.plannedEndAt) ?? null;

      await upsertDiscountCampaigns(tx, [
        {
          storeId: parsed.storeId,
          activityId: parsed.activityId,
          name:
            parsed.activityName
            ?? existingCampaign?.name
            ?? asString(input.jobPayload.activityName)
            ?? parsed.activityId,
          status:
            parsed.detailVerification?.campaignStatus
            ?? (parsed.actionMode === "seamless_renewal" ? "pending" : "active"),
          toolId: "30",
          dropPct: targetDropPct ?? existingCampaign?.dropPct ?? null,
          stockMode: parsed.detailVerification?.stockMode ?? "unlimited",
          purchaseLimitMode: parsed.detailVerification?.purchaseLimitMode ?? "unlimited",
          startAt:
            parsed.actionMode === "append_existing"
              ? (detailStartIso ?? existingStartIso ?? fallbackStartIso)
              : (detailStartIso ?? fallbackStartIso ?? existingStartIso),
          endAt:
            parsed.actionMode === "append_existing"
              ? (detailEndIso ?? existingEndIso ?? fallbackEndIso)
              : (detailEndIso ?? fallbackEndIso ?? existingEndIso),
          skcCount: Math.max(
            parsed.detailVerification?.verifiedSkcCount ?? 0,
            mergedSkcNames.length,
          ),
          skcNames: mergedSkcNames,
          skcDetails: mergedSkcDetails,
          detailUrl: parsed.detailVerification?.detailUrl ?? null,
          syncedAt: input.now,
        },
      ]);
    }
  });

  return { proposalId: parsed.proposalId, status: applied ? nextStatus : "ignored" };
}

export async function ingestMarketingExecutionFailure(input: {
  marketingDb: SchemaDatabase;
  jobId?: string;
  jobPayload: Record<string, unknown>;
  errorCode: string;
  errorDetail: string;
  now: Date;
}): Promise<{ proposalId?: string; status?: string }> {
  const proposalId = asString(input.jobPayload.proposalId);
  if (!proposalId) return {};
  const isLeaseExpired = input.errorCode === "lease_expired";
  const effectiveErrorCode = isLeaseExpired ? "lease_expired_uncertain" : input.errorCode;
  const effectiveErrorDetail = isLeaseExpired
    ? `提交结果未知（执行租约已过期），请先在 SellerHub 只读核实后再决定是否重建提案。原始原因：${input.errorDetail}`
    : input.errorDetail;
  const status =
    input.errorCode === "blocked_captcha" || input.errorCode === "needs_human"
      ? "blocked_captcha"
      : "failed";
  const res = await input.marketingDb.execute(
    `
      UPDATE discount_proposals
      SET
        status = $2,
        error_code = $3,
        error_detail = $4,
        updated_at = $5
      WHERE proposal_id = $1
        AND status IN ('approved', 'executing')
        AND ($6::text IS NULL OR execution_job_id IS NULL OR execution_job_id = $6)
    `,
    [
      proposalId,
      status,
      effectiveErrorCode,
      effectiveErrorDetail,
      input.now.toISOString(),
      input.jobId ?? null,
    ],
  );
  if (res.rowCount !== 1) {
    return { proposalId, status: "ignored" };
  }
  return { proposalId, status };
}

/**
 * Clean read-only inspection trigger hook invoked when a `first_listing_runs`
 * record transitions into `stage = 'listed'`.
 *
 * STRICT SAFETY: Only enqueues a READ-ONLY `marketing.shein.inspect` job.
 * NEVER approves proposals and NEVER enqueues discount execution.
 */
export async function triggerReadOnlyInspectionOnFirstListing(input: {
  appDb: AppDatabase;
  storeDb: SchemaDatabase;
  storeId: string;
  spu: string;
  skcNames: string[];
  now: Date;
}): Promise<{ enqueued: boolean; jobId?: string; reason?: string }> {
  const binding = await getStoreBrowserBinding(input.storeDb, input.storeId, "ziniao").catch(() => null);
  if (!binding) {
    return { enqueued: false, reason: "ziniao_binding_missing" };
  }
  const store = await getStore(input.storeDb, input.storeId).catch(() => null);

  // Deduplicate active read-only inspections for the same store.
  const activeRows = await input.appDb
    .select({ id: platformJobs.id })
    .from(platformJobs)
    .where(
      and(
        eq(platformJobs.type, "marketing.shein.inspect"),
        inArray(platformJobs.status, ["queued", "running"]),
        sql`${platformJobs.payload} ->> 'storeId' = ${input.storeId}`,
      ),
    )
    .orderBy(desc(platformJobs.createdAt))
    .limit(1);
  if (activeRows[0]?.id) {
    return { enqueued: false, jobId: activeRows[0].id, reason: "already_queued" };
  }

  const job = await enqueueJob(input.appDb, {
    type: "marketing.shein.inspect",
    capability: "ziniao",
    maxAttempts: 1,
    payload: {
      storeId: input.storeId,
      ...(store?.name ? { storeName: store.name } : {}),
      externalStoreId: binding.externalStoreId,
      ...(binding.externalStoreName ? { externalStoreName: binding.externalStoreName } : {}),
      trigger: "first_listing_listed",
      spu: input.spu,
      skcNames: input.skcNames,
      includeOpenApi: true,
    },
  });
  return { enqueued: true, jobId: job.id };
}

export function extractRiskFlags(raw: unknown): MarketingRiskFlag[] {
  return Array.isArray(raw)
    ? raw.filter((v): v is MarketingRiskFlag => typeof v === "string")
    : [];
}

export function readJobStoreId(payload: Record<string, unknown>): string | undefined {
  return asString(asRecord(payload).storeId);
}
