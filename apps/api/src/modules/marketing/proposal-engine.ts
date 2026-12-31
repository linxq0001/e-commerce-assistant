import type {
  MarketingActionMode,
  MarketingCampaignStatus,
  MarketingMatchSource,
  MarketingProposalItemView,
  MarketingProposalSummary,
  MarketingRiskFlag,
  MarketingStockMode,
} from "@commerce/contracts";
import {
  APPEND_MIN_REMAINING_DAYS,
  DEFAULT_EXCHANGE_RATE_CNY_PER_USD,
  DEFAULT_FALLBACK_DROP_PCT,
  evaluateSkcDiscountEconomics,
  QUOTE_DRIFT_TOLERANCE_USD,
  SEAMLESS_RENEWAL_OFFSET_SECONDS,
  SHEIN_DEFAULT_DURATION_DAYS,
  SHEIN_MAX_DROP_PCT,
  SHEIN_MAX_SKCS_PER_CAMPAIGN,
  SHEIN_MIN_DROP_PCT,
} from "./pricing-engine.js";

export interface ProposalSkcInput {
  skc: string;
  spu: string;
  productCode: string;
  color: string;
  title: string;
  shelfStatus: "online" | "offline";
  mainPriceUsd: number | null;
  ppPriceUsd: number | null;
  mainInventory: number;
  ppInventory: number;
  totalInventory: number;
  matchedPlanId: string | null;
  matchedPlanName: string | null;
  matchedPlanQuoteUsd: number | null;
  matchedDiscountRate: number | null;
  planTargetDropPct: number | null;
  matchSource: MarketingMatchSource;
  totalCostCny: number | null;
  quoteDriftNote?: string | null;
}

export interface ProposalCampaignInput {
  activityId: string;
  name: string;
  status: MarketingCampaignStatus;
  dropPct: number | null;
  stockMode: MarketingStockMode;
  purchaseLimitMode: MarketingStockMode;
  startAt: string | null;
  endAt: string | null;
  skcCount: number;
  skcNames: string[];
}

export interface GeneratedProposalItem {
  skc: string;
  spu: string;
  productCode: string;
  color: string;
  title: string;
  included: boolean;
  mainPriceUsd: number | null;
  ppPriceUsd: number | null;
  mainInventory: number;
  ppInventory: number;
  totalInventory: number;
  currentActivityId: string | null;
  currentDropPct: number | null;
  matchedPlanId: string | null;
  matchedPlanName: string | null;
  matchedPlanQuoteUsd: number | null;
  matchedDiscountRate: number | null;
  planTargetDropPct: number | null;
  matchSource: MarketingMatchSource;
  totalCostCny: number | null;
  targetDropPct: number;
  estimatedActivityUsd: number | null;
  estimatedPpActivityUsd: number | null;
  estimatedSettlementCny: number | null;
  estimatedProfitCny: number | null;
  estimatedCostMarginPct: number | null;
  riskFlags: MarketingRiskFlag[];
  riskNotes: string | null;
}

export interface GeneratedProposal {
  actionMode: MarketingActionMode;
  status: "pending_approval";
  activityName: string;
  targetActivityId: string | null;
  sourceActivityId: string | null;
  targetDropPct: number;
  stockMode: "unlimited";
  purchaseLimitMode: "unlimited";
  durationDays: number;
  plannedStartAt: string;
  plannedEndAt: string;
  riskFlags: MarketingRiskFlag[];
  summary: MarketingProposalSummary;
  items: GeneratedProposalItem[];
}

const DAY_MS = 86_400_000;
const FIFTEEN_MIN_MS = 15 * 60_000;

