import { z } from "zod";

export const marketingActionModes = [
  "create_new",
  "append_existing",
  "seamless_renewal",
] as const;
export const marketingActionModeSchema = z.enum(marketingActionModes);
export type MarketingActionMode = z.infer<typeof marketingActionModeSchema>;

export const marketingProposalStatuses = [
  "pending_approval",
  "approved",
  "rejected",
  "executing",
  "executed",
  "dry_run_verified",
  "failed",
  "blocked_captcha",
  "superseded",
] as const;
export const marketingProposalStatusSchema = z.enum(marketingProposalStatuses);
export type MarketingProposalStatus = z.infer<typeof marketingProposalStatusSchema>;

export const marketingMatchSources = [
  "first_listing",
  "publication_attempt",
  "product_code_fallback",
  "unmatched",
] as const;
export const marketingMatchSourceSchema = z.enum(marketingMatchSources);
export type MarketingMatchSource = z.infer<typeof marketingMatchSourceSchema>;

export const marketingRiskFlags = [
  "loss_risk",
  "legacy_plan_mismatch",
  "limited_stock_existing",
  "unmatched_plan",
  "skip_recommended",
  "missing_main_price",
  "high_drop_confirmation_required",
] as const;
export const marketingRiskFlagSchema = z.enum(marketingRiskFlags);
export type MarketingRiskFlag = z.infer<typeof marketingRiskFlagSchema>;

export const marketingStockModes = ["unlimited", "limited", "unknown"] as const;
export const marketingStockModeSchema = z.enum(marketingStockModes);
export type MarketingStockMode = z.infer<typeof marketingStockModeSchema>;

export const marketingCampaignStatuses = [
  "active",
  "pending",
  "ended",
  "terminated",
  "unknown",
] as const;
export const marketingCampaignStatusSchema = z.enum(marketingCampaignStatuses);
export type MarketingCampaignStatus = z.infer<typeof marketingCampaignStatusSchema>;

export const platformCampaignStatuses = [
  "hosted",
  "enrolled",
  "available",
  "ended",
  "unknown",
] as const;
export const platformCampaignStatusSchema = z.enum(platformCampaignStatuses);
export type PlatformCampaignStatus = z.infer<typeof platformCampaignStatusSchema>;

export const platformCampaignRecommendations = [
  "hosted_ok",
  "eligible",
  "skip_recommended",
  "review",
] as const;
export const platformCampaignRecommendationSchema = z.enum(platformCampaignRecommendations);
export type PlatformCampaignRecommendation = z.infer<typeof platformCampaignRecommendationSchema>;

export const marketingInspectRequestSchema = z.object({
  includeOpenApi: z.boolean().default(true),
});
export type MarketingInspectRequest = z.infer<typeof marketingInspectRequestSchema>;

export const marketingPatchProposalSchema = z.object({
  targetDropPct: z.number().int().min(5).max(90).optional(),
  activityName: z.string().min(1).max(120).optional(),
  durationDays: z.number().int().min(1).max(30).optional(),
  plannedStartAt: z.string().datetime().optional(),
  plannedEndAt: z.string().datetime().optional(),
  items: z
    .array(
      z.object({
        skc: z.string().min(1),
        included: z.boolean().optional(),
      }),
    )
    .optional(),
});
export type MarketingPatchProposalRequest = z.infer<typeof marketingPatchProposalSchema>;

export const marketingApproveProposalSchema = z.object({
  dryRun: z.boolean().default(false),
  approvedBy: z.string().min(1).max(128).optional(),
  enqueueExecution: z.boolean().default(true),
});
export type MarketingApproveProposalRequest = z.infer<typeof marketingApproveProposalSchema>;

export const marketingExecuteProposalSchema = z.object({
  dryRun: z.boolean().default(false),
});
export type MarketingExecuteProposalRequest = z.infer<typeof marketingExecuteProposalSchema>;

export const marketingRejectProposalSchema = z.object({
  reason: z.string().max(500).optional(),
});
export type MarketingRejectProposalRequest = z.infer<typeof marketingRejectProposalSchema>;

