import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import {
  marketingApproveProposalSchema,
  marketingExecuteProposalSchema,
  marketingInspectRequestSchema,
  marketingPatchProposalSchema,
  marketingRejectProposalSchema,
  type MarketingJobSummary,
  type MarketingKpiSummary,
  type MarketingOverviewResponse,
  type MarketingProposalView,
  type MarketingRiskFlag,
  type MarketingStoreOption,
  type MarketingStoreSkcView,
} from "@commerce/contracts";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { AppDatabase } from "../../db/pool.js";
import { platformJobs } from "../../db/schema/platform.js";
import type { SchemaDatabase } from "../../db/schema-db.js";
import { enqueueJob } from "../../jobs/queue.js";
import type { SheinOpenApiClient } from "../store/openapi/types.js";
import { getStore, getStoreBrowserBinding, listStores } from "../store/stores.js";
import { MarketingRequestError } from "./errors.js";
import {
  evaluateSkcDiscountEconomics,
  QUOTE_DRIFT_TOLERANCE_USD,
  SHEIN_MAX_SKCS_PER_CAMPAIGN,
} from "./pricing-engine.js";
import {
  buildProposalItemRiskNotes,
  collectProposalRiskFlags,
  formatSellerHubCampaignName,
  rollForwardCampaignNameDate,
  rollForwardStaleCreateNewSchedule,
  summarizeProposalItems,
} from "./proposal-engine.js";
import {
  getProposalView,
  listDiscountCampaignViews,
  listPlatformCampaignViews,
  listProposalViews,
  listRawStoreSkcSnapshots,
} from "./store.js";

export interface MarketingRoutesOptions {
  marketingDb: SchemaDatabase;
  storeDb: SchemaDatabase;
  publishingDb: SchemaDatabase;
  selectionDb: SchemaDatabase;
  appDb: AppDatabase;
  sheinOpenApi?: SheinOpenApiClient;
  now?: () => Date;
}

async function listRecentMarketingJobs(
  appDb: AppDatabase,
  storeId?: string,
  limit = 20,
): Promise<MarketingJobSummary[]> {
  const jobTypes = ["marketing.shein.inspect", "marketing.shein.execute_discount"];
  const whereClause = storeId
    ? and(
        inArray(platformJobs.type, jobTypes),
        sql`${platformJobs.payload} ->> 'storeId' = ${storeId}`,
      )
    : inArray(platformJobs.type, jobTypes);

  const rows = await appDb
    .select({
      id: platformJobs.id,
      type: platformJobs.type,
      status: platformJobs.status,
      payload: platformJobs.payload,
      errorCode: platformJobs.errorCode,
      errorDetail: platformJobs.errorDetail,
      createdAt: platformJobs.createdAt,
      updatedAt: platformJobs.updatedAt,
    })
    .from(platformJobs)
    .where(whereClause)
    .orderBy(desc(platformJobs.createdAt))
    .limit(limit);

  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    status: row.status,
    storeId: typeof row.payload?.storeId === "string" ? row.payload.storeId : null,
    proposalId: typeof row.payload?.proposalId === "string" ? row.payload.proposalId : null,
    errorCode: row.errorCode,
    errorDetail: row.errorDetail,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

const DAY_MS = 86_400_000;

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : [];
}