function formatDateYmdInTz(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

export function formatLaDateYmd(date: Date): string {
  return formatDateYmdInTz(date, "America/Los_Angeles");
}

const GENERATED_CAMPAIGN_NAME_DATE_RE =
  /^(#[^#]+#限时折扣#)\d{4}-\d{2}-\d{2}(#降\d+%(?:#\d+)?)$/;

export function rollForwardCampaignNameDate(activityName: string, nextStartAt: Date): string {
  const match = GENERATED_CAMPAIGN_NAME_DATE_RE.exec(activityName);
  if (!match) return activityName;
  return `${match[1]}${formatLaDateYmd(nextStartAt)}${match[2]}`;
}

/**
 * Rolls a stale default `create_new` proposal schedule forward to `now + 15 min`
 * (preserving `durationDays` and updating the `#YYYY-MM-DD#` LA date token if generated).
 * Never mutates `append_existing` or `seamless_renewal` schedules.
 */
export function rollForwardStaleCreateNewSchedule(input: {
  actionMode: MarketingActionMode;
  plannedStartAt: string | null;
  plannedEndAt: string | null;
  durationDays: number;
  activityName: string;
  now: Date;
}): {
  rolled: boolean;
  plannedStartAt: string | null;
  plannedEndAt: string | null;
  activityName: string;
} {
  if (input.actionMode !== "create_new") {
    return {
      rolled: false,
      plannedStartAt: input.plannedStartAt,
      plannedEndAt: input.plannedEndAt,
      activityName: input.activityName,
    };
  }
  const parsedStartMs = input.plannedStartAt ? Date.parse(input.plannedStartAt) : Number.NaN;
  const isStale = !Number.isFinite(parsedStartMs) || parsedStartMs <= input.now.getTime();
  if (!isStale) {
    return {
      rolled: false,
      plannedStartAt: input.plannedStartAt,
      plannedEndAt: input.plannedEndAt,
      activityName: input.activityName,
    };
  }
  const nextStart = new Date(input.now.getTime() + FIFTEEN_MIN_MS);
  const nextEnd = new Date(nextStart.getTime() + input.durationDays * DAY_MS);
  return {
    rolled: true,
    plannedStartAt: nextStart.toISOString(),
    plannedEndAt: nextEnd.toISOString(),
    activityName: rollForwardCampaignNameDate(input.activityName, nextStart),
  };
}

export function formatSellerHubCampaignName(
  storeCode: string,
  targetStartAt: Date,
  dropPct: number,
  partIndex?: number,
): string {
  const cleanCode = storeCode.trim() || "STORE";
  const datePart = formatDateYmdInTz(targetStartAt, "Asia/Shanghai");
  const suffix = partIndex && partIndex > 1 ? `#${partIndex}` : "";
  return `#${cleanCode}#限时折扣#${datePart}#降${dropPct}%${suffix}`;
}

export function remainingDaysUntil(endAt: string | null | undefined, now: Date): number | null {
  if (!endAt) return null;
  const ms = Date.parse(endAt);
  if (!Number.isFinite(ms)) return null;
  return (ms - now.getTime()) / DAY_MS;
}

function clampDropPct(raw: number | null): number {
  const base = raw !== null && Number.isFinite(raw) ? Math.round(raw) : DEFAULT_FALLBACK_DROP_PCT;
  return Math.max(SHEIN_MIN_DROP_PCT, Math.min(SHEIN_MAX_DROP_PCT, base));
}

export function summarizeProposalItems(
  items: ReadonlyArray<
    Pick<
      MarketingProposalItemView,
      "included" | "estimatedProfitCny" | "estimatedCostMarginPct" | "riskFlags" | "targetDropPct"
    >
  >,
): MarketingProposalSummary {
  const includedItems = items.filter((item) => item.included);
  const lossRiskCount = includedItems.filter((item) => item.riskFlags.includes("loss_risk")).length;
  const legacyMismatchCount = includedItems.filter((item) =>
    item.riskFlags.includes("legacy_plan_mismatch"),
  ).length;
  const unmatchedCount = includedItems.filter((item) =>
    item.riskFlags.includes("unmatched_plan"),
  ).length;
  const limitedStockExistingCount = includedItems.filter((item) =>
    item.riskFlags.includes("limited_stock_existing"),
  ).length;
  const requiresHighDropModal = includedItems.some((item) => item.targetDropPct >= 50);

  const profits = includedItems
    .map((item) => item.estimatedProfitCny)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const margins = includedItems
    .map((item) => item.estimatedCostMarginPct)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));

  return {
    totalSkcCount: items.length,
    includedSkcCount: includedItems.length,
    lossRiskCount,
    legacyMismatchCount,
    unmatchedCount,
    limitedStockExistingCount,
    requiresHighDropModal,
    minProfitCny: profits.length > 0 ? Math.min(...profits) : null,
    avgCostMarginPct:
      margins.length > 0
        ? Math.round((margins.reduce((a, b) => a + b, 0) / margins.length) * 100) / 100
        : null,
  };
}