export const scrapedDiscountCampaignSkcSchema = z.object({
  skc: z.string().min(1),
  spu: z.string().optional(),
  color: z.string().optional(),
  origUsd: z.number().finite().positive().nullable().optional(),
  activityUsd: z.number().finite().nonnegative().nullable().optional(),
  dropPct: z.number().finite().min(0).max(100).nullable().optional(),
});
export type ScrapedDiscountCampaignSkc = z.infer<typeof scrapedDiscountCampaignSkcSchema>;

export const scrapedDiscountCampaignSchema = z.object({
  activityId: z.string().min(1),
  name: z.string().min(1),
  status: marketingCampaignStatusSchema,
  toolId: z.string().default("30"),
  dropPct: z.number().finite().min(0).max(100).nullable(),
  stockMode: marketingStockModeSchema.default("unknown"),
  purchaseLimitMode: marketingStockModeSchema.default("unknown"),
  startAt: z.string().nullable().optional(),
  endAt: z.string().nullable().optional(),
  skcCount: z.number().int().nonnegative().default(0),
  skcNames: z.array(z.string()).default([]),
  skcDetails: z.array(scrapedDiscountCampaignSkcSchema).default([]),
  detailUrl: z.string().optional(),
});
export type ScrapedDiscountCampaign = z.infer<typeof scrapedDiscountCampaignSchema>;

export const scrapedPlatformCampaignSchema = z.object({
  campaignId: z.string().min(1),
  name: z.string().min(1),
  campaignType: z.string().default("unknown"),
  status: platformCampaignStatusSchema,
  hostedCount: z.number().int().nonnegative().nullable().optional(),
  eligibleCount: z.number().int().nonnegative().nullable().optional(),
  merchantFundedPct: z.number().finite().min(0).max(100).nullable().optional(),
  stacksWithLimitedDiscount: z.boolean().default(false),
  nonCancellable: z.boolean().default(false),
  startAt: z.string().nullable().optional(),
  endAt: z.string().nullable().optional(),
  rawSummary: z.record(z.string(), z.unknown()).optional(),
});
export type ScrapedPlatformCampaign = z.infer<typeof scrapedPlatformCampaignSchema>;

export const scrapedSkcSnapshotSchema = z.object({
  spu: z.string().min(1),
  skc: z.string().min(1),
  productCode: z.string().default(""),
  title: z.string().default(""),
  color: z.string().default(""),
  imageUrl: z.string().default(""),
  shelfStatus: z.enum(["online", "offline"]).default("online"),
  firstShelfTime: z.string().nullable().optional(),
  mainPriceUsd: z.number().finite().positive().nullable(),
  ppPriceUsd: z.number().finite().positive().nullable().optional(),
  mainInventory: z.number().int().nonnegative().default(0),
  ppInventory: z.number().int().nonnegative().default(0),
  totalInventory: z.number().int().nonnegative().default(0),
  regularSizePricesUsd: z.array(z.number().finite().positive()).default([]),
});
export type ScrapedSkcSnapshot = z.infer<typeof scrapedSkcSnapshotSchema>;

export const marketingInspectJobPayloadSchema = z.object({
  storeId: z.string().min(1),
  storeName: z.string().optional(),
  externalStoreId: z.string().optional(),
  externalStoreName: z.string().optional(),
  trigger: z.enum(["manual", "first_listing_listed", "scheduled_readonly"]).default("manual"),
  spu: z.string().optional(),
  skcNames: z.array(z.string()).optional(),
  includeOpenApi: z.boolean().default(true),
});
export type MarketingInspectJobPayload = z.infer<typeof marketingInspectJobPayloadSchema>;

export const marketingInspectJobResultSchema = z.object({
  storeId: z.string().min(1),
  externalStoreId: z.string().optional(),
  status: z.enum(["ok", "blocked_captcha", "needs_login", "failed"]).default("ok"),
  needsHuman: z.boolean().default(false),
  origin: z.string().optional(),
  inspectedAt: z.string(),
  discountCampaigns: z.array(scrapedDiscountCampaignSchema).default([]),
  platformCampaigns: z.array(scrapedPlatformCampaignSchema).default([]),
  skcSnapshots: z.array(scrapedSkcSnapshotSchema).optional(),
  errorCode: z.string().optional(),
  errorDetail: z.string().optional(),
});
export type MarketingInspectJobResult = z.infer<typeof marketingInspectJobResultSchema>;

