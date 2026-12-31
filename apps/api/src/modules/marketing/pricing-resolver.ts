import type { MarketingMatchSource } from "@commerce/contracts";
import type { SchemaDatabase } from "../../db/schema-db.js";
import {
  QUOTE_DRIFT_TOLERANCE_USD,
  retentionMultiplierToDropPct,
} from "./pricing-engine.js";

export interface SkcLookupInput {
  spu: string;
  skc: string;
  productCode: string;
  mainPriceUsd: number | null;
}

export interface ResolvedSkcPricingPlan {
  selectionId: string | null;
  planId: string | null;
  planName: string | null;
  planQuoteUsd: number | null;
  discountRate: number | null;
  targetDropPct: number | null;
  matchSource: MarketingMatchSource;
  totalCostCny: number | null;
  quoteDriftNote: string | null;
}

interface FirstListingRow {
  spu: string | null;
  planJson: string;
}

interface PublicationAttemptLinkRow {
  spu: string | null;
  productCode: string | null;
  platformDraftId: string | null;
  sourceProductId: string | null;
}

interface SelectionRow {
  selectionId: string;
  productCode: string;
  sourceProductId: string | null;
  publishingDraftId: string | null;
  forwarderId: string | null;
  pricingQuoteUsd: number | null;
  pricingDiscountRate: number | null;
  supplierPriceCny: number;
  shippingCostCny: number;
  weightKg: number;
  calculationsJson: string;
  decision: string;
  updatedAt: string;
}

interface PlanRow {
  planId: string;
  selectionId: string;
  forwarderId: string;
  name: string;
  quoteUsd: number;
  discountRate: number;
  isCurrent: number;
}

interface ForwarderSettingsRow {
  selectionId: string;
  forwarderId: string;
  supplierPriceCny: number;
  shippingCostCny: number;
  weightKg: number;
}

interface ForwarderRow {
  forwarderId: string;
  name: string;
  internationalFreightCnyPerKg: number;
  packingFeeCny: number;
  operationFeeCny: number;
  lastMileFeeCny: number;
}