export function collectProposalRiskFlags(
  items: ReadonlyArray<Pick<GeneratedProposalItem, "included" | "riskFlags">>,
  targetDropPct: number,
): MarketingRiskFlag[] {
  const flags = new Set<MarketingRiskFlag>();
  for (const item of items) {
    if (!item.included) continue;
    for (const flag of item.riskFlags) {
      flags.add(flag);
    }
  }
  if (targetDropPct >= 50) {
    flags.add("high_drop_confirmation_required");
  }
  return [...flags];
}

export function buildProposalItemRiskNotes(input: {
  mainPriceUsd: number | null;
  matchedPlanQuoteUsd: number | null;
  matchSource: string;
  matchedPlanId: string | null;
  currentDropPct: number | null;
  planTargetDropPct: number | null;
  targetDropPct: number;
  limitedStockExisting: boolean;
  lossRisk: boolean;
  profitCny: number | null;
  quoteDriftNote?: string | null;
}): string | null {
  const notes: string[] = [];
  if (input.mainPriceUsd === null || input.mainPriceUsd <= 0) {
    notes.push("缺少主码美元报价");
  }
  if (input.matchSource === "unmatched" || input.matchedPlanId === null) {
    notes.push("未匹配到选品定价方案，已使用默认降幅");
  }
  if (input.lossRisk && input.profitCny !== null) {
    notes.push(`按主码折后估算亏损 ¥${Math.abs(input.profitCny).toFixed(2)}`);
  }
  if (
    input.mainPriceUsd !== null
    && input.matchedPlanQuoteUsd !== null
    && Math.abs(input.mainPriceUsd - input.matchedPlanQuoteUsd) > QUOTE_DRIFT_TOLERANCE_USD
  ) {
    const diff = input.mainPriceUsd - input.matchedPlanQuoteUsd;
    notes.push(
      `线上主码 $${input.mainPriceUsd.toFixed(2)} 与方案报价 $${input.matchedPlanQuoteUsd.toFixed(2)} 差 ${diff >= 0 ? "+" : ""}${diff.toFixed(2)}`,
    );
  }
  if (
    input.currentDropPct !== null
    && input.planTargetDropPct !== null
    && Math.abs(input.currentDropPct - input.planTargetDropPct) >= 1
  ) {
    notes.push(`现活动降幅 ${input.currentDropPct}% 与方案目标 ${input.planTargetDropPct}% 不一致`);
  }
  if (input.limitedStockExisting) {
    notes.push("同降幅在跑活动为限量库存，不可直接追加，已独立新建不限量活动");
  }
  if (input.targetDropPct >= 50) {
    notes.push("降幅 ≥50%，提交时需二次校验平台确认弹窗");
  }
  if (input.quoteDriftNote) {
    notes.push(input.quoteDriftNote);
  }
  return notes.length > 0 ? notes.join("；") : null;
}