export const discountSkuAuditRowSchema = z.object({
  skc: z.string().min(1),
  sku: z.string().optional(),
  size: z.string().optional(),
  origUsd: z.number().finite().positive(),
  activityUsd: z.number().finite().nonnegative(),
  dropPct: z.number().finite().min(0).max(100),
});
export type DiscountSkuAuditRow = z.infer<typeof discountSkuAuditRowSchema>;

export const marketingExecuteDiscountJobPayloadSchema = z.object({
  proposalId: z.string().min(1),
  storeId: z.string().min(1),
  storeName: z.string().optional(),
  externalStoreId: z.string().optional(),
  externalStoreName: z.string().optional(),
  actionMode: marketingActionModeSchema,
  activityName: z.string().min(1).max(120),
  targetActivityId: z.string().optional(),
  sourceActivityId: z.string().optional(),
  sourceEndAt: z.string().optional(),
  targetDropPct: z.number().int().min(5).max(90),
  stockMode: z.literal("unlimited").default("unlimited"),
  purchaseLimitMode: z.literal("unlimited").default("unlimited"),
  durationDays: z.number().int().min(1).max(30).default(29),
  plannedStartAt: z.string().optional(),
  plannedEndAt: z.string().optional(),
  skcs: z.array(z.string().min(1)).min(1).max(500),
  dryRun: z.boolean().default(false),
});
export type MarketingExecuteDiscountJobPayload = z.infer<
  typeof marketingExecuteDiscountJobPayloadSchema
>;

export const marketingExecuteDiscountJobResultSchema = z.object({
  proposalId: z.string().min(1),
  storeId: z.string().min(1),
  actionMode: marketingActionModeSchema,
  status: z.enum([
    "verified",
    "dry_run_verified",
    "blocked_captcha",
    "verification_mismatch",
    "needs_login",
    "failed",
  ]),
  dryRun: z.boolean().default(false),
  needsHuman: z.boolean().default(false),
  activityId: z.string().nullable().optional(),
  activityName: z.string().optional(),
  plannedStartAt: z.string().optional(),
  plannedEndAt: z.string().optional(),
  startLa: z.string().optional(),
  endLa: z.string().optional(),
  submitClickCount: z.number().int().nonnegative().default(0),
  stepsOrder: z.array(z.string()).default([]),
  preSubmitAudit: z
    .object({
      passed: z.boolean(),
      skcCount: z.number().int().nonnegative(),
      skuCount: z.number().int().nonnegative(),
      minDropPct: z.number().nullable(),
      maxDropPct: z.number().nullable(),
      mismatches: z.array(z.string()).default([]),
      rows: z.array(discountSkuAuditRowSchema).default([]),
    })
    .optional(),
  modalAudit: z
    .object({
      triggered: z.boolean(),
      approved: z.boolean(),
      listedCount: z.number().int().nonnegative(),
      mismatches: z.array(z.string()).default([]),
    })
    .optional(),
  detailVerification: z
    .object({
      verified: z.boolean(),
      detailUrl: z.string().optional(),
      campaignStatus: marketingCampaignStatusSchema.optional(),
      stockMode: marketingStockModeSchema.optional(),
      purchaseLimitMode: marketingStockModeSchema.optional(),
      expectedSkcCount: z.number().int().nonnegative(),
      verifiedSkcCount: z.number().int().nonnegative(),
      missingSkcs: z.array(z.string()).default([]),
      mismatchedSkcs: z.array(z.string()).default([]),
      skcNames: z.array(z.string()).optional(),
      startLa: z.string().optional(),
      endLa: z.string().optional(),
    })
    .optional(),
  errorCode: z.string().optional(),
  errorDetail: z.string().optional(),
});
export type MarketingExecuteDiscountJobResult = z.infer<
  typeof marketingExecuteDiscountJobResultSchema
>;

export interface MarketingStoreOption {
  storeId: string;
  name: string;
  platformStoreId: string;
  openApiReady: boolean;
  ziniaoReady: boolean;
  ziniaoExternalStoreId: string | null;
  ziniaoExternalStoreName: string | null;
}

export interface MarketingKpiSummary {
  storeCount: number;
  onlineSkcCount: number;
  inStockSkcCount: number;
  coveredSkcCount: number;
  uncoveredInStockCount: number;
  coveragePct: number;
  expiringSoonCampaignCount: number;
  pendingProposalCount: number;
  approvedProposalCount: number;
  executedProposalCount: number;
  lossRiskItemCount: number;
  hostedPlatformCampaignCount: number;
  skipRecommendedCampaignCount: number;
}