function safeParseJson(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function asValidRetentionRate(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value > 0 && value <= 1 ? value : null;
}

function asPositiveNumber(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value > 0 ? value : null;
}

function round2(value: number): number {
  return Math.round((value + 1e-12) * 100) / 100;
}

function computeTotalCostCny(
  selection: SelectionRow | undefined,
  forwarderId: string | null,
  forwarderSettings: Map<string, ForwarderSettingsRow>,
  forwarders: Map<string, ForwarderRow>,
): number | null {
  if (!selection) return null;
  if (forwarderId) {
    const settings = forwarderSettings.get(`${selection.selectionId}::${forwarderId}`);
    const forwarder = forwarders.get(forwarderId);
    if (settings && forwarder) {
      return round2(
        settings.supplierPriceCny
          + settings.shippingCostCny
          + settings.weightKg * forwarder.internationalFreightCnyPerKg
          + forwarder.packingFeeCny
          + forwarder.operationFeeCny
          + forwarder.lastMileFeeCny,
      );
    }
  }
  const calcs = safeParseJson(selection.calculationsJson);
  const fromCalc = asPositiveNumber(calcs?.totalCostCny);
  if (fromCalc !== null) return round2(fromCalc);
  if (forwarderId) {
    const forwarder = forwarders.get(forwarderId);
    if (forwarder) {
      return round2(
        selection.supplierPriceCny
          + selection.shippingCostCny
          + selection.weightKg * forwarder.internationalFreightCnyPerKg
          + forwarder.packingFeeCny
          + forwarder.operationFeeCny
          + forwarder.lastMileFeeCny,
      );
    }
  }
  return null;
}

function buildQuoteDriftNote(
  mainPriceUsd: number | null,
  matchedPlanId: string | null,
  matchedPlanQuoteUsd: number | null,
  selectionPlans: readonly PlanRow[],
  forwarders: Map<string, ForwarderRow>,
): string | null {
  if (mainPriceUsd === null || mainPriceUsd <= 0) return null;
  if (
    matchedPlanQuoteUsd !== null
    && Math.abs(mainPriceUsd - matchedPlanQuoteUsd) <= QUOTE_DRIFT_TOLERANCE_USD
  ) {
    return null;
  }
  const altHit = selectionPlans.find(
    (plan) =>
      plan.planId !== matchedPlanId
      && Math.abs(mainPriceUsd - plan.quoteUsd) <= QUOTE_DRIFT_TOLERANCE_USD,
  );
  if (altHit) {
    const drop = retentionMultiplierToDropPct(altHit.discountRate);
    const forwarderLabel = forwarders.get(altHit.forwarderId)?.name ?? altHit.forwarderId;
    return `现报价命中「${altHit.name}」$${altHit.quoteUsd.toFixed(2)}→降${drop}% [${forwarderLabel}]`;
  }
  if (matchedPlanQuoteUsd !== null) {
    const diff = mainPriceUsd - matchedPlanQuoteUsd;
    return `报价差${diff >= 0 ? "+" : ""}${diff.toFixed(2)}`;
  }
  return null;
}

/**
 * 3-tier pricing-plan resolver matching the live-verified audit on `鞋01`:
 *   Tier 1: `publishing.first_listing_runs` -> `plan_json.planId` (or snapshotted `plan_json.discountRate` / selection fallback)
 *   Tier 2: `publishing.publication_attempts` -> `publishing_drafts` -> `placement_tasks` -> `selection.product_selections`
 *   Tier 3: `selection.product_selections.product_code` fallback (preferring `decision = 'selected'`, newest `updated_at`)
 */
export async function resolveSkcPricingPlans(input: {
  publishingDb: SchemaDatabase;
  selectionDb: SchemaDatabase;
  storeId: string;
  skcs: readonly SkcLookupInput[];
}): Promise<Map<string, ResolvedSkcPricingPlan>> {
  const result = new Map<string, ResolvedSkcPricingPlan>();
  if (input.skcs.length === 0) return result;

  const spus = [...new Set(input.skcs.map((s) => s.spu.trim()).filter(Boolean))];
  const productCodes = [...new Set(input.skcs.map((s) => s.productCode.trim()).filter(Boolean))];

  // Load publishing links (Tier 1 & Tier 2) in parallel.
  const [firstListingRows, attemptRows, primarySettingRow, forwarderRows] = await Promise.all([
    spus.length > 0
      ? input.publishingDb.query<FirstListingRow & Record<string, unknown>>(
          `
            SELECT COALESCE(fl.spu, a.platform_product_id) AS spu, fl.plan_json AS "planJson"
            FROM first_listing_runs fl
            LEFT JOIN publication_attempts a ON a.attempt_id = fl.attempt_id
            WHERE fl.store_id = $1
              AND COALESCE(fl.spu, a.platform_product_id) = ANY($2::text[])
            ORDER BY fl.checked_at DESC NULLS LAST
          `,
          [input.storeId, spus],
        )
      : Promise.resolve([]),
    spus.length > 0 || productCodes.length > 0
      ? input.publishingDb.query<PublicationAttemptLinkRow & Record<string, unknown>>(
          `
            SELECT
              a.platform_product_id AS spu,
              a.product_code AS "productCode",
              t.platform_product_id AS "platformDraftId",
              t.source_product_id AS "sourceProductId"
            FROM publication_attempts a
            JOIN publishing_drafts d ON d.draft_id = a.draft_id
            JOIN placement_tasks t ON t.task_id = d.task_id
            WHERE a.store_id = $1
              AND a.history_removed_at IS NULL
              AND (
                ($2::text[] <> ARRAY[]::text[] AND a.platform_product_id = ANY($2::text[]))
                OR ($3::text[] <> ARRAY[]::text[] AND a.product_code = ANY($3::text[]))
              )
            ORDER BY a.created_at DESC
          `,
          [input.storeId, spus, productCodes],
        )
      : Promise.resolve([]),
    input.selectionDb.queryOne<{ primaryForwarderId: string }>(
      `SELECT primary_forwarder_id AS "primaryForwarderId" FROM selection_settings WHERE settings_id = 'default'`,
    ),
    input.selectionDb.query<ForwarderRow & Record<string, unknown>>(
      `
        SELECT
          forwarder_id AS "forwarderId",
          name,
          international_freight_cny_per_kg AS "internationalFreightCnyPerKg",
          packing_fee_cny AS "packingFeeCny",
          operation_fee_cny AS "operationFeeCny",
          last_mile_fee_cny AS "lastMileFeeCny"
        FROM forwarders
      `,
    ),
  ]);

  const primaryForwarderId = primarySettingRow?.primaryForwarderId ?? null;
  const forwarders = new Map(forwarderRows.map((row) => [row.forwarderId, row]));

  const firstListingBySpu = new Map<string, Record<string, unknown>>();
  for (const row of firstListingRows) {
    if (!row.spu || firstListingBySpu.has(row.spu)) continue;
    const parsed = safeParseJson(row.planJson);
    if (parsed) firstListingBySpu.set(row.spu, parsed);
  }

  const attemptsBySpu = new Map<string, PublicationAttemptLinkRow[]>();
  const attemptsByCode = new Map<string, PublicationAttemptLinkRow[]>();
  const draftIds = new Set<string>();
  const sourceProductIds = new Set<string>();
  for (const row of attemptRows) {
    if (row.spu) {
      const list = attemptsBySpu.get(row.spu) ?? [];
      list.push(row);
      attemptsBySpu.set(row.spu, list);
    }
    if (row.productCode) {
      const list = attemptsByCode.get(row.productCode) ?? [];
      list.push(row);
      attemptsByCode.set(row.productCode, list);
    }
    if (row.platformDraftId) draftIds.add(row.platformDraftId);
    if (row.sourceProductId) sourceProductIds.add(row.sourceProductId);
  }

  const referencedSelectionIds = new Set<string>();
  const referencedPlanIds = new Set<string>();
  for (const planObj of firstListingBySpu.values()) {
    if (typeof planObj.selectionId === "string" && planObj.selectionId.trim()) {
      referencedSelectionIds.add(planObj.selectionId.trim());
    }
    if (typeof planObj.planId === "string" && planObj.planId.trim()) {
      referencedPlanIds.add(planObj.planId.trim());
    }
  }

  const selectionIdsArr = [...referencedSelectionIds];
  const draftIdsArr = [...draftIds];
  const sourceIdsArr = [...sourceProductIds];

  const selectionRows =
    selectionIdsArr.length > 0 || draftIdsArr.length > 0 || sourceIdsArr.length > 0 || productCodes.length > 0
      ? await input.selectionDb.query<SelectionRow & Record<string, unknown>>(
          `
            SELECT
              selection_id AS "selectionId",
              product_code AS "productCode",
              source_product_id AS "sourceProductId",
              publishing_draft_id AS "publishingDraftId",
              forwarder_id AS "forwarderId",
              pricing_quote_usd AS "pricingQuoteUsd",
              pricing_discount_rate AS "pricingDiscountRate",
              supplier_price_cny AS "supplierPriceCny",
              shipping_cost_cny AS "shippingCostCny",
              weight_kg AS "weightKg",
              calculations_json AS "calculationsJson",
              decision,
              updated_at AS "updatedAt"
            FROM product_selections
            WHERE ($1::text[] <> ARRAY[]::text[] AND selection_id = ANY($1::text[]))
               OR ($2::text[] <> ARRAY[]::text[] AND publishing_draft_id = ANY($2::text[]))
               OR ($3::text[] <> ARRAY[]::text[] AND source_product_id = ANY($3::text[]))
               OR ($4::text[] <> ARRAY[]::text[] AND product_code = ANY($4::text[]))
            ORDER BY CASE WHEN decision = 'selected' THEN 0 ELSE 1 END, updated_at DESC
          `,
          [selectionIdsArr, draftIdsArr, sourceIdsArr, productCodes],
        )
      : [];

  const allSelectionIds = [...new Set([...selectionIdsArr, ...selectionRows.map((r) => r.selectionId)])];
  const planIdsArr = [...referencedPlanIds];

  const [planRows, fwdSettingsRows] = await Promise.all([
    allSelectionIds.length > 0 || planIdsArr.length > 0
      ? input.selectionDb.query<PlanRow & Record<string, unknown>>(
          `
            SELECT
              plan_id AS "planId",
              selection_id AS "selectionId",
              forwarder_id AS "forwarderId",
              name,
              quote_usd AS "quoteUsd",
              discount_rate AS "discountRate",
              is_current AS "isCurrent"
            FROM product_selection_pricing_plans
            WHERE ($1::text[] <> ARRAY[]::text[] AND selection_id = ANY($1::text[]))
               OR ($2::text[] <> ARRAY[]::text[] AND plan_id = ANY($2::text[]))
          `,
          [allSelectionIds, planIdsArr],
        )
      : Promise.resolve([]),
    allSelectionIds.length > 0
      ? input.selectionDb.query<ForwarderSettingsRow & Record<string, unknown>>(
          `
            SELECT
              selection_id AS "selectionId",
              forwarder_id AS "forwarderId",
              supplier_price_cny AS "supplierPriceCny",
              shipping_cost_cny AS "shippingCostCny",
              weight_kg AS "weightKg"
            FROM product_selection_forwarder_settings
            WHERE selection_id = ANY($1::text[])
          `,
          [allSelectionIds],
        )
      : Promise.resolve([]),
  ]);

  const selectionById = new Map(selectionRows.map((r) => [r.selectionId, r]));
  const selectionByDraftId = new Map<string, SelectionRow>();
  const selectionBySourceId = new Map<string, SelectionRow>();
  const selectionsByCode = new Map<string, SelectionRow[]>();
  for (const row of selectionRows) {
    if (row.publishingDraftId && !selectionByDraftId.has(row.publishingDraftId)) {
      selectionByDraftId.set(row.publishingDraftId, row);
    }
    if (row.sourceProductId && !selectionBySourceId.has(row.sourceProductId)) {
      selectionBySourceId.set(row.sourceProductId, row);
    }
    if (row.productCode) {
      const list = selectionsByCode.get(row.productCode) ?? [];
      list.push(row);
      selectionsByCode.set(row.productCode, list);
    }
  }

  const planById = new Map(planRows.map((p) => [p.planId, p]));
  const plansBySelection = new Map<string, PlanRow[]>();
  for (const plan of planRows) {
    const list = plansBySelection.get(plan.selectionId) ?? [];
    list.push(plan);
    plansBySelection.set(plan.selectionId, list);
  }
  const fwdSettingsMap = new Map(
    fwdSettingsRows.map((s) => [`${s.selectionId}::${s.forwarderId}`, s]),
  );

  const pickCurrentPlan = (selection: SelectionRow | undefined, preferredFwdId?: string | null) => {
    if (!selection) return { plan: undefined, forwarderId: preferredFwdId ?? primaryForwarderId };
    const effectiveFwdId = preferredFwdId ?? selection.forwarderId ?? primaryForwarderId;
    const plans = plansBySelection.get(selection.selectionId) ?? [];
    const currentForFwd = effectiveFwdId
      ? plans.find((p) => p.forwarderId === effectiveFwdId && p.isCurrent === 1)
      : undefined;
    const anyCurrent = plans.find((p) => p.isCurrent === 1);
    return { plan: currentForFwd ?? anyCurrent, forwarderId: effectiveFwdId };
  };

  for (const skc of input.skcs) {
    // Tier 1: first_listing_runs
    const flPlan = firstListingBySpu.get(skc.spu);
    if (flPlan) {
      const planId = typeof flPlan.planId === "string" && flPlan.planId.trim() ? flPlan.planId.trim() : null;
      const selectionId =
        typeof flPlan.selectionId === "string" && flPlan.selectionId.trim()
          ? flPlan.selectionId.trim()
          : null;
      const forwarderId =
        typeof flPlan.forwarderId === "string" && flPlan.forwarderId.trim()
          ? flPlan.forwarderId.trim()
          : null;
      const quoteCents = typeof flPlan.quoteCents === "number" && Number.isFinite(flPlan.quoteCents)
        ? flPlan.quoteCents
        : null;
      const snapshotDiscountRate = asValidRetentionRate(flPlan.discountRate);
      const snapshotPlanName =
        typeof flPlan.planName === "string" && flPlan.planName.trim() ? flPlan.planName.trim() : null;

      const dbPlan = planId ? planById.get(planId) : undefined;
      const selection = selectionId ? selectionById.get(selectionId) : undefined;
      const fallback = dbPlan ? undefined : pickCurrentPlan(selection, forwarderId);
      const resolvedFwdId = dbPlan?.forwarderId ?? forwarderId ?? fallback?.forwarderId ?? null;

      const discountRate =
        snapshotDiscountRate
        ?? (dbPlan ? asValidRetentionRate(dbPlan.discountRate) : null)
        ?? (fallback?.plan ? asValidRetentionRate(fallback.plan.discountRate) : null)
        ?? asValidRetentionRate(selection?.pricingDiscountRate);
      const snapshotQuoteUsd = quoteCents !== null ? round2(quoteCents / 100) : null;
      const planQuoteUsd =
        (snapshotDiscountRate !== null ? snapshotQuoteUsd : null)
        ?? (dbPlan ? dbPlan.quoteUsd : null)
        ?? snapshotQuoteUsd
        ?? (fallback?.plan ? fallback.plan.quoteUsd : null)
        ?? asPositiveNumber(selection?.pricingQuoteUsd);
      const resolvedPlanId = dbPlan?.planId ?? planId ?? fallback?.plan?.planId ?? null;
      const resolvedPlanName = snapshotPlanName ?? dbPlan?.name ?? fallback?.plan?.name ?? null;
      const totalCostCny = computeTotalCostCny(selection, resolvedFwdId, fwdSettingsMap, forwarders);
      const selectionPlans = selection ? (plansBySelection.get(selection.selectionId) ?? []) : [];

      result.set(skc.skc, {
        selectionId: selection?.selectionId ?? selectionId,
        planId: resolvedPlanId,
        planName: resolvedPlanName,
        planQuoteUsd,
        discountRate,
        targetDropPct: discountRate !== null ? retentionMultiplierToDropPct(discountRate) : null,
        matchSource: "first_listing",
        totalCostCny,
        quoteDriftNote: buildQuoteDriftNote(
          skc.mainPriceUsd,
          resolvedPlanId,
          planQuoteUsd,
          selectionPlans,
          forwarders,
        ),
      });
      continue;
    }

    // Tier 2: publication_attempts -> publishing_drafts -> placement_tasks -> product_selections
    const attemptCandidates = [
      ...(attemptsBySpu.get(skc.spu) ?? []),
      ...(skc.productCode ? (attemptsByCode.get(skc.productCode) ?? []) : []),
    ];
    let tier2Selection: SelectionRow | undefined;
    for (const attempt of attemptCandidates) {
      if (attempt.platformDraftId && selectionByDraftId.has(attempt.platformDraftId)) {
        tier2Selection = selectionByDraftId.get(attempt.platformDraftId);
        break;
      }
      if (attempt.sourceProductId && selectionBySourceId.has(attempt.sourceProductId)) {
        tier2Selection = selectionBySourceId.get(attempt.sourceProductId);
        break;
      }
      if (attempt.productCode && selectionsByCode.has(attempt.productCode)) {
        tier2Selection = selectionsByCode.get(attempt.productCode)?.[0];
        break;
      }
    }
    if (tier2Selection) {
      const { plan, forwarderId } = pickCurrentPlan(tier2Selection);
      const discountRate =
        (plan ? asValidRetentionRate(plan.discountRate) : null)
        ?? asValidRetentionRate(tier2Selection.pricingDiscountRate);
      const planQuoteUsd = plan?.quoteUsd ?? asPositiveNumber(tier2Selection.pricingQuoteUsd);
      const totalCostCny = computeTotalCostCny(tier2Selection, forwarderId, fwdSettingsMap, forwarders);
      const selectionPlans = plansBySelection.get(tier2Selection.selectionId) ?? [];

      result.set(skc.skc, {
        selectionId: tier2Selection.selectionId,
        planId: plan?.planId ?? null,
        planName: plan?.name ?? null,
        planQuoteUsd,
        discountRate,
        targetDropPct: discountRate !== null ? retentionMultiplierToDropPct(discountRate) : null,
        matchSource: "publication_attempt",
        totalCostCny,
        quoteDriftNote: buildQuoteDriftNote(
          skc.mainPriceUsd,
          plan?.planId ?? null,
          planQuoteUsd,
          selectionPlans,
          forwarders,
        ),
      });
      continue;
    }

    // Tier 3: product_selections.product_code fallback
    const fallbackMatches = skc.productCode ? (selectionsByCode.get(skc.productCode) ?? []) : [];
    const tier3Selection = fallbackMatches[0];
    if (tier3Selection) {
      const { plan, forwarderId } = pickCurrentPlan(tier3Selection);
      const discountRate =
        (plan ? asValidRetentionRate(plan.discountRate) : null)
        ?? asValidRetentionRate(tier3Selection.pricingDiscountRate);
      const planQuoteUsd = plan?.quoteUsd ?? asPositiveNumber(tier3Selection.pricingQuoteUsd);
      const totalCostCny = computeTotalCostCny(tier3Selection, forwarderId, fwdSettingsMap, forwarders);
      const selectionPlans = plansBySelection.get(tier3Selection.selectionId) ?? [];
      const multiConflict =
        fallbackMatches.length > 1
          ? `product_code匹配${fallbackMatches.length}条选品记录`
          : null;
      const driftNote = buildQuoteDriftNote(
        skc.mainPriceUsd,
        plan?.planId ?? null,
        planQuoteUsd,
        selectionPlans,
        forwarders,
      );

      result.set(skc.skc, {
        selectionId: tier3Selection.selectionId,
        planId: plan?.planId ?? null,
        planName: plan?.name ?? null,
        planQuoteUsd,
        discountRate,
        targetDropPct: discountRate !== null ? retentionMultiplierToDropPct(discountRate) : null,
        matchSource: "product_code_fallback",
        totalCostCny,
        quoteDriftNote: [driftNote, multiConflict].filter(Boolean).join("；") || null,
      });
      continue;
    }

    // Unmatched
    result.set(skc.skc, {
      selectionId: null,
      planId: null,
      planName: null,
      planQuoteUsd: null,
      discountRate: null,
      targetDropPct: null,
      matchSource: "unmatched",
      totalCostCny: null,
      quoteDriftNote: null,
    });
  }

  return result;
}