function buildProposalItem(input: {
  skc: ProposalSkcInput;
  targetDropPct: number;
  currentActivityId: string | null;
  currentDropPct: number | null;
  limitedStockExisting: boolean;
  exchangeRateCnyPerUsd: number;
}): GeneratedProposalItem {
  const { skc, targetDropPct, currentActivityId, currentDropPct, limitedStockExisting } = input;
  const economics = evaluateSkcDiscountEconomics({
    mainPriceUsd: skc.mainPriceUsd,
    ppPriceUsd: skc.ppPriceUsd,
    dropPct: targetDropPct,
    totalCostCny: skc.totalCostCny,
    exchangeRateCnyPerUsd: input.exchangeRateCnyPerUsd,
  });

  const riskFlags = new Set<MarketingRiskFlag>();
  if (skc.mainPriceUsd === null || skc.mainPriceUsd <= 0) {
    riskFlags.add("missing_main_price");
  }
  if (skc.matchSource === "unmatched" || skc.matchedPlanId === null) {
    riskFlags.add("unmatched_plan");
  }
  if (economics.lossRisk) {
    riskFlags.add("loss_risk");
  }
  if (
    skc.mainPriceUsd !== null
    && skc.matchedPlanQuoteUsd !== null
    && Math.abs(skc.mainPriceUsd - skc.matchedPlanQuoteUsd) > QUOTE_DRIFT_TOLERANCE_USD
  ) {
    riskFlags.add("legacy_plan_mismatch");
  }
  if (
    currentDropPct !== null
    && skc.planTargetDropPct !== null
    && Math.abs(currentDropPct - skc.planTargetDropPct) >= 1
  ) {
    riskFlags.add("legacy_plan_mismatch");
  }
  if (limitedStockExisting) {
    riskFlags.add("limited_stock_existing");
  }
  if (targetDropPct >= 50) {
    riskFlags.add("high_drop_confirmation_required");
  }

  const riskNotes = buildProposalItemRiskNotes({
    mainPriceUsd: skc.mainPriceUsd,
    matchedPlanQuoteUsd: skc.matchedPlanQuoteUsd,
    matchSource: skc.matchSource,
    matchedPlanId: skc.matchedPlanId,
    currentDropPct,
    planTargetDropPct: skc.planTargetDropPct,
    targetDropPct,
    limitedStockExisting,
    lossRisk: economics.lossRisk,
    profitCny: economics.profitCny,
    quoteDriftNote: skc.quoteDriftNote ?? null,
  });

  return {
    skc: skc.skc,
    spu: skc.spu,
    productCode: skc.productCode,
    color: skc.color,
    title: skc.title,
    included: true,
    mainPriceUsd: skc.mainPriceUsd,
    ppPriceUsd: skc.ppPriceUsd,
    mainInventory: skc.mainInventory,
    ppInventory: skc.ppInventory,
    totalInventory: skc.totalInventory,
    currentActivityId,
    currentDropPct,
    matchedPlanId: skc.matchedPlanId,
    matchedPlanName: skc.matchedPlanName,
    matchedPlanQuoteUsd: skc.matchedPlanQuoteUsd,
    matchedDiscountRate: skc.matchedDiscountRate,
    planTargetDropPct: skc.planTargetDropPct,
    matchSource: skc.matchSource,
    totalCostCny: skc.totalCostCny,
    targetDropPct,
    estimatedActivityUsd: economics.activityUsd,
    estimatedPpActivityUsd: economics.ppActivityUsd,
    estimatedSettlementCny: economics.settlementCny,
    estimatedProfitCny: economics.profitCny,
    estimatedCostMarginPct: economics.costMarginPct,
    riskFlags: [...riskFlags],
    riskNotes,
  };
}

function chunkArray<T>(list: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < list.length; i += size) {
    chunks.push(list.slice(i, i + size));
  }
  return chunks;
}

export interface GenerateDiscountProposalsInput {
  storeCode: string;
  skcSnapshots: readonly ProposalSkcInput[];
  campaigns: readonly ProposalCampaignInput[];
  now: Date;
  exchangeRateCnyPerUsd?: number;
  durationDays?: number;
  expiringSoonDays?: number;
}

/**
 * Generates strictly `pending_approval` discount proposals grouped into:
 * - `append_existing`: active `不限量/不限购` buckets matching drop %, <500 SKCs, >=7 days remaining
 * - `create_new`: new `不限量/不限购` campaign starting +15min for 29 days
 * - `seamless_renewal`: future `待生效` campaign starting `currentEnd + 14s` for 29 days
 *
 * NEVER appends unlimited-stock SKCs into a `限量` campaign, NEVER exceeds 500 SKCs/campaign,
 * and NEVER terminates a running campaign.
 */