export interface MarketingJobSummary {
  id: string;
  type: string;
  status: string;
  storeId: string | null;
  proposalId: string | null;
  errorCode: string | null;
  errorDetail: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MarketingOverviewResponse {
  stores: MarketingStoreOption[];
  selectedStoreId: string | null;
  kpis: MarketingKpiSummary;
  recentJobs: MarketingJobSummary[];
}

export interface MarketingStoreSkcView {
  storeId: string;
  skc: string;
  spu: string;
  productCode: string;
  title: string;
  color: string;
  imageUrl: string;
  shelfStatus: "online" | "offline";
  firstShelfTime: string | null;
  mainPriceUsd: number | null;
  ppPriceUsd: number | null;
  mainInventory: number;
  ppInventory: number;
  totalInventory: number;
  regularSizePricesUsd: number[];
  matchedSelectionId: string | null;
  matchedPlanId: string | null;
  matchedPlanName: string | null;
  matchedPlanQuoteUsd: number | null;
  matchedDiscountRate: number | null;
  targetDropPct: number | null;
  matchSource: MarketingMatchSource;
  totalCostCny: number | null;
  activeActivityId: string | null;
  activeDropPct: number | null;
  activeEndAt: string | null;
  activeStockMode: MarketingStockMode | null;
  pendingActivityId: string | null;
  pendingDropPct: number | null;
  pendingStartAt: string | null;
  estimatedActivityUsd: number | null;
  estimatedSettlementCny: number | null;
  estimatedProfitCny: number | null;
  estimatedCostMarginPct: number | null;
  quoteDriftNote: string | null;
  riskFlags: MarketingRiskFlag[];
  capturedAt: string;
}

export interface MarketingDiscountCampaignView {
  storeId: string;
  activityId: string;
  name: string;
  status: MarketingCampaignStatus;
  toolId: string;
  dropPct: number | null;
  stockMode: MarketingStockMode;
  purchaseLimitMode: MarketingStockMode;
  startAt: string | null;
  endAt: string | null;
  remainingDays: number | null;
  expiringSoon: boolean;
  hasPendingRenewal: boolean;
  skcCount: number;
  skcNames: string[];
  detailUrl: string | null;
  syncedAt: string;
}

export interface MarketingPlatformCampaignView {
  storeId: string;
  campaignId: string;
  name: string;
  campaignType: string;
  status: PlatformCampaignStatus;
  hostedCount: number | null;
  eligibleCount: number | null;
  merchantFundedPct: number | null;
  stacksWithLimitedDiscount: boolean;
  nonCancellable: boolean;
  startAt: string | null;
  endAt: string | null;
  recommendation: PlatformCampaignRecommendation;
  riskFlags: MarketingRiskFlag[];
  riskReason: string | null;
  syncedAt: string;
}

export interface MarketingProposalItemView {
  proposalId: string;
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
  verified: boolean | null;
  verifiedActivityUsd: number | null;
}

export interface MarketingProposalSummary {
  totalSkcCount: number;
  includedSkcCount: number;
  lossRiskCount: number;
  legacyMismatchCount: number;
  unmatchedCount: number;
  limitedStockExistingCount: number;
  requiresHighDropModal: boolean;
  minProfitCny: number | null;
  avgCostMarginPct: number | null;
}

export interface MarketingProposalView {
  proposalId: string;
  storeId: string;
  storeName: string | null;
  actionMode: MarketingActionMode;
  status: MarketingProposalStatus;
  activityName: string;
  targetActivityId: string | null;
  sourceActivityId: string | null;
  targetDropPct: number;
  stockMode: "unlimited";
  purchaseLimitMode: "unlimited";
  durationDays: number;
  plannedStartAt: string | null;
  plannedEndAt: string | null;
  dryRun: boolean;
  executionJobId: string | null;
  resultActivityId: string | null;
  riskFlags: MarketingRiskFlag[];
  summary: MarketingProposalSummary;
  receipt: Record<string, unknown> | null;
  errorCode: string | null;
  errorDetail: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
  rejectedAt: string | null;
  rejectedReason: string | null;
  executedAt: string | null;
  createdAt: string;
  updatedAt: string;
  items: MarketingProposalItemView[];
}