function toIsoStringOrNull(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function validateScheduleWindow(input: {
  startAt: string | null;
  endAt: string | null;
  now: Date;
  requireFutureStart: boolean;
  code?: string;
}): void {
  const errCode = input.code ?? "invalid_schedule_window";
  if (input.startAt !== null) {
    const startMs = Date.parse(input.startAt);
    if (!Number.isFinite(startMs)) {
      throw new MarketingRequestError(errCode, "活动开始时间格式无效。", 400);
    }
    if (input.requireFutureStart && startMs <= input.now.getTime()) {
      throw new MarketingRequestError(errCode, "活动开始时间必须晚于当前时间。", 400);
    }
    if (input.endAt !== null) {
      const endMs = Date.parse(input.endAt);
      if (!Number.isFinite(endMs) || endMs <= startMs) {
        throw new MarketingRequestError(errCode, "活动结束时间必须晚于开始时间。", 400);
      }
      const durationDays = (endMs - startMs) / DAY_MS;
      if (durationDays < 1 - 1e-6 || durationDays > 30 + 1e-6) {
        throw new MarketingRequestError(errCode, "活动持续时间必须在 1 到 30 天之间。", 400);
      }
    }
  } else if (input.endAt !== null) {
    const endMs = Date.parse(input.endAt);
    if (!Number.isFinite(endMs)) {
      throw new MarketingRequestError(errCode, "活动结束时间格式无效。", 400);
    }
  }
}

async function validateProposalScheduleAndTarget(input: {
  marketingDb: SchemaDatabase;
  proposal: MarketingProposalView;
  includedSkcs: readonly string[];
  now: Date;
}): Promise<{ sourceEndAt?: string }> {
  const { proposal, includedSkcs, now } = input;
  if (includedSkcs.length === 0) {
    throw new MarketingRequestError("no_skcs_selected", "至少需要勾选 1 个 SKC 才能执行。", 400);
  }
  if (includedSkcs.length > SHEIN_MAX_SKCS_PER_CAMPAIGN) {
    throw new MarketingRequestError(
      "too_many_skcs",
      `单个限时折扣活动最多支持 ${SHEIN_MAX_SKCS_PER_CAMPAIGN} 个 SKC。`,
      400,
    );
  }
  if (proposal.targetDropPct < 5 || proposal.targetDropPct > 90) {
    throw new MarketingRequestError("invalid_drop_pct", "降幅比例必须在 5% 到 90% 之间。", 400);
  }
  if (proposal.durationDays < 1 || proposal.durationDays > 30) {
    throw new MarketingRequestError("invalid_duration", "活动持续天数必须在 1 到 30 天之间。", 400);
  }

  if (proposal.actionMode === "append_existing") {
    if (!proposal.targetActivityId) {
      throw new MarketingRequestError(
        "target_activity_id_required",
        "追加模式提案缺少 targetActivityId。",
        409,
      );
    }
    const targetRow = await input.marketingDb.queryOne<{
      status: string;
      stockMode: string;
      purchaseLimitMode: string;
      skcCount: number;
      skcNamesJson: unknown;
    }>(
      `
        SELECT
          status,
          stock_mode AS "stockMode",
          purchase_limit_mode AS "purchaseLimitMode",
          skc_count AS "skcCount",
          skc_names_json AS "skcNamesJson"
        FROM discount_campaigns
        WHERE store_id = $1 AND activity_id = $2
      `,
      [proposal.storeId, proposal.targetActivityId],
    );
    if (!targetRow) {
      throw new MarketingRequestError(
        "target_campaign_not_found",
        `未找到目标活动 ${proposal.targetActivityId}，请先刷新只读巡检。`,
        409,
      );
    }
    if (targetRow.status !== "active") {
      throw new MarketingRequestError(
        "target_campaign_not_active",
        `目标活动 ${proposal.targetActivityId} 当前状态为 '${targetRow.status}'，不可追加。`,
        409,
      );
    }
    if (targetRow.stockMode !== "unlimited" || targetRow.purchaseLimitMode !== "unlimited") {
      throw new MarketingRequestError(
        "limited_stock_campaign_forbidden",
        `禁止向非不限量/限购活动 ${proposal.targetActivityId} 追加 SKC（stock=${targetRow.stockMode}, limit=${targetRow.purchaseLimitMode}）。`,
        409,
      );
    }
    const existingSet = new Set(asStringArray(targetRow.skcNamesJson));
    const newUniqueCount = includedSkcs.filter((skc) => !existingSet.has(skc)).length;
    const projectedCount = Math.max(Number(targetRow.skcCount ?? 0), existingSet.size) + newUniqueCount;
    if (projectedCount > SHEIN_MAX_SKCS_PER_CAMPAIGN) {
      throw new MarketingRequestError(
        "campaign_capacity_exceeded",
        `追加后活动 ${proposal.targetActivityId} SKC 总数 ${projectedCount} 超过上限 ${SHEIN_MAX_SKCS_PER_CAMPAIGN}。`,
        409,
      );
    }
    return {};
  }

  let sourceEndAt: string | undefined;
  if (proposal.actionMode === "seamless_renewal" && proposal.sourceActivityId) {
    const campaignRow = await input.marketingDb.queryOne<{ endAt: Date | string | null }>(
      `SELECT end_at AS "endAt" FROM discount_campaigns WHERE store_id = $1 AND activity_id = $2`,
      [proposal.storeId, proposal.sourceActivityId],
    );
    const iso = toIsoStringOrNull(campaignRow?.endAt);
    if (iso) {
      if (Date.parse(iso) <= now.getTime()) {
        throw new MarketingRequestError(
          "seamless_renewal_source_expired",
          `原活动 ${proposal.sourceActivityId} 已过期（${iso}），请重新发起只读巡检生成新提案。`,
          409,
        );
      }
      sourceEndAt = iso;
    }
  }

  validateScheduleWindow({
    startAt: proposal.plannedStartAt,
    endAt: proposal.plannedEndAt,
    now,
    requireFutureStart: true,
    code: "invalid_schedule_window",
  });

  return sourceEndAt ? { sourceEndAt } : {};
}

async function enqueueApprovedProposalExecution(input: {
  marketingDb: SchemaDatabase;
  storeDb: SchemaDatabase;
  appDb: AppDatabase;
  proposalId: string;
  dryRun: boolean;
  now: Date;
}): Promise<{ jobId: string; dryRun: boolean }> {
  const proposal = await getProposalView(input.marketingDb, input.proposalId);
  if (!proposal) {
    throw new MarketingRequestError("proposal_not_found", "找不到该折扣提案。", 404);
  }
  const canExecuteApproved = proposal.status === "approved" && proposal.executionJobId === null;
  const canPromoteDryRun = proposal.status === "dry_run_verified" && proposal.dryRun === true;
  if (!canExecuteApproved && !canPromoteDryRun) {
    if (
      proposal.status === "executing"
      || (proposal.status === "approved" && proposal.executionJobId !== null)
    ) {
      throw new MarketingRequestError(
        "proposal_already_executing",
        `提案当前正在执行或已派发任务（job=${proposal.executionJobId ?? "-"}），严禁重复提交。`,
        409,
      );
    }
    if (proposal.status === "executed") {
      throw new MarketingRequestError(
        "proposal_already_executed",
        `提案已正式执行完成（活动ID=${proposal.resultActivityId ?? "-"}），不可重复提交。`,
        409,
      );
    }
    // HARD SAFETY GATE: NEVER enqueue execution for any proposal not explicitly approved (or dry-run verified).
    throw new MarketingRequestError(
      "proposal_not_approved",
      `拒绝执行：提案当前状态为 '${proposal.status}'，必须先经人工批准为 'approved' 状态（或 'dry_run_verified' 预演通过）后才能提交执行。`,
      409,
    );
  }

  const effectiveSchedule = rollForwardStaleCreateNewSchedule({
    actionMode: proposal.actionMode,
    plannedStartAt: proposal.plannedStartAt,
    plannedEndAt: proposal.plannedEndAt,
    durationDays: proposal.durationDays,
    activityName: proposal.activityName,
    now: input.now,
  });
  const effectiveProposal: MarketingProposalView = effectiveSchedule.rolled
    ? {
        ...proposal,
        plannedStartAt: effectiveSchedule.plannedStartAt,
        plannedEndAt: effectiveSchedule.plannedEndAt,
        activityName: effectiveSchedule.activityName,
      }
    : proposal;

  const includedSkcs = effectiveProposal.items.filter((i) => i.included).map((i) => i.skc);
  const { sourceEndAt } = await validateProposalScheduleAndTarget({
    marketingDb: input.marketingDb,
    proposal: effectiveProposal,
    includedSkcs,
    now: input.now,
  });

  const store = await getStore(input.storeDb, effectiveProposal.storeId).catch(() => null);
  const binding = await getStoreBrowserBinding(
    input.storeDb,
    effectiveProposal.storeId,
    "ziniao",
  ).catch(() => null);
  if (!binding) {
    throw new MarketingRequestError(
      "ziniao_binding_required",
      "该店铺尚未绑定紫鸟浏览器，无法派发 SellerHub 折扣执行任务。",
      409,
    );
  }

  const jobId = randomUUID();
  const prevStatus = proposal.status;
  const prevDryRun = proposal.dryRun;
  const prevJobId = proposal.executionJobId;
  const prevStartAt = proposal.plannedStartAt;
  const prevEndAt = proposal.plannedEndAt;
  const prevActivityName = proposal.activityName;

  await input.marketingDb.transaction(async (tx) => {
    const claimRes = await tx.execute(
      `
        UPDATE discount_proposals
        SET
          status = 'executing',
          dry_run = $2,
          execution_job_id = $3,
          planned_start_at = $4,
          planned_end_at = $5,
          activity_name = $6,
          error_code = NULL,
          error_detail = NULL,
          updated_at = $7
        WHERE proposal_id = $1
          AND (
            (status = 'approved' AND execution_job_id IS NULL)
            OR (status = 'dry_run_verified' AND dry_run = TRUE)
          )
      `,
      [
        effectiveProposal.proposalId,
        input.dryRun,
        jobId,
        effectiveProposal.plannedStartAt,
        effectiveProposal.plannedEndAt,
        effectiveProposal.activityName,
        input.now.toISOString(),
      ],
    );
    if (claimRes.rowCount !== 1) {
      throw new MarketingRequestError(
        "proposal_already_executing",
        "提案已被并发请求派发执行或状态已变更，已阻止重复提交。",
        409,
      );
    }
  });

  try {
    await enqueueJob(input.appDb, {
      id: jobId,
      type: "marketing.shein.execute_discount",
      capability: "ziniao",
      maxAttempts: 1,
      payload: {
        proposalId: effectiveProposal.proposalId,
        storeId: effectiveProposal.storeId,
        ...(store?.name ? { storeName: store.name } : {}),
        externalStoreId: binding.externalStoreId,
        ...(binding.externalStoreName ? { externalStoreName: binding.externalStoreName } : {}),
        actionMode: effectiveProposal.actionMode,
        activityName: effectiveProposal.activityName,
        ...(effectiveProposal.targetActivityId
          ? { targetActivityId: effectiveProposal.targetActivityId }
          : {}),
        ...(effectiveProposal.sourceActivityId
          ? { sourceActivityId: effectiveProposal.sourceActivityId }
          : {}),
        ...(sourceEndAt ? { sourceEndAt } : {}),
        targetDropPct: effectiveProposal.targetDropPct,
        stockMode: "unlimited",
        purchaseLimitMode: "unlimited",
        durationDays: effectiveProposal.durationDays,
        ...(effectiveProposal.plannedStartAt
          ? { plannedStartAt: effectiveProposal.plannedStartAt }
          : {}),
        ...(effectiveProposal.plannedEndAt ? { plannedEndAt: effectiveProposal.plannedEndAt } : {}),
        skcs: includedSkcs,
        dryRun: input.dryRun,
      },
    });
  } catch (error) {
    await input.marketingDb
      .execute(
        `
          UPDATE discount_proposals
          SET
            status = $2,
            dry_run = $3,
            execution_job_id = $4,
            planned_start_at = $5,
            planned_end_at = $6,
            activity_name = $7,
            updated_at = $8
          WHERE proposal_id = $1 AND execution_job_id = $9
        `,
        [
          proposal.proposalId,
          prevStatus,
          prevDryRun,
          prevJobId,
          prevStartAt,
          prevEndAt,
          prevActivityName,
          new Date().toISOString(),
          jobId,
        ],
      )
      .catch(() => undefined);
    throw error;
  }

  return { jobId, dryRun: input.dryRun };
}

export function createMarketingRoutes(options: MarketingRoutesOptions) {
  const now = options.now ?? (() => new Date());

  const loadStoreOptions = async (): Promise<{
    options: MarketingStoreOption[];
    nameMap: Map<string, string>;
  }> => {
    const stores = await listStores(options.storeDb);
    const list: MarketingStoreOption[] = stores.map((store) => {
      const ziniao = store.browserBindings.ziniao;
      return {
        storeId: store.storeId,
        name: store.name,
        platformStoreId: store.platformStoreId,
        openApiReady: Boolean(
          options.sheinOpenApi
            ? store.openApi && store.openApi.environment === options.sheinOpenApi.env
            : store.openApi,
        ),
        ziniaoReady: Boolean(ziniao),
        ziniaoExternalStoreId: ziniao?.externalStoreId ?? null,
        ziniaoExternalStoreName: ziniao?.externalStoreName ?? null,
      };
    });
    return {
      options: list,
      nameMap: new Map(stores.map((s) => [s.storeId, s.name])),
    };
  };

  const buildStoreSkcViews = async (storeId: string): Promise<MarketingStoreSkcView[]> => {
    const current = now();
    const [rawSkcs, campaigns] = await Promise.all([
      listRawStoreSkcSnapshots(options.marketingDb, storeId),
      listDiscountCampaignViews(options.marketingDb, storeId, current),
    ]);
    const activeBySkc = new Map<string, (typeof campaigns)[number]>();
    const pendingBySkc = new Map<string, (typeof campaigns)[number]>();
    for (const c of campaigns) {
      if (c.status === "active") {
        for (const skc of c.skcNames) {
          if (!activeBySkc.has(skc)) activeBySkc.set(skc, c);
        }
      } else if (c.status === "pending") {
        for (const skc of c.skcNames) {
          if (!pendingBySkc.has(skc)) pendingBySkc.set(skc, c);
        }
      }
    }

    return rawSkcs.map((skc) => {
      const active = activeBySkc.get(skc.skc);
      const pending = pendingBySkc.get(skc.skc);
      const evalDropPct = skc.targetDropPct ?? active?.dropPct ?? pending?.dropPct ?? null;
      const economics =
        evalDropPct !== null
          ? evaluateSkcDiscountEconomics({
              mainPriceUsd: skc.mainPriceUsd,
              ppPriceUsd: skc.ppPriceUsd,
              dropPct: evalDropPct,
              totalCostCny: skc.totalCostCny,
            })
          : {
              activityUsd: null,
              ppActivityUsd: null,
              settlementCny: null,
              profitCny: null,
              costMarginRatio: null,
              costMarginPct: null,
              lossRisk: false,
            };

      const riskFlags = new Set<MarketingRiskFlag>();
      if (skc.mainPriceUsd === null) riskFlags.add("missing_main_price");
      if (skc.matchSource === "unmatched" || skc.matchedPlanId === null) {
        riskFlags.add("unmatched_plan");
      }
      if (economics.lossRisk) riskFlags.add("loss_risk");
      if (
        skc.mainPriceUsd !== null
        && skc.matchedPlanQuoteUsd !== null
        && Math.abs(skc.mainPriceUsd - skc.matchedPlanQuoteUsd) > QUOTE_DRIFT_TOLERANCE_USD
      ) {
        riskFlags.add("legacy_plan_mismatch");
      }
      if (
        active?.dropPct !== undefined
        && active?.dropPct !== null
        && skc.targetDropPct !== null
        && Math.abs(active.dropPct - skc.targetDropPct) >= 1
      ) {
        riskFlags.add("legacy_plan_mismatch");
      }
      if (active?.stockMode === "limited") riskFlags.add("limited_stock_existing");
      if (evalDropPct !== null && evalDropPct >= 50) {
        riskFlags.add("high_drop_confirmation_required");
      }

      return {
        ...skc,
        activeActivityId: active?.activityId ?? null,
        activeDropPct: active?.dropPct ?? null,
        activeEndAt: active?.endAt ?? null,
        activeStockMode: active?.stockMode ?? null,
        pendingActivityId: pending?.activityId ?? null,
        pendingDropPct: pending?.dropPct ?? null,
        pendingStartAt: pending?.startAt ?? null,
        estimatedActivityUsd: economics.activityUsd,
        estimatedSettlementCny: economics.settlementCny,
        estimatedProfitCny: economics.profitCny,
        estimatedCostMarginPct: economics.costMarginPct,
        riskFlags: [...riskFlags],
      };
    });
  };

  return new Hono()
    .get("/overview", async (c) => {
      const requestedStoreId = c.req.query("storeId")?.trim() || undefined;
      const { options: storeOptions, nameMap } = await loadStoreOptions();
      const selectedStoreId =
        requestedStoreId
        ?? storeOptions.find((s) => s.ziniaoReady)?.storeId
        ?? storeOptions[0]?.storeId
        ?? null;

      const current = now();
      const [skcs, discountCampaigns, platformCampaigns, proposals, recentJobs] = selectedStoreId
        ? await Promise.all([
            buildStoreSkcViews(selectedStoreId),
            listDiscountCampaignViews(options.marketingDb, selectedStoreId, current),
            listPlatformCampaignViews(options.marketingDb, selectedStoreId),
            listProposalViews(options.marketingDb, { storeId: selectedStoreId, limit: 200 }, nameMap),
            listRecentMarketingJobs(options.appDb, selectedStoreId, 20),
          ])
        : [[], [], [], [], []];

      const onlineSkcs = skcs.filter((s) => s.shelfStatus === "online");
      const inStockSkcs = onlineSkcs.filter((s) => s.totalInventory > 0);
      const coveredSkcs = inStockSkcs.filter(
        (s) => Boolean(s.activeActivityId) || Boolean(s.pendingActivityId),
      );
      const uncoveredInStockCount = inStockSkcs.length - coveredSkcs.length;

      const kpis: MarketingKpiSummary = {
        storeCount: storeOptions.length,
        onlineSkcCount: onlineSkcs.length,
        inStockSkcCount: inStockSkcs.length,
        coveredSkcCount: coveredSkcs.length,
        uncoveredInStockCount,
        coveragePct:
          inStockSkcs.length > 0
            ? Math.round((coveredSkcs.length / inStockSkcs.length) * 1000) / 10
            : 0,
        expiringSoonCampaignCount: discountCampaigns.filter((d) => d.expiringSoon && !d.hasPendingRenewal).length,
        pendingProposalCount: proposals.filter((p) => p.status === "pending_approval").length,
        approvedProposalCount: proposals.filter((p) => p.status === "approved").length,
        executedProposalCount: proposals.filter((p) => p.status === "executed").length,
        lossRiskItemCount: proposals
          .filter((p) => p.status === "pending_approval")
          .reduce((sum, p) => sum + p.summary.lossRiskCount, 0),
        hostedPlatformCampaignCount: platformCampaigns.filter(
          (p) => p.status === "hosted" || p.status === "enrolled",
        ).length,
        skipRecommendedCampaignCount: platformCampaigns.filter(
          (p) => p.recommendation === "skip_recommended",
        ).length,
      };

      const body: MarketingOverviewResponse = {
        stores: storeOptions,
        selectedStoreId,
        kpis,
        recentJobs,
      };
      return c.json(body, 200);
    })
    .get("/stores/:storeId/skcs", async (c) => {
      const storeId = decodeURIComponent(c.req.param("storeId"));
      const q = c.req.query("q")?.trim().toLowerCase() || "";
      const coverage = c.req.query("coverage")?.trim() || "all";
      const risk = c.req.query("risk")?.trim() || "all";

      let items = await buildStoreSkcViews(storeId);
      if (coverage === "covered") {
        items = items.filter((s) => Boolean(s.activeActivityId) || Boolean(s.pendingActivityId));
      } else if (coverage === "uncovered") {
        items = items.filter((s) => !s.activeActivityId && !s.pendingActivityId && s.totalInventory > 0);
      }
      if (risk !== "all") {
        items = items.filter((s) => s.riskFlags.includes(risk as MarketingRiskFlag));
      }
      if (q) {
        items = items.filter((s) =>
          [s.skc, s.spu, s.productCode, s.color, s.title, s.activeActivityId ?? "", s.pendingActivityId ?? ""]
            .some((field) => field.toLowerCase().includes(q)),
        );
      }
      return c.json({ storeId, total: items.length, items }, 200);
    })
    .get("/stores/:storeId/campaigns", async (c) => {
      const storeId = decodeURIComponent(c.req.param("storeId"));
      const [discountCampaigns, platformCampaigns] = await Promise.all([
        listDiscountCampaignViews(options.marketingDb, storeId, now()),
        listPlatformCampaignViews(options.marketingDb, storeId),
      ]);
      return c.json({ storeId, discountCampaigns, platformCampaigns }, 200);
    })
    .post(
      "/stores/:storeId/inspect",
      zValidator("json", marketingInspectRequestSchema.optional()),
      async (c) => {
        const storeId = decodeURIComponent(c.req.param("storeId"));
        const body = c.req.valid("json") ?? { includeOpenApi: true };
        const store = await getStore(options.storeDb, storeId).catch(() => null);
        if (!store) {
          throw new MarketingRequestError("store_not_found", `找不到店铺 ${storeId}。`, 404);
        }
        const binding = await getStoreBrowserBinding(options.storeDb, storeId, "ziniao").catch(
          () => null,
        );
        if (!binding) {
          throw new MarketingRequestError(
            "ziniao_binding_required",
            `${store.name} 尚未绑定紫鸟浏览器，无法发起 SellerHub 只读巡检。`,
            409,
          );
        }

        const existingRows = await options.appDb
          .select({ id: platformJobs.id, status: platformJobs.status })
          .from(platformJobs)
          .where(
            and(
              eq(platformJobs.type, "marketing.shein.inspect"),
              inArray(platformJobs.status, ["queued", "running"]),
              sql`${platformJobs.payload} ->> 'storeId' = ${storeId}`,
            ),
          )
          .orderBy(desc(platformJobs.createdAt))
          .limit(1);
        if (existingRows[0]) {
          return c.json(
            {
              jobId: existingRows[0].id,
              status: existingRows[0].status,
              reused: true,
            },
            200,
          );
        }

        const job = await enqueueJob(options.appDb, {
          type: "marketing.shein.inspect",
          capability: "ziniao",
          maxAttempts: 1,
          payload: {
            storeId,
            storeName: store.name,
            externalStoreId: binding.externalStoreId,
            ...(binding.externalStoreName ? { externalStoreName: binding.externalStoreName } : {}),
            trigger: "manual",
            includeOpenApi: body.includeOpenApi ?? true,
          },
        });
        return c.json({ jobId: job.id, status: job.status, reused: false }, 202);
      },
    )
    .get("/proposals", async (c) => {
      const storeId = c.req.query("storeId")?.trim() || undefined;
      const status = c.req.query("status")?.trim() || undefined;
      const { nameMap } = await loadStoreOptions();
      const items = await listProposalViews(
        options.marketingDb,
        {
          ...(storeId ? { storeId } : {}),
          ...(status ? { status } : {}),
          limit: 200,
        },
        nameMap,
      );
      return c.json({ total: items.length, items }, 200);
    })
    .get("/proposals/:proposalId", async (c) => {
      const proposalId = decodeURIComponent(c.req.param("proposalId"));
      const { nameMap } = await loadStoreOptions();
      const proposal = await getProposalView(options.marketingDb, proposalId, nameMap);
      if (!proposal) {
        throw new MarketingRequestError("proposal_not_found", "找不到该折扣提案。", 404);
      }
      return c.json({ proposal }, 200);
    })
    .patch(
      "/proposals/:proposalId",
      zValidator("json", marketingPatchProposalSchema),
      async (c) => {
        const proposalId = decodeURIComponent(c.req.param("proposalId"));
        const patch = c.req.valid("json");
        const { nameMap } = await loadStoreOptions();
        const existing = await getProposalView(options.marketingDb, proposalId, nameMap);
        if (!existing) {
          throw new MarketingRequestError("proposal_not_found", "找不到该折扣提案。", 404);
        }
        if (existing.status !== "pending_approval") {
          throw new MarketingRequestError(
            "proposal_not_editable",
            `仅 'pending_approval' 状态的提案可编辑（当前状态：'${existing.status}'）。`,
            409,
          );
        }
        if (
          existing.actionMode === "append_existing"
          && (patch.targetDropPct !== undefined
            || patch.durationDays !== undefined
            || patch.plannedStartAt !== undefined
            || patch.plannedEndAt !== undefined)
        ) {
          throw new MarketingRequestError(
            "append_existing_immutable_schedule_or_drop",
            "追加至在跑活动提案不允许修改降幅比例或活动时间，仅允许增减 SKC 勾选。",
            409,
          );
        }

        const current = now();
        const nextDropPct = patch.targetDropPct ?? existing.targetDropPct;
        const nextDurationDays = patch.durationDays ?? existing.durationDays;
        const store = await getStore(options.storeDb, existing.storeId).catch(() => null);
        const storeCode = store?.platformStoreId || store?.name || existing.storeId;

        const rolledSchedule =
          patch.plannedStartAt === undefined
            ? rollForwardStaleCreateNewSchedule({
                actionMode: existing.actionMode,
                plannedStartAt: existing.plannedStartAt,
                plannedEndAt: existing.plannedEndAt,
                durationDays: nextDurationDays,
                activityName: existing.activityName,
                now: current,
              })
            : {
                rolled: false,
                plannedStartAt: existing.plannedStartAt,
                plannedEndAt: existing.plannedEndAt,
                activityName: existing.activityName,
              };

        const nextStartAt = patch.plannedStartAt ?? rolledSchedule.plannedStartAt;
        const nextEndAt =
          patch.plannedEndAt !== undefined
            ? patch.plannedEndAt
            : rolledSchedule.rolled
              ? rolledSchedule.plannedEndAt
              : patch.durationDays !== undefined && nextStartAt
                ? new Date(Date.parse(nextStartAt) + nextDurationDays * DAY_MS).toISOString()
                : existing.plannedEndAt;

        if (existing.actionMode !== "append_existing") {
          validateScheduleWindow({
            startAt: nextStartAt,
            endAt: nextEndAt,
            now: current,
            requireFutureStart: true,
            code: "invalid_schedule_window",
          });
        }

        const nextActivityName =
          patch.activityName
          ?? (patch.targetDropPct !== undefined && existing.actionMode !== "append_existing"
            ? formatSellerHubCampaignName(
                storeCode,
                nextStartAt ? new Date(nextStartAt) : current,
                nextDropPct,
              )
            : rolledSchedule.rolled
              ? rollForwardCampaignNameDate(existing.activityName, new Date(nextStartAt!))
              : existing.activityName);

        const includeMap = new Map<string, boolean>();
        for (const entry of patch.items ?? []) {
          if (entry.included !== undefined) {
            includeMap.set(entry.skc, entry.included);
          }
        }

        const updatedItems = existing.items.map((item) => {
          const included = includeMap.has(item.skc) ? includeMap.get(item.skc)! : item.included;
          const economics = evaluateSkcDiscountEconomics({
            mainPriceUsd: item.mainPriceUsd,
            ppPriceUsd: item.ppPriceUsd,
            dropPct: nextDropPct,
            totalCostCny: item.totalCostCny,
          });
          const nextFlags = new Set<MarketingRiskFlag>(
            item.riskFlags.filter(
              (f) => f !== "loss_risk" && f !== "high_drop_confirmation_required",
            ),
          );
          if (economics.lossRisk) nextFlags.add("loss_risk");
          if (nextDropPct >= 50) nextFlags.add("high_drop_confirmation_required");
          const riskNotes = buildProposalItemRiskNotes({
            mainPriceUsd: item.mainPriceUsd,
            matchedPlanQuoteUsd: item.matchedPlanQuoteUsd,
            matchSource: item.matchSource,
            matchedPlanId: item.matchedPlanId,
            currentDropPct: item.currentDropPct,
            planTargetDropPct: item.planTargetDropPct,
            targetDropPct: nextDropPct,
            limitedStockExisting: item.riskFlags.includes("limited_stock_existing"),
            lossRisk: economics.lossRisk,
            profitCny: economics.profitCny,
          });
          return {
            ...item,
            included,
            targetDropPct: nextDropPct,
            estimatedActivityUsd: economics.activityUsd,
            estimatedPpActivityUsd: economics.ppActivityUsd,
            estimatedSettlementCny: economics.settlementCny,
            estimatedProfitCny: economics.profitCny,
            estimatedCostMarginPct: economics.costMarginPct,
            riskFlags: [...nextFlags],
            riskNotes,
          };
        });

        const nextSummary = summarizeProposalItems(updatedItems);
        const nextRiskFlags = collectProposalRiskFlags(updatedItems, nextDropPct);
        const timestamp = current.toISOString();

        await options.marketingDb.transaction(async (tx) => {
          const updateRes = await tx.execute(
            `
              UPDATE discount_proposals
              SET
                target_drop_pct = $2,
                activity_name = $3,
                duration_days = $4,
                planned_start_at = $5,
                planned_end_at = $6,
                risk_flags_json = $7::jsonb,
                summary_json = $8::jsonb,
                updated_at = $9
              WHERE proposal_id = $1 AND status = 'pending_approval'
            `,
            [
              proposalId,
              nextDropPct,
              nextActivityName,
              nextDurationDays,
              nextStartAt,
              nextEndAt,
              JSON.stringify(nextRiskFlags),
              JSON.stringify(nextSummary),
              timestamp,
            ],
          );
          if (updateRes.rowCount !== 1) {
            throw new MarketingRequestError(
              "proposal_not_editable",
              "提案状态已变更，无法继续编辑。",
              409,
            );
          }
          for (const item of updatedItems) {
            await tx.execute(
              `
                UPDATE discount_proposal_items
                SET
                  included = $3,
                  target_drop_pct = $4,
                  estimated_activity_usd = $5,
                  estimated_pp_activity_usd = $6,
                  estimated_settlement_cny = $7,
                  estimated_profit_cny = $8,
                  estimated_cost_margin_pct = $9,
                  risk_flags_json = $10::jsonb,
                  risk_notes = $11
                WHERE proposal_id = $1 AND skc = $2
              `,
              [
                proposalId,
                item.skc,
                item.included,
                item.targetDropPct,
                item.estimatedActivityUsd,
                item.estimatedPpActivityUsd,
                item.estimatedSettlementCny,
                item.estimatedProfitCny,
                item.estimatedCostMarginPct,
                JSON.stringify(item.riskFlags),
                item.riskNotes,
              ],
            );
          }
        });

        const updated = await getProposalView(options.marketingDb, proposalId, nameMap);
        return c.json({ proposal: updated }, 200);
      },
    )
    .post(
      "/proposals/:proposalId/approve",
      zValidator("json", marketingApproveProposalSchema.optional()),
      async (c) => {
        const proposalId = decodeURIComponent(c.req.param("proposalId"));
        const body = c.req.valid("json") ?? { dryRun: false, enqueueExecution: true };
        const { nameMap } = await loadStoreOptions();
        const existing = await getProposalView(options.marketingDb, proposalId, nameMap);
        if (!existing) {
          throw new MarketingRequestError("proposal_not_found", "找不到该折扣提案。", 404);
        }
        if (existing.status !== "pending_approval") {
          throw new MarketingRequestError(
            "invalid_proposal_status",
            `仅 'pending_approval' 状态的提案可批准（当前状态：'${existing.status}'）。`,
            409,
          );
        }
        const includedSkcs = existing.items.filter((i) => i.included).map((i) => i.skc);
        const current = now();
        const rolledSchedule = rollForwardStaleCreateNewSchedule({
          actionMode: existing.actionMode,
          plannedStartAt: existing.plannedStartAt,
          plannedEndAt: existing.plannedEndAt,
          durationDays: existing.durationDays,
          activityName: existing.activityName,
          now: current,
        });
        const effectiveProposal: MarketingProposalView = rolledSchedule.rolled
          ? {
              ...existing,
              plannedStartAt: rolledSchedule.plannedStartAt,
              plannedEndAt: rolledSchedule.plannedEndAt,
              activityName: rolledSchedule.activityName,
            }
          : existing;
        await validateProposalScheduleAndTarget({
          marketingDb: options.marketingDb,
          proposal: effectiveProposal,
          includedSkcs,
          now: current,
        });
        if (body.enqueueExecution !== false) {
          const binding = await getStoreBrowserBinding(
            options.storeDb,
            existing.storeId,
            "ziniao",
          ).catch(() => null);
          if (!binding) {
            throw new MarketingRequestError(
              "ziniao_binding_required",
              "该店铺尚未绑定紫鸟浏览器，无法派发 SellerHub 折扣执行任务。",
              409,
            );
          }
        }

        const approveRes = await options.marketingDb.execute(
          `
            UPDATE discount_proposals
            SET
              status = 'approved',
              dry_run = $2,
              planned_start_at = $5,
              planned_end_at = $6,
              activity_name = $7,
              approved_at = $3,
              approved_by = $4,
              updated_at = $3
            WHERE proposal_id = $1 AND status = 'pending_approval'
          `,
          [
            proposalId,
            body.dryRun ?? false,
            current.toISOString(),
            body.approvedBy ?? "owner",
            effectiveProposal.plannedStartAt,
            effectiveProposal.plannedEndAt,
            effectiveProposal.activityName,
          ],
        );
        if (approveRes.rowCount !== 1) {
          throw new MarketingRequestError(
            "invalid_proposal_status",
            "提案已被并发审批或状态已变更，请刷新后重试。",
            409,
          );
        }

        let execution: { jobId: string; dryRun: boolean } | null = null;
        if (body.enqueueExecution !== false) {
          execution = await enqueueApprovedProposalExecution({
            marketingDb: options.marketingDb,
            storeDb: options.storeDb,
            appDb: options.appDb,
            proposalId,
            dryRun: body.dryRun ?? false,
            now: current,
          });
        }

        const updated = await getProposalView(options.marketingDb, proposalId, nameMap);
        return c.json({ proposal: updated, execution }, 200);
      },
    )
    .post(
      "/proposals/:proposalId/execute",
      zValidator("json", marketingExecuteProposalSchema.optional()),
      async (c) => {
        const proposalId = decodeURIComponent(c.req.param("proposalId"));
        const body = c.req.valid("json") ?? { dryRun: false };
        const { nameMap } = await loadStoreOptions();
        const execution = await enqueueApprovedProposalExecution({
          marketingDb: options.marketingDb,
          storeDb: options.storeDb,
          appDb: options.appDb,
          proposalId,
          dryRun: body.dryRun ?? false,
          now: now(),
        });
        const updated = await getProposalView(options.marketingDb, proposalId, nameMap);
        return c.json({ proposal: updated, execution }, 202);
      },
    )
    .post(
      "/proposals/:proposalId/reject",
      zValidator("json", marketingRejectProposalSchema.optional()),
      async (c) => {
        const proposalId = decodeURIComponent(c.req.param("proposalId"));
        const body = c.req.valid("json") ?? {};
        const { nameMap } = await loadStoreOptions();
        const existing = await getProposalView(options.marketingDb, proposalId, nameMap);
        if (!existing) {
          throw new MarketingRequestError("proposal_not_found", "找不到该折扣提案。", 404);
        }
        if (
          existing.status !== "pending_approval"
          && existing.status !== "approved"
          && existing.status !== "dry_run_verified"
        ) {
          throw new MarketingRequestError(
            "invalid_proposal_status",
            `当前状态 '${existing.status}' 不可驳回。`,
            409,
          );
        }
        let cancelledQueuedJob = false;
        if (existing.status === "approved" && existing.executionJobId) {
          const cancelledRows = await options.appDb
            .update(platformJobs)
            .set({
              status: "cancelled",
              errorCode: "proposal_rejected",
              errorDetail: body.reason?.trim() || "人工驳回",
              updatedAt: now(),
            })
            .where(
              and(
                eq(platformJobs.id, existing.executionJobId),
                eq(platformJobs.status, "queued"),
              ),
            )
            .returning({ id: platformJobs.id });
          if (cancelledRows.length !== 1) {
            throw new MarketingRequestError(
              "proposal_already_executing",
              "提案对应的执行任务已在运行或已结束，不可驳回。",
              409,
            );
          }
          cancelledQueuedJob = true;
        }
        const timestamp = now().toISOString();
        const rejectRes = await options.marketingDb.execute(
          `
            UPDATE discount_proposals
            SET
              status = 'rejected',
              rejected_at = $2,
              rejected_reason = $3,
              updated_at = $2
            WHERE proposal_id = $1
              AND (
                status IN ('pending_approval', 'dry_run_verified')
                OR (status = 'approved' AND ($4::boolean OR execution_job_id IS NULL))
              )
          `,
          [proposalId, timestamp, body.reason?.trim() || "人工驳回", cancelledQueuedJob],
        );
        if (rejectRes.rowCount !== 1) {
          throw new MarketingRequestError(
            "invalid_proposal_status",
            "提案状态已变更，无法驳回。",
            409,
          );
        }
        const updated = await getProposalView(options.marketingDb, proposalId, nameMap);
        return c.json({ proposal: updated }, 200);
      },
    );
}