export function generateDiscountProposals(
  input: GenerateDiscountProposalsInput,
): GeneratedProposal[] {
  const fx = input.exchangeRateCnyPerUsd ?? DEFAULT_EXCHANGE_RATE_CNY_PER_USD;
  const durationDays = Math.min(30, Math.max(1, Math.round(input.durationDays ?? SHEIN_DEFAULT_DURATION_DAYS)));
  const expiringSoonDays = input.expiringSoonDays ?? APPEND_MIN_REMAINING_DAYS;
  const now = input.now;

  const activeCampaigns = input.campaigns.filter((c) => {
    if (c.status !== "active") return false;
    if (c.endAt !== null) {
      const endMs = Date.parse(c.endAt);
      if (Number.isFinite(endMs) && endMs <= now.getTime()) return false;
    }
    return true;
  });
  const pendingCampaigns = input.campaigns.filter((c) => c.status === "pending");

  const activeBySkc = new Map<string, ProposalCampaignInput>();
  for (const campaign of activeCampaigns) {
    for (const skc of campaign.skcNames) {
      if (!activeBySkc.has(skc)) activeBySkc.set(skc, campaign);
    }
  }
  const pendingBySkc = new Map<string, ProposalCampaignInput[]>();
  for (const campaign of pendingCampaigns) {
    for (const skc of campaign.skcNames) {
      const list = pendingBySkc.get(skc) ?? [];
      list.push(campaign);
      pendingBySkc.set(skc, list);
    }
  }

  // Track mutable remaining capacity for eligible unlimited append buckets.
  const appendBuckets = activeCampaigns
    .filter((c) => {
      if (c.stockMode !== "unlimited" || c.purchaseLimitMode !== "unlimited") return false;
      if (c.dropPct === null || c.dropPct < SHEIN_MIN_DROP_PCT) return false;
      const rem = remainingDaysUntil(c.endAt, now);
      if (rem === null || rem < APPEND_MIN_REMAINING_DAYS) return false;
      return Math.max(c.skcCount, c.skcNames.length) < SHEIN_MAX_SKCS_PER_CAMPAIGN;
    })
    .map((campaign) => ({
      campaign,
      dropPct: Math.round(campaign.dropPct!),
      remainingCapacity: SHEIN_MAX_SKCS_PER_CAMPAIGN - Math.max(campaign.skcCount, campaign.skcNames.length),
    }));

  const limitedDropPcts = new Set<number>(
    activeCampaigns
      .filter((c) => c.stockMode === "limited" && c.dropPct !== null)
      .map((c) => Math.round(c.dropPct!)),
  );

  const onlineInStock = input.skcSnapshots.filter(
    (s) => s.shelfStatus === "online" && s.totalInventory > 0,
  );

  const appendGroups = new Map<string, { bucket: (typeof appendBuckets)[number]; skcs: ProposalSkcInput[] }>();
  const createGroups = new Map<number, ProposalSkcInput[]>();
  const renewalGroups = new Map<string, { campaign: ProposalCampaignInput; dropPct: number; skcs: ProposalSkcInput[] }>();

  for (const skc of onlineInStock) {
    const active = activeBySkc.get(skc.skc);
    const pendingList = pendingBySkc.get(skc.skc) ?? [];

    if (!active) {
      // Already queued in a pending campaign -> skip creating duplicate proposal.
      if (pendingList.length > 0) continue;
      const targetDropPct = clampDropPct(skc.planTargetDropPct);
      const bucket = appendBuckets.find(
        (b) => b.dropPct === targetDropPct && b.remainingCapacity > 0,
      );
      if (bucket) {
        bucket.remainingCapacity -= 1;
        const entry = appendGroups.get(bucket.campaign.activityId) ?? { bucket, skcs: [] };
        entry.skcs.push(skc);
        appendGroups.set(bucket.campaign.activityId, entry);
      } else {
        const list = createGroups.get(targetDropPct) ?? [];
        list.push(skc);
        createGroups.set(targetDropPct, list);
      }
      continue;
    }

    // Active campaign exists: check whether expiring soon without a scheduled seamless renewal.
    const rem = remainingDaysUntil(active.endAt, now);
    if (rem === null || rem <= 0 || rem > expiringSoonDays) continue;

    const activeEndMs = Date.parse(active.endAt!);
    const alreadyRenewed = pendingList.some((pending) => {
      if (!pending.startAt) return true;
      const pendingStartMs = Date.parse(pending.startAt);
      return Number.isFinite(pendingStartMs) && pendingStartMs >= activeEndMs - 60_000;
    });
    if (alreadyRenewed) continue;

    const renewalDropPct = clampDropPct(active.dropPct ?? skc.planTargetDropPct);
    const groupKey = `${active.activityId}::${renewalDropPct}`;
    const entry = renewalGroups.get(groupKey) ?? {
      campaign: active,
      dropPct: renewalDropPct,
      skcs: [],
    };
    entry.skcs.push(skc);
    renewalGroups.set(groupKey, entry);
  }

  const proposals: GeneratedProposal[] = [];

  for (const { bucket, skcs } of appendGroups.values()) {
    const items = skcs.map((skc) =>
      buildProposalItem({
        skc,
        targetDropPct: bucket.dropPct,
        currentActivityId: null,
        currentDropPct: null,
        limitedStockExisting: false,
        exchangeRateCnyPerUsd: fx,
      }),
    );
    const plannedStart = now;
    const plannedEnd = bucket.campaign.endAt ? new Date(bucket.campaign.endAt) : new Date(now.getTime() + durationDays * DAY_MS);
    proposals.push({
      actionMode: "append_existing",
      status: "pending_approval",
      activityName: bucket.campaign.name,
      targetActivityId: bucket.campaign.activityId,
      sourceActivityId: null,
      targetDropPct: bucket.dropPct,
      stockMode: "unlimited",
      purchaseLimitMode: "unlimited",
      durationDays,
      plannedStartAt: plannedStart.toISOString(),
      plannedEndAt: plannedEnd.toISOString(),
      riskFlags: collectProposalRiskFlags(items, bucket.dropPct),
      summary: summarizeProposalItems(items),
      items,
    });
  }

  for (const [dropPct, skcs] of [...createGroups.entries()].sort((a, b) => a[0] - b[0])) {
    const chunks = chunkArray(skcs, SHEIN_MAX_SKCS_PER_CAMPAIGN);
    const startAt = new Date(now.getTime() + FIFTEEN_MIN_MS);
    const endAt = new Date(startAt.getTime() + durationDays * DAY_MS);
    const hasLimitedSameDrop = limitedDropPcts.has(dropPct);
    chunks.forEach((chunk, index) => {
      const items = chunk.map((skc) =>
        buildProposalItem({
          skc,
          targetDropPct: dropPct,
          currentActivityId: null,
          currentDropPct: null,
          limitedStockExisting: hasLimitedSameDrop,
          exchangeRateCnyPerUsd: fx,
        }),
      );
      proposals.push({
        actionMode: "create_new",
        status: "pending_approval",
        activityName: formatSellerHubCampaignName(
          input.storeCode,
          startAt,
          dropPct,
          chunks.length > 1 ? index + 1 : undefined,
        ),
        targetActivityId: null,
        sourceActivityId: null,
        targetDropPct: dropPct,
        stockMode: "unlimited",
        purchaseLimitMode: "unlimited",
        durationDays,
        plannedStartAt: startAt.toISOString(),
        plannedEndAt: endAt.toISOString(),
        riskFlags: collectProposalRiskFlags(items, dropPct),
        summary: summarizeProposalItems(items),
        items,
      });
    });
  }

  for (const { campaign, dropPct, skcs } of renewalGroups.values()) {
    const baseEndMs = campaign.endAt ? Date.parse(campaign.endAt) : now.getTime();
    const startAt = new Date(baseEndMs + SEAMLESS_RENEWAL_OFFSET_SECONDS * 1000);
    const endAt = new Date(startAt.getTime() + durationDays * DAY_MS);
    const chunks = chunkArray(skcs, SHEIN_MAX_SKCS_PER_CAMPAIGN);
    chunks.forEach((chunk, index) => {
      const items = chunk.map((skc) =>
        buildProposalItem({
          skc,
          targetDropPct: dropPct,
          currentActivityId: campaign.activityId,
          currentDropPct: campaign.dropPct,
          limitedStockExisting: campaign.stockMode === "limited",
          exchangeRateCnyPerUsd: fx,
        }),
      );
      proposals.push({
        actionMode: "seamless_renewal",
        status: "pending_approval",
        activityName: formatSellerHubCampaignName(
          input.storeCode,
          startAt,
          dropPct,
          chunks.length > 1 ? index + 1 : undefined,
        ),
        targetActivityId: null,
        sourceActivityId: campaign.activityId,
        targetDropPct: dropPct,
        stockMode: "unlimited",
        purchaseLimitMode: "unlimited",
        durationDays,
        plannedStartAt: startAt.toISOString(),
        plannedEndAt: endAt.toISOString(),
        riskFlags: collectProposalRiskFlags(items, dropPct),
        summary: summarizeProposalItems(items),
        items,
      });
    });
  }

  return proposals;
}
