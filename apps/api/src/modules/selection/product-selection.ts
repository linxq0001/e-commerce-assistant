import { runShoePublishing } from "./shoe-publishing.js";
import { discountedShoePrice } from "@commerce/contracts";
import { shoeQuote } from "./shoe-supply.js";
import { createHash, randomUUID } from "node:crypto";
import {
  addColumnIfMissing,
  type SchemaDatabase,
  type SchemaQueryable,
} from "../../db/schema-db.js";
import { normalizeSourceUrl } from "./collection-url.js";
import { SelectionRequestError } from "./errors.js";
import {
  defaultForwarderId,
  defaultForwarderName,
  enabledForwarders,
  migrateForwarders,
  readForwarderDirectory,
  resolveEffectiveForwarder,
  seedForwarderQuote,
  type ForwarderDirectory,
  type ForwarderRecord,
} from "./forwarders.js";
import type {
  CollectionBatch,
  SelectionCollectionPort,
  SelectionPublishingPort,
} from "./ports.js";
import { migrateAutoSelection } from "./auto-selection-store.js";
import { migrateRadarSchema } from "./radar/radar-schema.js";
import {
  DEFAULT_FLOOR_PROFIT_RATE,
  LEGACY_PRESET_65_10_PLAN_NAME,
  PRESET_65_10_COST_PLUS_MIGRATION_SEED_KEY,
  PRESET_65_10_DISCOUNT_RATE,
  PRESET_65_10_PLAN_NAME,
  PRESET_65_10_PLAN_SEED_KEY,
  PRESET_65_10_PROFIT_RATE,
  PRESET_65_10_RENAME_SEED_KEY,
  PRESET_75_10_DISCOUNT_RATE,
  PRESET_75_10_PLAN_NAME,
  PRESET_75_10_PLAN_SEED_KEY,
  PRESET_75_10_PROFIT_RATE,
  activatePricingPlan,
  calculateQuoteUsdForProfitRate,
  deletePricingPlan,
  hasPricingPlanSeed,
  insertPricingPlan,
  migratePricingPlans,
  readPricingPlans,
  recordPricingPlanSeed,
  updatePricingPlan,
} from "./pricing-plans.js";

export type KnownProductSelectionCategory = "women_apparel" | "women_shoes" | "women_bags" | "women_brooches";
export type ProductSelectionCategory = KnownProductSelectionCategory | (string & {});

const originalProductDiscountRates: Record<string, number> = {
  women_apparel: 0.8,
  women_shoes: 0.8,
  women_bags: 0.8,
  women_brooches: 0.8,
};

function resolveOriginalDiscountRate(category: ProductSelectionCategory): number {
  return originalProductDiscountRates[category] ?? 0.8;
}

const maximumBackupSupplierProductUrlCount = 10;

export const globalSelectionParameters = {
  exchangeRateCnyPerUsd: 6.6,
  shippingSubsidyThresholdUsd: 29,
  targetShippingSubsidyThresholdCny: 150,
  shippingSubsidyCny: 21,
  womenApparelPurchaseLimitCny: 60,
  womenShoesPurchaseLimitCny: 50,
  womenBroochesPurchaseLimitCny: 35,
  minimumWeightKg: 0.05,
  maximumWeightKg: 0.8,
  minimumCompetitorMargin: 0.2,
  targetGrossMargin: 0.4,
  effectiveDiscountRate: 1,
  marketingDiscountRate: 0.5,
  ppCodeInternationalFreightCnyPerKg: 72,
} as const;

export const productSelectionParameters = {
  ...globalSelectionParameters,
  ...seedForwarderQuote,
} as const;

const defaultForwarder: ForwarderRecord = {
  forwarderId: defaultForwarderId,
  name: defaultForwarderName,
  ...seedForwarderQuote,
  enabled: true,
  isPrimary: true,
  createdAt: "",
  updatedAt: "",
};

type ProductSelectionParameters = {
  [Key in keyof typeof productSelectionParameters]: number;
} & { discountRate: number };

export interface ProductSelectionInput {
  category: ProductSelectionCategory;
  productCode: string;
  supplierProductUrl: string;
  supplierPriceCny: number;
  shippingCostCny: number;
  weightKg: number;
  competitorProductUrl: string;
  competitorPriceUsd: number;
}

export interface ProductSelectionEvaluation {
  input: ProductSelectionInput;
  forwarder: ProductSelectionForwarder;
  parameters: ProductSelectionParameters;
  calculations: {
    purchaseLimitCny: number;
    competitorPriceCny: number;
    competitorShippingSubsidyCny: number;
    competitorRevenueCny: number;
    internationalFreightCny: number;
    totalCostCny: number;
    targetRevenueCny: number;
    targetShippingSubsidyCny: number;
    targetProductRevenueCny: number;
    suggestedSalePriceUsd: number;
    unsubsidizedSuggestedSalePriceUsd: number;
    suggestedListPriceCny: number;
    suggestedListPriceUsd: number;
    targetGrossProfitCny: number;
    targetGrossMargin: number;
    competitorProfitCny: number;
    competitorMargin: number;
    ppCodeTotalCostCny: number;
    ppCodeShippingSubsidyCny: number;
    ppCodeBreakEvenPriceUsd: number;
    ppCodeHalfPriceUsd: number;
    ppCodeHalfPriceRevenueCny: number;
    ppCodeHalfPriceProfitCny: number;
    ppCodePriceUsd: number;
  };
  recommendation: {
    recommended: boolean;
    failedChecks: Array<"purchase_price" | "weight" | "competitor_margin">;
  };
  forwarderComparison?: ForwarderComparisonEntry[];
}

export interface ProductSelectionForwarder {
  forwarderId: string;
  name: string;
  isPrimary: boolean;
}

export interface ForwarderComparisonEntry {
  forwarderId: string;
  name: string;
  isPrimary: boolean;
  isEffective: boolean;
  totalCostCny: number;
  suggestedSalePriceUsd: number;
  competitorMargin: number;
  recommended: boolean;
  failedChecks: ProductSelectionEvaluation["recommendation"]["failedChecks"];
}

export interface ProductSelectionMarketingPricing {
  quoteUsd: number;
  discountRate: number;
  productOriginalPriceCny: number;
  productRevenueCny: number;
  shippingSubsidyCny: number;
  totalRevenueCny: number;
  grossProfitCny: number;
  grossMargin: number;
}

export interface ProductSelectionForwarderSettings {
  forwarderId: string;
  supplierPriceCny: number;
  shippingCostCny: number;
  weightKg: number;
  quoteUsd: number | null;
  marketingDiscountRate: number | null;
}

interface ProductSelectionRow {
  selectionId: string;
  category: ProductSelectionCategory;
  productCode: string;
  supplierProductUrl: string;
  supplierPriceCny: number;
  shippingCostCny: number;
  weightKg: number;
  competitorProductUrl: string;
  competitorPriceUsd: number;
  backupSupplierProductUrlsJson: string | null;
  pricingQuoteUsd: number | null;
  pricingDiscountRate: number | null;
  parametersJson: string;
  calculationsJson: string;
  recommendationJson: string;
  decision: "selected";
  forwarderId: string | null;
  collectionBatchId: string | null;
  publishStatus: string;
  publishingStoreId: string | null;
  publishingStoreIdsJson: string | null;
  publishingPlatform: string | null;
  publishingDraftId: string | null;
  sourceProductId: string | null;
  publishingResultJson: string | null;
  publishErrorDetail: string | null;
  createdAt: string;
  updatedAt: string;
}

export async function migrateProductSelections(
  database: SchemaDatabase,
  now: Date = new Date(),
): Promise<void> {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS product_selections (
      selection_id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      product_code TEXT NOT NULL,
      supplier_product_url TEXT NOT NULL,
      supplier_price_cny REAL NOT NULL,
      shipping_cost_cny REAL NOT NULL DEFAULT 0,
      weight_kg REAL NOT NULL,
      competitor_product_url TEXT NOT NULL,
      competitor_price_usd REAL NOT NULL,
      backup_supplier_product_urls_json TEXT,
      pricing_quote_usd REAL,
      pricing_discount_rate REAL,
      parameters_json TEXT NOT NULL,
      calculations_json TEXT NOT NULL,
      recommendation_json TEXT NOT NULL,
      decision TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      request_sha256 TEXT NOT NULL,
      collection_batch_id TEXT,
      publish_status TEXT NOT NULL DEFAULT 'not_started',
      publishing_store_id TEXT,
      publishing_store_ids_json TEXT,
      publishing_platform TEXT,
      publishing_draft_id TEXT,
      source_product_id TEXT,
      publishing_result_json TEXT,
      publish_error_detail TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS product_selections_created_idx
      ON product_selections(created_at DESC);
  `);
  await migrateForwarders(database, now);
  const hadShippingCost = Boolean(
    await database.queryOne(`
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'product_selections'
        AND column_name = 'shipping_cost_cny'
    `),
  );
  await database.exec(`
    CREATE TABLE IF NOT EXISTS product_selection_forwarder_settings (
      selection_id TEXT NOT NULL REFERENCES product_selections(selection_id) ON DELETE CASCADE,
      forwarder_id TEXT NOT NULL REFERENCES forwarders(forwarder_id),
      supplier_price_cny REAL NOT NULL,
      shipping_cost_cny REAL NOT NULL DEFAULT 0,
      weight_kg REAL NOT NULL,
      pricing_quote_usd REAL,
      pricing_discount_rate REAL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (selection_id, forwarder_id)
    );
  `);
  await addColumnIfMissing(database, "product_selections", "product_code", "TEXT NOT NULL DEFAULT ''");
  await addColumnIfMissing(database, "product_selections", "shipping_cost_cny", "REAL NOT NULL DEFAULT 0");
  await addColumnIfMissing(database, "product_selections", "forwarder_id", "TEXT");
  await addColumnIfMissing(database, "product_selections", "publish_status", "TEXT NOT NULL DEFAULT 'not_started'");
  await addColumnIfMissing(database, "product_selections", "publishing_store_id", "TEXT");
  await addColumnIfMissing(database, "product_selections", "publishing_store_ids_json", "TEXT");
  await addColumnIfMissing(database, "product_selections", "publishing_platform", "TEXT");
  await addColumnIfMissing(database, "product_selections", "publishing_draft_id", "TEXT");
  await addColumnIfMissing(database, "product_selections", "source_product_id", "TEXT");
  await addColumnIfMissing(database, "product_selections", "publishing_result_json", "TEXT");
  await addColumnIfMissing(database, "product_selections", "publish_error_detail", "TEXT");
  await addColumnIfMissing(database, "product_selections", "pricing_quote_usd", "REAL");
  await addColumnIfMissing(database, "product_selections", "pricing_discount_rate", "REAL");
  await addColumnIfMissing(database, "product_selections", "backup_supplier_product_urls_json", "TEXT");
  if (!hadShippingCost) {
    await database.execute("UPDATE product_selection_forwarder_settings SET shipping_cost_cny = 0");
  }
  const missingCodes = await database.query<{ selectionId: string; supplierProductUrl: string }>(`
    SELECT selection_id AS "selectionId", supplier_product_url AS "supplierProductUrl"
    FROM product_selections WHERE product_code = ''
  `);
  for (const row of missingCodes) {
    const productId = normalizeSourceUrl(row.supplierProductUrl, "detail")?.productId;
    await database.execute(
      "UPDATE product_selections SET product_code = $1 WHERE selection_id = $2",
      [productId ?? row.selectionId, row.selectionId],
    );
  }
  await migratePricingPlans(database);
  await database.transaction(async (tx) => {
    await backfillForwarderSettings(tx);
    await recalculateStoredSelections(tx);
    await backfillPresetPricingPlans(tx, now);
  });
  await migrateRadarSchema(database, now);
  await migrateAutoSelection(database);
}

async function backfillForwarderSettings(database: SchemaQueryable): Promise<void> {
  const directory = await readForwarderDirectory(database);
  const rows = await database.query<{
    selectionId: string;
    supplierPriceCny: number;
    shippingCostCny: number;
    weightKg: number;
    quoteUsd: number | null;
    marketingDiscountRate: number | null;
    forwarderId: string | null;
    createdAt: string;
    updatedAt: string;
  }>(`
    SELECT selection_id AS "selectionId", supplier_price_cny AS "supplierPriceCny",
      shipping_cost_cny AS "shippingCostCny", weight_kg AS "weightKg",
      pricing_quote_usd AS "quoteUsd", pricing_discount_rate AS "marketingDiscountRate",
      forwarder_id AS "forwarderId", created_at AS "createdAt", updated_at AS "updatedAt"
    FROM product_selections
  `);
  const insertSql = `
    INSERT INTO product_selection_forwarder_settings (
      selection_id, forwarder_id, supplier_price_cny, shipping_cost_cny, weight_kg,
      pricing_quote_usd, pricing_discount_rate, created_at, updated_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    ON CONFLICT(selection_id, forwarder_id) DO NOTHING
  `;
  for (const row of rows) {
    const forwarder = resolveEffectiveForwarder(directory, row.forwarderId);
    if (!forwarder) continue;
    await database.execute(insertSql, [
      row.selectionId,
      forwarder.forwarderId,
      row.supplierPriceCny,
      row.shippingCostCny,
      row.weightKg,
      row.quoteUsd,
      row.marketingDiscountRate,
      row.createdAt,
      row.updatedAt,
    ]);
  }
}

async function readForwarderSettings(
  database: SchemaQueryable,
  selectionId: string,
): Promise<ProductSelectionForwarderSettings[]> {
  return await database.query<ProductSelectionForwarderSettings & Record<string, unknown>>(
    `
      SELECT settings.forwarder_id AS "forwarderId",
        settings.supplier_price_cny AS "supplierPriceCny",
        settings.shipping_cost_cny AS "shippingCostCny",
        settings.weight_kg AS "weightKg",
        settings.pricing_quote_usd AS "quoteUsd",
        settings.pricing_discount_rate AS "marketingDiscountRate"
      FROM product_selection_forwarder_settings settings
      JOIN forwarders ON forwarders.forwarder_id = settings.forwarder_id
      WHERE settings.selection_id = $1
      ORDER BY forwarders.created_at, forwarders.forwarder_id
    `,
    [selectionId],
  );
}

async function writeForwarderSettings(
  database: SchemaQueryable,
  selectionId: string,
  forwarderId: string,
  settings: Omit<ProductSelectionForwarderSettings, "forwarderId">,
  now: Date,
): Promise<void> {
  const timestamp = now.toISOString();
  await database.execute(
    `
      INSERT INTO product_selection_forwarder_settings (
        selection_id, forwarder_id, supplier_price_cny, shipping_cost_cny, weight_kg,
        pricing_quote_usd, pricing_discount_rate, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      ON CONFLICT(selection_id, forwarder_id) DO UPDATE SET
        supplier_price_cny = excluded.supplier_price_cny,
        shipping_cost_cny = excluded.shipping_cost_cny,
        weight_kg = excluded.weight_kg,
        pricing_quote_usd = excluded.pricing_quote_usd,
        pricing_discount_rate = excluded.pricing_discount_rate,
        updated_at = excluded.updated_at
    `,
    [
      selectionId,
      forwarderId,
      settings.supplierPriceCny,
      settings.shippingCostCny,
      settings.weightKg,
      settings.quoteUsd,
      settings.marketingDiscountRate,
      timestamp,
      timestamp,
    ],
  );
}

export async function recalculateStoredSelections(database: SchemaQueryable): Promise<void> {
  const rows = await database.query<{ selectionId: string }>(
    'SELECT selection_id AS "selectionId" FROM product_selections ORDER BY selection_id',
  );
  const directory = await readForwarderDirectory(database);
  for (const { selectionId } of rows) {
    const row = await lockSelection(database, selectionId);
    if (!row) continue;
    const forwarder = resolveEffectiveForwarder(directory, row.forwarderId);
    if (!forwarder) continue;
    const settings = await readForwarderSettings(database, selectionId);
    let activeSettings = settings.find((item) => item.forwarderId === forwarder.forwarderId);
    if (!activeSettings) {
      activeSettings = {
        forwarderId: forwarder.forwarderId,
        supplierPriceCny: row.supplierPriceCny,
        shippingCostCny: row.shippingCostCny,
        weightKg: row.weightKg,
        quoteUsd: row.pricingQuoteUsd,
        marketingDiscountRate: row.pricingDiscountRate,
      };
      await writeForwarderSettings(
        database,
        selectionId,
        forwarder.forwarderId,
        activeSettings,
        new Date(row.updatedAt),
      );
      settings.push(activeSettings);
    }

    const plans = await readPricingPlans(database, selectionId);
    for (const setting of settings) {
      if (plans.some((plan) => plan.forwarderId === setting.forwarderId && plan.isCurrent)) continue;
      const profile = directory.items.find((candidate) => candidate.forwarderId === setting.forwarderId);
      const evaluation = evaluateWithForwarder({ ...comparisonInput(row), ...setting }, profile);
      const plan = await createInitialPricingPlans(database, selectionId, evaluation, setting);
      plans.push({ ...plan, forwarderId: setting.forwarderId });
      await mirrorForwarderPricing(
        database,
        selectionId,
        setting.forwarderId,
        plan.quoteUsd,
        plan.discountRate,
      );
    }

    const evaluation = evaluateWithForwarder({ ...comparisonInput(row), ...activeSettings }, forwarder);
    const activePlan = plans.find((plan) => plan.forwarderId === forwarder.forwarderId && plan.isCurrent)!;
    await database.execute(
      `
        UPDATE product_selections
        SET supplier_price_cny = $1, shipping_cost_cny = $2, weight_kg = $3,
          pricing_quote_usd = $4, pricing_discount_rate = $5,
          parameters_json = $6, calculations_json = $7, recommendation_json = $8
        WHERE selection_id = $9
      `,
      [
        activeSettings.supplierPriceCny,
        activeSettings.shippingCostCny,
        activeSettings.weightKg,
        activePlan.quoteUsd,
        activePlan.discountRate,
        JSON.stringify(evaluation.parameters),
        JSON.stringify(evaluation.calculations),
        JSON.stringify(evaluation.recommendation),
        selectionId,
      ],
    );
  }
}

async function lockSelection(database: SchemaQueryable, selectionId: string) {
  await database.execute("UPDATE product_selections SET updated_at = updated_at WHERE selection_id = $1", [
    selectionId,
  ]);
  return await readSelectionRow(database, selectionId);
}

async function createDefaultPricingPlan(
  database: SchemaQueryable,
  selectionId: string,
  evaluation: ProductSelectionEvaluation,
  settings?: Pick<ProductSelectionForwarderSettings, "quoteUsd" | "marketingDiscountRate">,
  isCurrent = true,
) {
  const discountRate = settings?.marketingDiscountRate ?? evaluation.parameters.marketingDiscountRate;
  const defaultQuoteUsd = calculateQuoteUsdForProfitRate(
    evaluation.calculations.totalCostCny,
    evaluation.parameters.exchangeRateCnyPerUsd,
    discountRate,
    DEFAULT_FLOOR_PROFIT_RATE,
  );
  return await insertPricingPlan(database, selectionId, evaluation.forwarder.forwarderId, {
    name: "默认方案",
    quoteUsd: settings?.quoteUsd ?? defaultQuoteUsd,
    discountRate,
    isCurrent,
  });
}

async function ensurePresetPricingPlans(
  database: SchemaQueryable,
  selectionId: string,
  evaluation: ProductSelectionEvaluation,
  existingPlans?: Array<{ forwarderId: string; name: string }>,
  activatePreset65 = false,
) {
  const forwarderId = evaluation.forwarder.forwarderId;
  const forwarderPlans = existingPlans
    ? existingPlans.filter((plan) => plan.forwarderId === forwarderId)
    : (await readPricingPlans(database, selectionId)).filter((plan) => plan.forwarderId === forwarderId);
  const createdPlans = [];

  if (!(await hasPricingPlanSeed(database, selectionId, forwarderId, PRESET_65_10_PLAN_SEED_KEY))) {
    await recordPricingPlanSeed(database, selectionId, forwarderId, PRESET_65_10_PLAN_SEED_KEY);
    await recordPricingPlanSeed(
      database,
      selectionId,
      forwarderId,
      PRESET_65_10_COST_PLUS_MIGRATION_SEED_KEY,
    );
    await recordPricingPlanSeed(database, selectionId, forwarderId, PRESET_65_10_RENAME_SEED_KEY);
    if (
      !forwarderPlans.some(
        (plan) => plan.name === PRESET_65_10_PLAN_NAME || plan.name === LEGACY_PRESET_65_10_PLAN_NAME,
      )
    ) {
      const quoteUsd = evaluation.input.category === "women_shoes"
        ? shoeQuote(evaluation.calculations.totalCostCny, evaluation.parameters.exchangeRateCnyPerUsd).quoteUsd
        : calculateQuoteUsdForProfitRate(
        evaluation.calculations.totalCostCny,
        evaluation.parameters.exchangeRateCnyPerUsd,
        PRESET_65_10_DISCOUNT_RATE,
        PRESET_65_10_PROFIT_RATE,
      );
      createdPlans.push(
        await insertPricingPlan(database, selectionId, forwarderId, {
          name: PRESET_65_10_PLAN_NAME,
          quoteUsd,
          discountRate: PRESET_65_10_DISCOUNT_RATE,
          isCurrent: activatePreset65,
        }),
      );
    }
  }

  if (!(await hasPricingPlanSeed(database, selectionId, forwarderId, PRESET_75_10_PLAN_SEED_KEY))) {
    await recordPricingPlanSeed(database, selectionId, forwarderId, PRESET_75_10_PLAN_SEED_KEY);
    if (!forwarderPlans.some((plan) => plan.name === PRESET_75_10_PLAN_NAME)) {
      const quoteUsd = calculateQuoteUsdForProfitRate(
        evaluation.calculations.totalCostCny,
        evaluation.parameters.exchangeRateCnyPerUsd,
        PRESET_75_10_DISCOUNT_RATE,
        PRESET_75_10_PROFIT_RATE,
      );
      createdPlans.push(
        await insertPricingPlan(database, selectionId, forwarderId, {
          name: PRESET_75_10_PLAN_NAME,
          quoteUsd,
          discountRate: PRESET_75_10_DISCOUNT_RATE,
          isCurrent: false,
        }),
      );
    }
  }

  return createdPlans;
}

async function createInitialPricingPlans(
  database: SchemaQueryable,
  selectionId: string,
  evaluation: ProductSelectionEvaluation,
  settings?: Pick<ProductSelectionForwarderSettings, "quoteUsd" | "marketingDiscountRate">,
) {
  const hasCustomPricing = settings?.quoteUsd != null || settings?.marketingDiscountRate != null;
  const defaultPlan = await createDefaultPricingPlan(
    database,
    selectionId,
    evaluation,
    settings,
    hasCustomPricing,
  );
  const createdPresets = await ensurePresetPricingPlans(
    database,
    selectionId,
    evaluation,
    [{ ...defaultPlan, forwarderId: evaluation.forwarder.forwarderId }],
    !hasCustomPricing,
  );
  if (!hasCustomPricing) {
    return createdPresets.find((plan) => plan.isCurrent) ?? defaultPlan;
  }
  return defaultPlan;
}

async function backfillPresetPricingPlans(database: SchemaQueryable, now: Date): Promise<void> {
  const rows = await database.query<{ selectionId: string }>(
    'SELECT selection_id AS "selectionId" FROM product_selections ORDER BY selection_id',
  );
  const directory = await readForwarderDirectory(database);
  for (const { selectionId } of rows) {
    const row = await lockSelection(database, selectionId);
    if (!row) continue;
    const settings = await readForwarderSettings(database, selectionId);
    const plans = await readPricingPlans(database, selectionId);
    for (const setting of settings) {
      const profile = directory.items.find((candidate) => candidate.forwarderId === setting.forwarderId);
      const evaluation = evaluateWithForwarder({ ...comparisonInput(row), ...setting }, profile);
      if (!(await hasPricingPlanSeed(database, selectionId, setting.forwarderId, PRESET_65_10_PLAN_SEED_KEY))) {
        const created = await ensurePresetPricingPlans(database, selectionId, evaluation, plans);
        for (const plan of created) plans.push({ ...plan, forwarderId: setting.forwarderId });
        continue;
      }
      const forwarderPlans = plans.filter((plan) => plan.forwarderId === setting.forwarderId);
      if (
        !(await hasPricingPlanSeed(
          database,
          selectionId,
          setting.forwarderId,
          PRESET_65_10_COST_PLUS_MIGRATION_SEED_KEY,
        ))
      ) {
        await recordPricingPlanSeed(
          database,
          selectionId,
          setting.forwarderId,
          PRESET_65_10_COST_PLUS_MIGRATION_SEED_KEY,
        );
        const target = forwarderPlans.find(
          (plan) => plan.name === PRESET_65_10_PLAN_NAME || plan.name === LEGACY_PRESET_65_10_PLAN_NAME,
        );
        if (target) {
          const nextQuoteUsd = calculateQuoteUsdForProfitRate(
            evaluation.calculations.totalCostCny,
            evaluation.parameters.exchangeRateCnyPerUsd,
            PRESET_65_10_DISCOUNT_RATE,
            PRESET_65_10_PROFIT_RATE,
          );
          const nextName =
            target.name === LEGACY_PRESET_65_10_PLAN_NAME
            && !forwarderPlans.some((plan) => plan.name === PRESET_65_10_PLAN_NAME)
              ? PRESET_65_10_PLAN_NAME
              : target.name;
          await updatePricingPlan(database, target.planId, {
            name: nextName,
            quoteUsd: nextQuoteUsd,
            discountRate: PRESET_65_10_DISCOUNT_RATE,
          });
          target.name = nextName;
          target.quoteUsd = nextQuoteUsd;
          target.discountRate = PRESET_65_10_DISCOUNT_RATE;
          if (target.isCurrent) {
            await mirrorForwarderPricing(
              database,
              selectionId,
              setting.forwarderId,
              nextQuoteUsd,
              PRESET_65_10_DISCOUNT_RATE,
            );
            if (resolveEffectiveForwarder(directory, row.forwarderId)?.forwarderId === setting.forwarderId) {
              await mirrorSelectionPricing(
                database,
                selectionId,
                nextQuoteUsd,
                PRESET_65_10_DISCOUNT_RATE,
                now,
              );
            }
          }
        }
      }
      if (
        !(await hasPricingPlanSeed(database, selectionId, setting.forwarderId, PRESET_65_10_RENAME_SEED_KEY))
      ) {
        await recordPricingPlanSeed(database, selectionId, setting.forwarderId, PRESET_65_10_RENAME_SEED_KEY);
        const legacyTarget = forwarderPlans.find((plan) => plan.name === LEGACY_PRESET_65_10_PLAN_NAME);
        if (legacyTarget && !forwarderPlans.some((plan) => plan.name === PRESET_65_10_PLAN_NAME)) {
          await updatePricingPlan(database, legacyTarget.planId, {
            name: PRESET_65_10_PLAN_NAME,
            quoteUsd: legacyTarget.quoteUsd,
            discountRate: legacyTarget.discountRate,
          });
          legacyTarget.name = PRESET_65_10_PLAN_NAME;
        }
      }
      if (!(await hasPricingPlanSeed(database, selectionId, setting.forwarderId, PRESET_75_10_PLAN_SEED_KEY))) {
        await recordPricingPlanSeed(database, selectionId, setting.forwarderId, PRESET_75_10_PLAN_SEED_KEY);
        const nextQuoteUsd = calculateQuoteUsdForProfitRate(
          evaluation.calculations.totalCostCny,
          evaluation.parameters.exchangeRateCnyPerUsd,
          PRESET_75_10_DISCOUNT_RATE,
          PRESET_75_10_PROFIT_RATE,
        );
        const existing75 = forwarderPlans.find((plan) => plan.name === PRESET_75_10_PLAN_NAME);
        if (existing75) {
          await updatePricingPlan(database, existing75.planId, {
            name: existing75.name,
            quoteUsd: nextQuoteUsd,
            discountRate: PRESET_75_10_DISCOUNT_RATE,
          });
          existing75.quoteUsd = nextQuoteUsd;
          existing75.discountRate = PRESET_75_10_DISCOUNT_RATE;
          if (existing75.isCurrent) {
            await mirrorForwarderPricing(
              database,
              selectionId,
              setting.forwarderId,
              nextQuoteUsd,
              PRESET_75_10_DISCOUNT_RATE,
            );
            if (resolveEffectiveForwarder(directory, row.forwarderId)?.forwarderId === setting.forwarderId) {
              await mirrorSelectionPricing(
                database,
                selectionId,
                nextQuoteUsd,
                PRESET_75_10_DISCOUNT_RATE,
                now,
              );
            }
          }
        } else {
          const created75 = await insertPricingPlan(database, selectionId, setting.forwarderId, {
            name: PRESET_75_10_PLAN_NAME,
            quoteUsd: nextQuoteUsd,
            discountRate: PRESET_75_10_DISCOUNT_RATE,
            isCurrent: false,
          });
          plans.push({ ...created75, forwarderId: setting.forwarderId });
        }
      }
    }
  }
}

async function mirrorForwarderPricing(
  database: SchemaQueryable,
  selectionId: string,
  forwarderId: string,
  quoteUsd: number,
  discountRate: number,
) {
  await database.execute(
    `
      UPDATE product_selection_forwarder_settings SET pricing_quote_usd = $1, pricing_discount_rate = $2
      WHERE selection_id = $3 AND forwarder_id = $4
    `,
    [quoteUsd, discountRate, selectionId, forwarderId],
  );
}

async function mirrorSelectionPricing(
  database: SchemaQueryable,
  selectionId: string,
  quoteUsd: number,
  discountRate: number,
  now: Date,
) {
  await database.execute(
    `
      UPDATE product_selections SET pricing_quote_usd = $1, pricing_discount_rate = $2, updated_at = $3
      WHERE selection_id = $4
    `,
    [quoteUsd, discountRate, now.toISOString(), selectionId],
  );
}

export function evaluateProductSelection(body: unknown): ProductSelectionEvaluation {
  const input = parseInput(body);
  return evaluateProductSelectionWithForwarder(input, defaultForwarder);
}

export function evaluateWithForwarder(
  body: unknown,
  forwarder: ForwarderRecord | null | undefined,
): ProductSelectionEvaluation {
  return evaluateProductSelectionWithForwarder(parseInput(body), forwarder ?? defaultForwarder);
}

export function evaluateAutoSelectionWithForwarder(
  body: unknown,
  forwarder: ForwarderRecord | null | undefined,
): ProductSelectionEvaluation {
  return evaluateProductSelectionWithForwarder(parseInput(body), forwarder ?? defaultForwarder, false);
}

export function autoSelectionStressedMargin(evaluation: ProductSelectionEvaluation): number {
  const stressedPriceUsd = Math.max(1, Number((evaluation.input.competitorPriceUsd * 0.9).toFixed(2)));
  const revenueCny = stressedPriceUsd * evaluation.parameters.exchangeRateCnyPerUsd;
  return round((revenueCny - evaluation.calculations.totalCostCny) / revenueCny);
}

export async function requestForwarder(
  database: SchemaDatabase,
  body: unknown,
): Promise<ForwarderRecord | null> {
  const values =
    body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  return await effectiveForwarder(database, await nextForwarderId(database, values, null));
}

export async function withForwarderComparison(
  database: SchemaDatabase,
  evaluation: ProductSelectionEvaluation,
): Promise<ProductSelectionEvaluation> {
  return {
    ...evaluation,
    forwarderComparison: buildComparison(
      evaluation.input,
      evaluation.forwarder.forwarderId,
      await readForwarderDirectory(database),
    ),
  };
}

function evaluateProductSelectionWithForwarder(
  input: ProductSelectionInput,
  forwarder: ForwarderRecord,
  includeShippingSubsidy = true,
): ProductSelectionEvaluation {
  const shoes = input.category === "women_shoes";
  const parameters: ProductSelectionParameters = {
    ...globalSelectionParameters,
    shippingSubsidyCny: !shoes && includeShippingSubsidy ? globalSelectionParameters.shippingSubsidyCny : 0,
    internationalFreightCnyPerKg: forwarder.internationalFreightCnyPerKg,
    packingFeeCny: forwarder.packingFeeCny,
    operationFeeCny: forwarder.operationFeeCny,
    lastMileFeeCny: forwarder.lastMileFeeCny,
    discountRate: shoes ? PRESET_65_10_DISCOUNT_RATE : resolveOriginalDiscountRate(input.category),
    ...(shoes ? { marketingDiscountRate: PRESET_65_10_DISCOUNT_RATE, targetGrossMargin: PRESET_65_10_PROFIT_RATE / (1 + PRESET_65_10_PROFIT_RATE), minimumCompetitorMargin: 0 } : {}),
  };
  const purchaseLimitCny =
    input.category === "women_shoes"
      ? parameters.womenShoesPurchaseLimitCny
      : input.category === "women_brooches"
        ? parameters.womenBroochesPurchaseLimitCny
        : parameters.womenApparelPurchaseLimitCny;
  const competitorPriceCny = input.competitorPriceUsd * parameters.exchangeRateCnyPerUsd;
  const competitorShippingSubsidyCny =
    input.competitorPriceUsd < parameters.shippingSubsidyThresholdUsd ? parameters.shippingSubsidyCny : 0;
  const competitorRevenueCny = competitorPriceCny + competitorShippingSubsidyCny;
  const internationalFreightCny = input.weightKg * parameters.internationalFreightCnyPerKg;
  const totalCostCny =
    input.supplierPriceCny
    + input.shippingCostCny
    + internationalFreightCny
    + parameters.packingFeeCny
    + parameters.operationFeeCny
    + parameters.lastMileFeeCny;
  const pricing = shoes ? shoeQuote(round(totalCostCny), parameters.exchangeRateCnyPerUsd) : null;
  const targetRevenueCny = pricing?.supplyCny ?? totalCostCny / (1 - parameters.targetGrossMargin);
  const targetShippingSubsidyCny =
    targetRevenueCny < parameters.targetShippingSubsidyThresholdCny ? parameters.shippingSubsidyCny : 0;
  const targetProductRevenueCny = targetRevenueCny - targetShippingSubsidyCny;
  const productOriginalPriceCny =
    targetProductRevenueCny / (parameters.discountRate * parameters.effectiveDiscountRate);
  const requotedPriceUsd = pricing?.quoteUsd ?? productOriginalPriceCny / parameters.exchangeRateCnyPerUsd;
  const suggestedListPriceCny = pricing ? pricing.quoteUsd * parameters.exchangeRateCnyPerUsd : productOriginalPriceCny;
  const suggestedListPriceUsd = requotedPriceUsd;
  const suggestedSalePriceUsd = requotedPriceUsd;
  const unsubsidizedSuggestedSalePriceUsd = pricing?.quoteUsd ??
    targetRevenueCny
    / (parameters.discountRate * parameters.effectiveDiscountRate)
    / parameters.exchangeRateCnyPerUsd;
  const competitorProfitCny = competitorRevenueCny - totalCostCny;
  const competitorMargin = competitorProfitCny / competitorRevenueCny;
  const ppCodePricing = calculatePpCodePricing(
    input,
    parameters,
    parameters.marketingDiscountRate,
    suggestedSalePriceUsd,
  );
  const failedChecks: ProductSelectionEvaluation["recommendation"]["failedChecks"] = [];
  const minimumWeightKg = input.category === "women_brooches" ? 0.005 : parameters.minimumWeightKg;
  if (includeShippingSubsidy || input.category !== "women_bags") {
    if (input.supplierPriceCny > purchaseLimitCny) failedChecks.push("purchase_price");
    if (input.weightKg < minimumWeightKg || input.weightKg > parameters.maximumWeightKg) {
      failedChecks.push("weight");
    }
  }
  if (!shoes && competitorMargin < parameters.minimumCompetitorMargin) failedChecks.push("competitor_margin");
  return {
    input,
    forwarder: toForwarderSummary(forwarder),
    parameters,
    calculations: {
      purchaseLimitCny,
      competitorPriceCny: round(competitorPriceCny),
      competitorShippingSubsidyCny,
      competitorRevenueCny: round(competitorRevenueCny),
      internationalFreightCny: round(internationalFreightCny),
      totalCostCny: round(totalCostCny),
      targetRevenueCny: round(targetRevenueCny),
      targetShippingSubsidyCny,
      targetProductRevenueCny: round(targetProductRevenueCny),
      suggestedSalePriceUsd: round(suggestedSalePriceUsd),
      unsubsidizedSuggestedSalePriceUsd: round(unsubsidizedSuggestedSalePriceUsd),
      suggestedListPriceCny: round(suggestedListPriceCny),
      suggestedListPriceUsd: round(suggestedListPriceUsd),
      targetGrossProfitCny: round(targetRevenueCny - totalCostCny),
      targetGrossMargin: parameters.targetGrossMargin,
      competitorProfitCny: round(competitorProfitCny),
      competitorMargin: round(competitorMargin),
      ...ppCodePricing,
    },
    recommendation: { recommended: failedChecks.length === 0, failedChecks },
  };
}

function calculatePpCodePricing(
  input: ProductSelectionInput,
  parameters: ProductSelectionParameters,
  marketingDiscountRate: number,
  mainProductPriceUsd: number,
) {
  const internationalFreightCny = input.weightKg * parameters.ppCodeInternationalFreightCnyPerKg;
  const totalCostCny =
    input.supplierPriceCny
    + input.shippingCostCny
    + internationalFreightCny
    + parameters.packingFeeCny
    + parameters.operationFeeCny
    + parameters.lastMileFeeCny;
  const shippingSubsidyCny =
    totalCostCny - parameters.shippingSubsidyCny < parameters.targetShippingSubsidyThresholdCny
      ? parameters.shippingSubsidyCny
      : 0;
  const productRevenueCny = totalCostCny - shippingSubsidyCny;
  const breakEvenPriceUsd = ceilToCents(
    productRevenueCny / (parameters.exchangeRateCnyPerUsd * marketingDiscountRate),
  );
  const halfPriceUsd = roundToCents(mainProductPriceUsd * 0.5);
  const halfPriceProductRevenueCny =
    halfPriceUsd * parameters.exchangeRateCnyPerUsd * marketingDiscountRate;
  const halfPriceShippingSubsidyCny =
    halfPriceProductRevenueCny < parameters.targetShippingSubsidyThresholdCny
      ? parameters.shippingSubsidyCny
      : 0;
  const halfPriceRevenueCny = halfPriceProductRevenueCny + halfPriceShippingSubsidyCny;
  const halfPriceProfitCny = halfPriceRevenueCny - totalCostCny;
  return {
    ppCodeTotalCostCny: round(totalCostCny),
    ppCodeShippingSubsidyCny: shippingSubsidyCny,
    ppCodeBreakEvenPriceUsd: breakEvenPriceUsd,
    ppCodeHalfPriceUsd: halfPriceUsd,
    ppCodeHalfPriceRevenueCny: round(halfPriceRevenueCny),
    ppCodeHalfPriceProfitCny: round(halfPriceProfitCny),
    ppCodePriceUsd: halfPriceProfitCny >= 0 ? halfPriceUsd : breakEvenPriceUsd,
  };
}

export async function saveSelectedProduct(
  database: SchemaDatabase,
  body: unknown,
  idempotencyKey: string,
  now: Date,
  options?: { uniqueSupplier?: boolean },
) {
  if (!idempotencyKey.trim()) {
    throw new SelectionRequestError("invalid_request", "Provide an idempotency key.", 400);
  }
  const values =
    body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const forwarderId = await nextForwarderId(database, values, null);
  const evaluation = evaluateWithForwarder(body, await effectiveForwarder(database, forwarderId));
  requireSelectionLinks(evaluation.input);
  const requestSha256 = sha256(JSON.stringify(evaluation.input));
  const existing = await database.queryOne<{ selectionId: string; requestSha256: string }>(
    `
      SELECT selection_id AS "selectionId", request_sha256 AS "requestSha256"
      FROM product_selections WHERE idempotency_key = $1
    `,
    [idempotencyKey],
  );
  if (existing) {
    if (existing.requestSha256 !== requestSha256) {
      throw new SelectionRequestError(
        "idempotency_key_reused",
        "This idempotency key was used for a different product selection.",
        409,
      );
    }
    const [row, directory] = await Promise.all([
      readSelectionRow(database, existing.selectionId),
      readForwarderDirectory(database),
    ]);
    return { item: await mapRow(database, row!, directory), idempotent: true };
  }
  const selectionId = randomUUID();
  const timestamp = now.toISOString();
  const savedSelectionId = await database.transaction(async (tx) => {
    if (options?.uniqueSupplier) {
      const supplier = normalizeSourceUrl(evaluation.input.supplierProductUrl, "detail");
      const supplierKey = supplier?.productId ?? supplier?.canonicalUrl ?? evaluation.input.supplierProductUrl;
      await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `auto-selection-supplier:${supplierKey}`,
      ]);
      const replay = await tx.queryOne<{ selectionId: string; requestSha256: string }>(
        `
          SELECT selection_id AS "selectionId", request_sha256 AS "requestSha256"
          FROM product_selections WHERE idempotency_key = $1
        `,
        [idempotencyKey],
      );
      if (replay) {
        if (replay.requestSha256 !== requestSha256) {
          throw new SelectionRequestError(
            "idempotency_key_reused",
            "This idempotency key was used for a different product selection.",
            409,
          );
        }
        return replay.selectionId;
      }
      const duplicate = await tx.queryOne(
        `
          SELECT 1 FROM product_selections WHERE idempotency_key <> $1 AND (
            supplier_product_url = $2 OR substring(supplier_product_url from '/offer/([0-9]+)[.]html') = $3
          ) LIMIT 1
        `,
        [idempotencyKey, evaluation.input.supplierProductUrl, supplier?.productId ?? null],
      );
      if (duplicate) {
        throw new SelectionRequestError("conflict", "该 1688 货源已有正式选品，请更换货源。", 409);
      }
    }
    await tx.execute(
      `
        INSERT INTO product_selections (
          selection_id, category, product_code, supplier_product_url, supplier_price_cny, shipping_cost_cny,
          weight_kg, competitor_product_url, competitor_price_usd, parameters_json, calculations_json,
          recommendation_json, decision, forwarder_id, idempotency_key, request_sha256, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'selected', $13, $14, $15, $16, $17)
      `,
      [
        selectionId,
        evaluation.input.category,
        evaluation.input.productCode,
        evaluation.input.supplierProductUrl,
        evaluation.input.supplierPriceCny,
        evaluation.input.shippingCostCny,
        evaluation.input.weightKg,
        evaluation.input.competitorProductUrl,
        evaluation.input.competitorPriceUsd,
        JSON.stringify(evaluation.parameters),
        JSON.stringify(evaluation.calculations),
        JSON.stringify(evaluation.recommendation),
        forwarderId,
        idempotencyKey,
        requestSha256,
        timestamp,
        timestamp,
      ],
    );
    await writeForwarderSettings(
      tx,
      selectionId,
      evaluation.forwarder.forwarderId,
      {
        supplierPriceCny: evaluation.input.supplierPriceCny,
        shippingCostCny: evaluation.input.shippingCostCny,
        weightKg: evaluation.input.weightKg,
        quoteUsd: null,
        marketingDiscountRate: null,
      },
      now,
    );
    const plan = await createInitialPricingPlans(tx, selectionId, evaluation);
    await mirrorForwarderPricing(
      tx,
      selectionId,
      evaluation.forwarder.forwarderId,
      plan.quoteUsd,
      plan.discountRate,
    );
    await mirrorSelectionPricing(tx, selectionId, plan.quoteUsd, plan.discountRate, now);
    return selectionId;
  });
  const [row, directory] = await Promise.all([
    readSelectionRow(database, savedSelectionId),
    readForwarderDirectory(database),
  ]);
  return { item: await mapRow(database, row!, directory), idempotent: savedSelectionId !== selectionId };
}

export async function updateSelectedProduct(
  database: SchemaDatabase,
  selectionId: string,
  body: unknown,
  now: Date,
) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new SelectionRequestError("invalid_request", "Provide product selection changes.", 400);
  }
  const values = body as Record<string, unknown>;
  await database.transaction(async (tx) => {
    const selection = await lockSelection(tx, selectionId);
    if (!selection) {
      throw new SelectionRequestError("not_found", "The product selection does not exist.", 404);
    }
    const forwarderId = await nextForwarderId(tx, values, selection.forwarderId);
    const forwarder = await effectiveForwarder(tx, forwarderId);
    if (!forwarder) {
      throw new SelectionRequestError("invalid_request", "Choose an enabled forwarder.", 400);
    }
    const baseEvaluation = evaluateWithForwarder(
      {
        category: selection.category,
        productCode: selection.productCode,
        supplierProductUrl: selection.supplierProductUrl,
        supplierPriceCny: positiveNumber(values.supplierPriceCny, "supplier price"),
        shippingCostCny: Object.hasOwn(values, "shippingCostCny")
          ? nonNegativeNumber(values.shippingCostCny, "shipping cost")
          : selection.shippingCostCny,
        weightKg: positiveNumber(values.weightKg, "weight"),
        competitorProductUrl: Object.hasOwn(values, "competitorProductUrl")
          ? values.competitorProductUrl
          : selection.competitorProductUrl,
        competitorPriceUsd: selection.competitorPriceUsd,
      },
      forwarder,
    );
    const current = (await readPricingPlans(tx, selectionId)).find(
      (plan) => plan.forwarderId === forwarder.forwarderId && plan.isCurrent,
    );
    const hasPricing =
      Object.hasOwn(values, "suggestedSalePriceUsd") || Object.hasOwn(values, "marketingDiscountRate");
    const legacyPricing = hasPricing
      ? {
          quoteUsd: positiveNumber(values.suggestedSalePriceUsd, "SHEIN quote"),
          discountRate: rate(values.marketingDiscountRate, "marketing discount rate"),
        }
      : undefined;
    const pricing = legacyPricing ?? current;
    await writeForwarderSettings(
      tx,
      selectionId,
      forwarder.forwarderId,
      {
        supplierPriceCny: baseEvaluation.input.supplierPriceCny,
        shippingCostCny: baseEvaluation.input.shippingCostCny,
        weightKg: baseEvaluation.input.weightKg,
        quoteUsd: pricing?.quoteUsd ?? null,
        marketingDiscountRate: pricing?.discountRate ?? null,
      },
      now,
    );
    if (current && legacyPricing) {
      await updatePricingPlan(tx, current.planId, { ...current, ...legacyPricing });
    }
    const plan =
      (current && pricing)
      || (await createInitialPricingPlans(tx, selectionId, baseEvaluation, {
        quoteUsd: pricing?.quoteUsd ?? null,
        marketingDiscountRate: pricing?.discountRate ?? null,
      }));
    await mirrorForwarderPricing(
      tx,
      selectionId,
      forwarder.forwarderId,
      plan.quoteUsd,
      plan.discountRate,
    );
    await tx.execute(
      `
        UPDATE product_selections
        SET supplier_price_cny = $1, shipping_cost_cny = $2, weight_kg = $3, competitor_product_url = $4,
          forwarder_id = $5,
          pricing_quote_usd = $6, pricing_discount_rate = $7,
          parameters_json = $8, calculations_json = $9,
          recommendation_json = $10, updated_at = $11
        WHERE selection_id = $12
      `,
      [
        baseEvaluation.input.supplierPriceCny,
        baseEvaluation.input.shippingCostCny,
        baseEvaluation.input.weightKg,
        baseEvaluation.input.competitorProductUrl,
        forwarderId,
        plan.quoteUsd,
        plan.discountRate,
        JSON.stringify(baseEvaluation.parameters),
        JSON.stringify(baseEvaluation.calculations),
        JSON.stringify(baseEvaluation.recommendation),
        now.toISOString(),
        selectionId,
      ],
    );
  });
  const [row, directory] = await Promise.all([
    readSelectionRow(database, selectionId),
    readForwarderDirectory(database),
  ]);
  return await mapRow(database, row!, directory);
}

export async function listProductSelectionPricingPlans(
  database: SchemaDatabase,
  selectionId: string,
  forwarderId: string,
) {
  if (!(await readSelectionRow(database, selectionId))) {
    throw new SelectionRequestError("not_found", "The product selection does not exist.", 404);
  }
  return {
    plans: (await readPricingPlans(database, selectionId)).filter(
      (plan) => plan.forwarderId === forwarderId,
    ),
  };
}

export async function changeProductSelectionPricingPlans(
  database: SchemaDatabase,
  selectionId: string,
  forwarderId: string,
  body: unknown,
  now: Date,
) {
  const values =
    body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const action = values.action;
  if (action !== "create" && action !== "update" && action !== "delete" && action !== "activate") {
    throw new SelectionRequestError("invalid_request", "请选择有效的方案操作。", 400);
  }
  return await database.transaction(async (tx) => {
    const selection = await lockSelection(tx, selectionId);
    if (!selection) {
      throw new SelectionRequestError("not_found", "The product selection does not exist.", 404);
    }
    const plans = (await readPricingPlans(tx, selectionId)).filter(
      (plan) => plan.forwarderId === forwarderId,
    );
    const current = plans.find((plan) => plan.isCurrent);
    if (!current) {
      throw new SelectionRequestError("invalid_request", "请先保存该货代的商品调整。", 409);
    }
    const target = plans.find((plan) => plan.planId === values.planId);
    if (action !== "create" && !target) {
      throw new SelectionRequestError("not_found", "找不到该定价方案。", 404);
    }

    let planId = target?.planId;
    let newCurrent;
    if (action === "create" || action === "update") {
      const name = typeof values.name === "string" ? values.name.trim() : "";
      if (!name) throw new SelectionRequestError("invalid_request", "请输入方案名称。", 400);
      if (
        plans.some(
          (plan) => plan.name === name && (action === "create" || plan.planId !== target?.planId),
        )
      ) {
        throw new SelectionRequestError("invalid_request", "同一货代已有同名方案。", 409);
      }
      const pricing = {
        name,
        quoteUsd: positiveNumber(values.quoteUsd, "SHEIN quote"),
        discountRate: rate(values.discountRate, "marketing discount rate"),
      };
      if (action === "create") {
        const created = await insertPricingPlan(tx, selectionId, forwarderId, {
          ...pricing,
          isCurrent: false,
        });
        planId = created.planId;
      } else {
        await updatePricingPlan(tx, target!.planId, pricing);
        if (target!.isCurrent) newCurrent = pricing;
      }
    } else if (action === "delete") {
      await deletePricingPlan(tx, target!);
      planId = current.planId;
    } else {
      await activatePricingPlan(tx, current, target!);
      newCurrent = target;
    }

    const directory = await readForwarderDirectory(tx);
    if (newCurrent) {
      await mirrorForwarderPricing(
        tx,
        selectionId,
        forwarderId,
        newCurrent.quoteUsd,
        newCurrent.discountRate,
      );
      if (resolveEffectiveForwarder(directory, selection.forwarderId)?.forwarderId === forwarderId) {
        await mirrorSelectionPricing(tx, selectionId, newCurrent.quoteUsd, newCurrent.discountRate, now);
      }
    }
    return {
      planId,
      plans: (await readPricingPlans(tx, selectionId)).filter(
        (plan) => plan.forwarderId === forwarderId,
      ),
      item: await mapRow(tx, (await readSelectionRow(tx, selectionId))!, directory),
    };
  });
}

export async function updateProductSelectionBackupLinks(
  database: SchemaDatabase,
  selectionId: string,
  body: unknown,
  now: Date,
) {
  const selection = await readSelectionRow(database, selectionId);
  if (!selection) {
    throw new SelectionRequestError("not_found", "The product selection does not exist.", 404);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new SelectionRequestError("invalid_request", "Provide backup supplier links.", 400);
  }
  const backupSupplierProductUrls = parseBackupSupplierProductUrls(
    (body as Record<string, unknown>).backupSupplierProductUrls,
    selection.supplierProductUrl,
  );
  await database.execute(
    `
      UPDATE product_selections
      SET backup_supplier_product_urls_json = $1, updated_at = $2
      WHERE selection_id = $3
    `,
    [
      backupSupplierProductUrls.length ? JSON.stringify(backupSupplierProductUrls) : null,
      now.toISOString(),
      selectionId,
    ],
  );
  const [row, directory] = await Promise.all([
    readSelectionRow(database, selectionId),
    readForwarderDirectory(database),
  ]);
  return await mapRow(database, row!, directory);
}

function parseBackupSupplierProductUrls(value: unknown, primarySupplierProductUrl: string): string[] {
  if (!Array.isArray(value)) {
    throw new SelectionRequestError("invalid_request", "Provide backup supplier links as a list.", 400);
  }
  if (value.length > maximumBackupSupplierProductUrlCount) {
    throw new SelectionRequestError(
      "invalid_request",
      `Keep at most ${maximumBackupSupplierProductUrlCount} backup supplier links.`,
      400,
    );
  }
  const urls: string[] = [];
  for (const entry of value) {
    const candidate = typeof entry === "string" ? entry.trim() : "";
    if (!candidate) {
      throw new SelectionRequestError(
        "invalid_request",
        "Provide a 1688 product detail URL for every backup supplier link.",
        400,
      );
    }
    const canonicalUrl = optionalPlatformUrl(candidate, "1688", "backup supplier").canonicalUrl;
    if (canonicalUrl !== primarySupplierProductUrl && !urls.includes(canonicalUrl)) {
      urls.push(canonicalUrl);
    }
  }
  return urls;
}

function calculateMarketingPricing(
  evaluation: Pick<ProductSelectionEvaluation, "parameters" | "calculations" | "input">,
  quoteUsd: number,
  marketingDiscountRate: number,
): ProductSelectionMarketingPricing {
  const parameters = evaluation.parameters;
  const productOriginalPriceCny = quoteUsd * parameters.exchangeRateCnyPerUsd;
  const productRevenueCny = evaluation.input.category === "women_shoes"
    ? discountedShoePrice(quoteUsd, marketingDiscountRate, parameters.exchangeRateCnyPerUsd).supplyCny
    : productOriginalPriceCny * marketingDiscountRate;
  const shippingSubsidyCny = 0;
  const totalRevenueCny = productRevenueCny;
  const grossProfitCny = productRevenueCny - evaluation.calculations.totalCostCny;
  const grossMargin =
    evaluation.calculations.totalCostCny > 0
      ? round(grossProfitCny / evaluation.calculations.totalCostCny)
      : 0;
  return {
    quoteUsd: round(quoteUsd),
    discountRate: marketingDiscountRate,
    productOriginalPriceCny: round(productOriginalPriceCny),
    productRevenueCny: round(productRevenueCny),
    shippingSubsidyCny,
    totalRevenueCny: round(totalRevenueCny),
    grossProfitCny: round(grossProfitCny),
    grossMargin,
  };
}

export interface ProductSelectionListFilters {
  limit?: number;
  offset?: number;
  productCode?: string;
  exactProductCode?: string;
  decision?: string;
  publishingDraftId?: string;
  category?: ProductSelectionCategory;
  recommended?: boolean;
  createdDate?: string;
}

export async function listSelectedSupplierProductIds(database: SchemaDatabase): Promise<string[]> {
  const rows = await database.query<{ supplierProductUrl: string; productCode: string }>(`
    SELECT supplier_product_url AS "supplierProductUrl", product_code AS "productCode" FROM product_selections
  `);
  const productIds = new Set<string>();
  for (const row of rows) {
    const productId = /\/offer\/(\d+)\.html/i.exec(row.supplierProductUrl)?.[1] ?? row.productCode.trim();
    if (productId) productIds.add(productId);
  }
  return [...productIds];
}

export async function listProductSelections(
  database: SchemaDatabase,
  options: ProductSelectionListFilters = {},
  collectionPort?: SelectionCollectionPort,
) {
  const limit = Math.max(1, Math.min(options.limit ?? 20, 200));
  const offset = Math.max(0, options.offset ?? 0);
  const conditions: string[] = [];
  const filterParameters: Array<string | number> = [];
  const productCode = options.productCode?.trim() ?? "";
  if (productCode) {
    filterParameters.push(`%${escapeLike(productCode)}%`);
    conditions.push(`LOWER(product_code) LIKE LOWER($${filterParameters.length}) ESCAPE '\\'`);
  }
  const exactProductCode = options.exactProductCode?.trim() ?? "";
  if (exactProductCode) {
    filterParameters.push(exactProductCode);
    conditions.push(`product_code = $${filterParameters.length}`);
  }
  const decision = options.decision?.trim() ?? "";
  if (decision) {
    filterParameters.push(decision);
    conditions.push(`decision = $${filterParameters.length}`);
  }
  if (options.publishingDraftId) {
    filterParameters.push(options.publishingDraftId);
    conditions.push(`publishing_draft_id = $${filterParameters.length}`);
  }
  if (options.category) {
    filterParameters.push(options.category);
    conditions.push(`category = $${filterParameters.length}`);
  }
  if (options.recommended !== undefined) {
    filterParameters.push(options.recommended ? "true" : "false");
    conditions.push(`(recommendation_json::jsonb ->> 'recommended') = $${filterParameters.length}`);
  }
  if (options.createdDate) {
    filterParameters.push(options.createdDate);
    conditions.push(`substr(created_at, 1, 10) = $${filterParameters.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const totalRow = (await database.queryOne<{ total: number | string }>(
    `SELECT COUNT(*) AS total FROM product_selections ${where}`,
    filterParameters,
  ))!;
  const total = Number(totalRow.total);
  const directory = await readForwarderDirectory(database);
  const limitParam = filterParameters.length + 1;
  const offsetParam = filterParameters.length + 2;
  const rows = await database.query<ProductSelectionRow & Record<string, unknown>>(
    `
      SELECT selection_id AS "selectionId", category, product_code AS "productCode",
        supplier_product_url AS "supplierProductUrl", supplier_price_cny AS "supplierPriceCny",
        shipping_cost_cny AS "shippingCostCny", weight_kg AS "weightKg",
        competitor_product_url AS "competitorProductUrl", competitor_price_usd AS "competitorPriceUsd",
        backup_supplier_product_urls_json AS "backupSupplierProductUrlsJson",
        pricing_quote_usd AS "pricingQuoteUsd", pricing_discount_rate AS "pricingDiscountRate",
        parameters_json AS "parametersJson", calculations_json AS "calculationsJson",
        recommendation_json AS "recommendationJson", decision, collection_batch_id AS "collectionBatchId",
        forwarder_id AS "forwarderId",
        publish_status AS "publishStatus", publishing_store_id AS "publishingStoreId",
        publishing_store_ids_json AS "publishingStoreIdsJson", publishing_platform AS "publishingPlatform",
        publishing_draft_id AS "publishingDraftId",
        source_product_id AS "sourceProductId", publishing_result_json AS "publishingResultJson",
        publish_error_detail AS "publishErrorDetail",
        created_at AS "createdAt", updated_at AS "updatedAt"
      FROM product_selections ${where} ORDER BY created_at DESC, selection_id DESC LIMIT $${limitParam} OFFSET $${offsetParam}
    `,
    [...filterParameters, limit, offset],
  );
  const selectionIds = rows.map((row) => row.selectionId);
  const [settings, plans] = await Promise.all([
    database.query<ProductSelectionForwarderSettings & { selectionId: string } & Record<string, unknown>>(
      `
        SELECT settings.selection_id AS "selectionId", settings.forwarder_id AS "forwarderId",
          settings.supplier_price_cny AS "supplierPriceCny", settings.shipping_cost_cny AS "shippingCostCny",
          settings.weight_kg AS "weightKg", settings.pricing_quote_usd AS "quoteUsd",
          settings.pricing_discount_rate AS "marketingDiscountRate"
        FROM product_selection_forwarder_settings settings
        JOIN forwarders ON forwarders.forwarder_id = settings.forwarder_id
        WHERE settings.selection_id = ANY($1::text[])
        ORDER BY settings.selection_id, forwarders.created_at, forwarders.forwarder_id
      `,
      [selectionIds],
    ),
    database.query<{
      selectionId: string;
      planId: string;
      forwarderId: string;
      name: string;
      quoteUsd: number;
      discountRate: number;
      isCurrent: number;
    }>(
      `
        SELECT selection_id AS "selectionId", plan_id AS "planId", forwarder_id AS "forwarderId",
          name, quote_usd AS "quoteUsd", discount_rate AS "discountRate", is_current AS "isCurrent"
        FROM product_selection_pricing_plans WHERE selection_id = ANY($1::text[])
        ORDER BY selection_id, is_current DESC, name, plan_id
      `,
      [selectionIds],
    ),
  ]);
  const settingsBySelection = new Map<string, ProductSelectionForwarderSettings[]>();
  for (const { selectionId, ...setting } of settings) {
    const group = settingsBySelection.get(selectionId) ?? [];
    group.push(setting);
    settingsBySelection.set(selectionId, group);
  }
  const plansBySelection = new Map<string, Awaited<ReturnType<typeof readPricingPlans>>>();
  for (const { selectionId, ...plan } of plans) {
    const group = plansBySelection.get(selectionId) ?? [];
    group.push({ ...plan, isCurrent: plan.isCurrent === 1 });
    plansBySelection.set(selectionId, group);
  }
  const batchIds = [...new Set(rows.flatMap((row) => (row.collectionBatchId ? [row.collectionBatchId] : [])))];
  const bulkBatches =
    batchIds.length && collectionPort?.getBatches
      ? await collectionPort.getBatches(batchIds)
      : undefined;
  const batchesById = bulkBatches ? new Map(bulkBatches.map((batch) => [batch.batchId, batch])) : undefined;
  const items: Awaited<ReturnType<typeof mapRow>>[] = [];
  for (let i = 0; i < rows.length; i += 8) {
    const group = rows.slice(i, i + 8);
    items.push(
      ...(await Promise.all(
        group.map(async (row) =>
          mapRow(
            database,
            row,
            directory,
            batchesById
              ? row.collectionBatchId
                ? batchesById.get(row.collectionBatchId)
                : undefined
              : await readBatch(collectionPort, row.collectionBatchId),
            {
              forwarderSettings: settingsBySelection.get(row.selectionId) ?? [],
              pricingPlans: plansBySelection.get(row.selectionId) ?? [],
            },
          ),
        ),
      )),
    );
  }
  return { items, page: { limit, offset, total } };
}

export async function getProductSelection(
  database: SchemaDatabase,
  selectionId: string,
  collectionPort?: SelectionCollectionPort,
) {
  const row = await readSelectionRow(database, selectionId);
  return row
    ? await mapRow(
        database,
        row,
        await readForwarderDirectory(database),
        await readBatch(collectionPort, row.collectionBatchId),
      )
    : undefined;
}

export async function startProductSelectionCollection(
  database: SchemaDatabase,
  selectionId: string,
  now: Date,
  collectionPort: SelectionCollectionPort,
  options?: { force?: boolean },
) {
  const selection = await readSelectionRow(database, selectionId);
  if (!selection) {
    throw new SelectionRequestError("not_found", "The product selection does not exist.", 404);
  }
  if (selection.collectionBatchId && selection.publishingResultJson && JSON.parse(selection.publishingResultJson)?.kind === "shoe-us-v1")
    return getProductSelection(database, selectionId, collectionPort);
  const force = options?.force === true;
  if (selection.collectionBatchId) {
    const existing = await getProductSelection(database, selectionId, collectionPort);
    const inFlight =
      ["queued", "collecting"].includes(existing?.collection.itemStatus ?? "")
      || ["queued", "collecting"].includes(existing?.collection.batchStatus ?? "");
    if (inFlight || (!force && existing?.collection.sourceProductId)) return existing;
  }
  const { batchId } = await collectionPort.createBatch(
    [selection.supplierProductUrl],
    selection.collectionBatchId
      ? `product-selection:${selectionId}:${now.getTime()}`
      : `product-selection:${selectionId}`,
    force ? { force: true } : undefined,
  );
  await database.execute(
    "UPDATE product_selections SET collection_batch_id = $1, updated_at = $2 WHERE selection_id = $3",
    [batchId, now.toISOString(), selectionId],
  );
  return await getProductSelection(database, selectionId, collectionPort);
}

export async function startProductSelectionPublishing(
  database: SchemaDatabase,
  selectionId: string,
  platform: string | undefined,
  now: Date,
  collectionPort: SelectionCollectionPort,
) {
  const selection = await readSelectionRow(database, selectionId);
  if (!selection) {
    throw new SelectionRequestError("not_found", "The product selection does not exist.", 404);
  }
  if (selection.publishingResultJson && JSON.parse(selection.publishingResultJson)?.kind === "shoe-us-v1")
    throw new SelectionRequestError("shoe_publishing","请在七店工作台逐店预检和确认",409);
  const targetPlatform = validatePublishingPlatform(platform);
  if (selection.publishStatus === "draft_created" && selection.publishingPlatform === targetPlatform) {
    return await getProductSelection(database, selectionId, collectionPort);
  }
  let batchId = selection.collectionBatchId;
  if (!batchId) {
    const created = await collectionPort.createBatch(
      [selection.supplierProductUrl],
      `product-selection:${selectionId}`,
    );
    batchId = created.batchId;
  }
  await database.execute(
    `
      UPDATE product_selections
      SET collection_batch_id = $1, publishing_platform = $2, publishing_draft_id = NULL,
        publish_status = 'collecting', publishing_result_json = NULL, publish_error_detail = NULL, updated_at = $3
      WHERE selection_id = $4
    `,
    [batchId, targetPlatform, now.toISOString(), selectionId],
  );
  return await getProductSelection(database, selectionId, collectionPort);
}

export async function processProductSelectionPublishing(
  database: SchemaDatabase,
  now: Date,
  collectionPort: SelectionCollectionPort,
  publishingPort: SelectionPublishingPort,
  shoesOnly = false,
): Promise<boolean> {
  if (await runShoePublishing(database, now, collectionPort, publishingPort)) return true;
  if (shoesOnly) return false;
  const row = await database.queryOne<{
    selectionId: string;
    collectionBatchId: string;
    publishingPlatform: string | null;
    publishStatus: string;
  }>(`
    SELECT selection_id AS "selectionId", collection_batch_id AS "collectionBatchId",
      publishing_platform AS "publishingPlatform",
      publish_status AS "publishStatus"
    FROM product_selections
    WHERE collection_batch_id IS NOT NULL AND publishing_result_json::jsonb->>'kind' IS DISTINCT FROM 'shoe-us-v1' AND publish_status IN ('collecting', 'publishing')
    ORDER BY updated_at, selection_id LIMIT 1
  `);
  if (!row) return false;
  const batch = await collectionPort.getBatch(row.collectionBatchId);
  if (!batch) {
    await setPublishFailure(
      database,
      row.selectionId,
      "Collection batch no longer exists.",
      "collection_failed",
      now,
    );
    return true;
  }
  const item = batch.items[0];
  if (
    batch.status === "queued"
    || batch.status === "collecting"
    || item?.status === "queued"
    || item?.status === "collecting"
  ) {
    return false;
  }
  if (batch.status === "needs_login" || batch.status === "interrupted") {
    return false;
  }
  const collected = item?.status === "succeeded" || item?.status === "duplicate";
  if (!collected || !["succeeded", "completed_with_errors"].includes(batch.status) || !item.sourceProductId) {
    await setPublishFailure(
      database,
      row.selectionId,
      item?.errorDetail ?? "Collection failed.",
      "collection_failed",
      now,
    );
    return true;
  }
  if (!row.publishingPlatform) {
    await setPublishFailure(
      database,
      row.selectionId,
      "No target platform is configured.",
      "publishing_failed",
      now,
    );
    return true;
  }
  await database.execute(
    `
      UPDATE product_selections
      SET publish_status = 'publishing', source_product_id = $1, updated_at = $2
      WHERE selection_id = $3
    `,
    [item.sourceProductId, now.toISOString(), row.selectionId],
  );
  try {
    const result = await publishingPort.claimPublishingDraft(
      item.sourceProductId,
      row.publishingPlatform,
      `product-selection-publish:${row.selectionId}`,
    );
    const draft = result.items[0];
    if (!draft?.draftId) {
      await setPublishFailure(
        database,
        row.selectionId,
        "Publishing service did not return a publishing draft.",
        "publishing_failed",
        now,
        result,
      );
      return true;
    }
    await database.execute(
      `
        UPDATE product_selections
        SET publish_status = 'draft_created', publishing_draft_id = $1, publishing_result_json = $2, publish_error_detail = NULL,
          updated_at = $3
        WHERE selection_id = $4
      `,
      [draft.draftId, JSON.stringify(result.items), now.toISOString(), row.selectionId],
    );
  } catch (error) {
    await setPublishFailure(
      database,
      row.selectionId,
      error instanceof Error ? error.message : "Publishing service unavailable.",
      "publishing_failed",
      now,
    );
  }
  return true;
}

export async function deleteProductSelections(
  database: SchemaDatabase,
  selectionIds: string[],
): Promise<{ deleted: number; selectionIds: string[] }> {
  const ids = [...new Set(selectionIds.map((id) => id.trim()).filter(Boolean))];
  if (!ids.length || ids.length > 100) {
    throw new SelectionRequestError(
      "invalid_request",
      "Select between one and 100 product selections.",
      400,
    );
  }
  const placeholders = ids.map((_, index) => `$${index + 1}`).join(", ");
  const result = await database.execute(
    `DELETE FROM product_selections WHERE selection_id IN (${placeholders})`,
    ids,
  );
  return { deleted: result.rowCount, selectionIds: ids };
}

async function readBatch(port: SelectionCollectionPort | undefined, batchId: string | null) {
  return port && batchId ? port.getBatch(batchId) : undefined;
}

async function readSelectionRow(database: SchemaQueryable, selectionId: string) {
  return await database.queryOne<ProductSelectionRow & Record<string, unknown>>(
    `
      SELECT selection_id AS "selectionId", category, product_code AS "productCode",
        supplier_product_url AS "supplierProductUrl", supplier_price_cny AS "supplierPriceCny",
        shipping_cost_cny AS "shippingCostCny", weight_kg AS "weightKg",
        competitor_product_url AS "competitorProductUrl", competitor_price_usd AS "competitorPriceUsd",
        backup_supplier_product_urls_json AS "backupSupplierProductUrlsJson",
        pricing_quote_usd AS "pricingQuoteUsd", pricing_discount_rate AS "pricingDiscountRate",
        parameters_json AS "parametersJson", calculations_json AS "calculationsJson",
        recommendation_json AS "recommendationJson", decision, collection_batch_id AS "collectionBatchId",
        forwarder_id AS "forwarderId",
        publish_status AS "publishStatus", publishing_store_id AS "publishingStoreId",
        publishing_store_ids_json AS "publishingStoreIdsJson", publishing_platform AS "publishingPlatform",
        publishing_draft_id AS "publishingDraftId",
        source_product_id AS "sourceProductId", publishing_result_json AS "publishingResultJson",
        publish_error_detail AS "publishErrorDetail",
        created_at AS "createdAt", updated_at AS "updatedAt"
      FROM product_selections WHERE selection_id = $1
    `,
    [selectionId],
  );
}

async function mapRow(
  database: SchemaQueryable,
  row: ProductSelectionRow,
  directory: ForwarderDirectory,
  batch?: CollectionBatch,
  prefetched?: {
    forwarderSettings: ProductSelectionForwarderSettings[];
    pricingPlans: Awaited<ReturnType<typeof readPricingPlans>>;
  },
) {
  const item = batch?.items[0];
  const input: ProductSelectionInput = {
    category: row.category,
    productCode: row.productCode,
    supplierProductUrl: row.supplierProductUrl,
    supplierPriceCny: row.supplierPriceCny,
    shippingCostCny: row.shippingCostCny,
    weightKg: row.weightKg,
    competitorProductUrl: row.competitorProductUrl,
    competitorPriceUsd: row.competitorPriceUsd,
  };
  const parameters = JSON.parse(row.parametersJson) as ProductSelectionEvaluation["parameters"];
  const storedCalculations = JSON.parse(row.calculationsJson) as ProductSelectionEvaluation["calculations"];
  const calculations = {
    ...storedCalculations,
    ...calculatePpCodePricing(
      input,
      parameters,
      row.pricingDiscountRate ?? parameters.marketingDiscountRate,
      row.pricingQuoteUsd ?? storedCalculations.suggestedSalePriceUsd,
    ),
  };
  const evaluation = {
    input,
    parameters,
    calculations,
    recommendation: JSON.parse(row.recommendationJson) as ProductSelectionEvaluation["recommendation"],
  };
  return {
    selectionId: row.selectionId,
    ...evaluation,
    forwarderId: row.forwarderId,
    forwarder: toForwarderSummary(resolveEffectiveForwarder(directory, row.forwarderId)),
    forwarderSettings: prefetched?.forwarderSettings ?? (await readForwarderSettings(database, row.selectionId)),
    pricingPlans: prefetched?.pricingPlans ?? (await readPricingPlans(database, row.selectionId)),
    forwarderComparison: buildForwarderComparison(row, directory),
    marketingPricing:
      row.pricingQuoteUsd !== null && row.pricingDiscountRate !== null
        ? calculateMarketingPricing(evaluation, row.pricingQuoteUsd, row.pricingDiscountRate)
        : null,
    decision: row.decision,
    backupSupplierProductUrls: selectedBackupSupplierProductUrls(row),
    collection: {
      batchId: row.collectionBatchId,
      batchStatus: batch?.status ?? null,
      itemStatus: item?.status ?? null,
      sourceProductId: item?.sourceProductId ?? null,
      errorDetail: item?.errorDetail ?? null,
    },
    publishing: {
      status: row.publishStatus,
      storeId: row.publishingStoreId,
      storeIds: selectedPublishingStoreIds(row),
      platform: row.publishingPlatform,
      draftId: row.publishingDraftId,
      sourceProductId: row.sourceProductId,
      result: row.publishingResultJson ? JSON.parse(row.publishingResultJson) : null,
      errorDetail: row.publishErrorDetail,
    },
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function validatePublishingPlatform(platform: string | undefined): string {
  const normalized = platform?.trim() ?? "";
  if (!normalized || normalized.includes("/") || normalized.length > 100) {
    throw new SelectionRequestError(
      "invalid_request",
      "Choose a target platform before creating a publishing draft.",
      400,
    );
  }
  return normalized;
}

function selectedPublishingStoreIds(row: {
  publishingStoreId: string | null;
  publishingStoreIdsJson: string | null;
}): string[] {
  if (row.publishingStoreIdsJson) {
    try {
      const parsed = JSON.parse(row.publishingStoreIdsJson) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.filter((storeId): storeId is string => typeof storeId === "string" && Boolean(storeId));
      }
    } catch {
      /* Legacy rows fall back to their single target store. */
    }
  }
  return row.publishingStoreId ? [row.publishingStoreId] : [];
}

function selectedBackupSupplierProductUrls(row: { backupSupplierProductUrlsJson: string | null }): string[] {
  if (!row.backupSupplierProductUrlsJson) return [];
  try {
    const parsed = JSON.parse(row.backupSupplierProductUrlsJson) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.filter((url): url is string => typeof url === "string" && Boolean(url));
    }
  } catch {
    /* Legacy rows without backup links fall back to an empty list. */
  }
  return [];
}

function toForwarderSummary(forwarder: ForwarderRecord | null | undefined): ProductSelectionForwarder {
  return {
    forwarderId: forwarder?.forwarderId ?? defaultForwarder.forwarderId,
    name: forwarder?.name ?? defaultForwarder.name,
    isPrimary: forwarder?.isPrimary ?? true,
  };
}

async function effectiveForwarder(
  database: SchemaQueryable,
  forwarderId: string | null,
): Promise<ForwarderRecord | null> {
  return resolveEffectiveForwarder(await readForwarderDirectory(database), forwarderId);
}

async function nextForwarderId(
  database: SchemaQueryable,
  values: Record<string, unknown>,
  currentForwarderId: string | null,
): Promise<string | null> {
  if (!Object.hasOwn(values, "forwarderId")) return currentForwarderId;
  const raw = values.forwarderId;
  const forwarderId = typeof raw === "string" ? raw.trim() : "";
  if (!forwarderId) return null;
  const forwarder = (await readForwarderDirectory(database)).items.find(
    (item) => item.forwarderId === forwarderId,
  );
  if (!forwarder?.enabled) {
    throw new SelectionRequestError("invalid_request", "Choose an enabled forwarder.", 400);
  }
  return forwarderId;
}

function buildForwarderComparison(
  row: ProductSelectionRow,
  directory: ForwarderDirectory,
): ForwarderComparisonEntry[] {
  return buildComparison(
    comparisonInput(row),
    resolveEffectiveForwarder(directory, row.forwarderId)?.forwarderId ?? null,
    directory,
  );
}

function buildComparison(
  input: ProductSelectionInput,
  effectiveForwarderId: string | null,
  directory: ForwarderDirectory,
): ForwarderComparisonEntry[] {
  return enabledForwarders(directory).map((forwarder) => {
    const evaluation = evaluateWithForwarder(input, forwarder);
    return {
      forwarderId: forwarder.forwarderId,
      name: forwarder.name,
      isPrimary: forwarder.isPrimary,
      isEffective: forwarder.forwarderId === effectiveForwarderId,
      totalCostCny: evaluation.calculations.totalCostCny,
      suggestedSalePriceUsd: evaluation.calculations.suggestedSalePriceUsd,
      competitorMargin: evaluation.calculations.competitorMargin,
      recommended: evaluation.recommendation.recommended,
      failedChecks: evaluation.recommendation.failedChecks,
    };
  });
}

function comparisonInput(row: ProductSelectionInput): ProductSelectionInput {
  return {
    category: row.category,
    productCode: row.productCode,
    supplierProductUrl: row.supplierProductUrl,
    supplierPriceCny: row.supplierPriceCny,
    shippingCostCny: row.shippingCostCny,
    weightKg: row.weightKg,
    competitorProductUrl: row.competitorProductUrl,
    competitorPriceUsd: row.competitorPriceUsd,
  };
}

async function setPublishFailure(
  database: SchemaDatabase,
  selectionId: string,
  detail: string,
  _code: "collection_failed" | "publishing_failed",
  now: Date,
  result?: unknown,
) {
  await database.execute(
    `
      UPDATE product_selections
      SET publish_status = 'failed', publish_error_detail = $1, publishing_result_json = $2, updated_at = $3
      WHERE selection_id = $4
    `,
    [detail, result ? JSON.stringify(result) : null, now.toISOString(), selectionId],
  );
}

function parseInput(body: unknown): ProductSelectionInput {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new SelectionRequestError("invalid_request", "Provide product selection inputs.", 400);
  }
  const input = body as Record<string, unknown>;
  const category = typeof input.category === "string" ? input.category.trim() : "";
  if (!category) throw new SelectionRequestError("invalid_request", "Choose a valid category.", 400);
  const supplierProduct = optionalPlatformUrl(input.supplierProductUrl, "1688", "supplier");
  const competitorProduct = optionalPlatformUrl(input.competitorProductUrl, "shein", "competitor");
  const explicitProductCode = typeof input.productCode === "string" ? input.productCode.trim() : "";
  const productCode = explicitProductCode || supplierProduct.productId || "";
  return {
    category,
    productCode,
    supplierProductUrl: supplierProduct.canonicalUrl,
    supplierPriceCny: positiveNumber(input.supplierPriceCny, "supplier price"),
    shippingCostCny: nonNegativeNumber(input.shippingCostCny ?? 0, "shipping cost"),
    weightKg: positiveNumber(input.weightKg, "weight"),
    competitorProductUrl: competitorProduct.canonicalUrl,
    competitorPriceUsd: positiveNumber(input.competitorPriceUsd, "competitor price"),
  };
}

function optionalPlatformUrl(
  value: unknown,
  platform: "1688" | "shein",
  label: string,
): { canonicalUrl: string; productId?: string } {
  const url = typeof value === "string" ? value.trim() : "";
  if (!url) return { canonicalUrl: "" };
  const normalized = normalizeSourceUrl(url, "detail");
  if (normalized?.platform !== platform) {
    throw new SelectionRequestError(
      "invalid_request",
      `Provide a supported ${platform} product detail URL for the ${label}.`,
      400,
    );
  }
  return normalized;
}

function requireSelectionLinks(input: ProductSelectionInput): void {
  if (!input.supplierProductUrl) {
    throw new SelectionRequestError(
      "invalid_request",
      "Provide a 1688 supplier product URL before saving.",
      400,
    );
  }
  if (!input.productCode) {
    throw new SelectionRequestError(
      "invalid_request",
      "Provide a product code when the 1688 product ID cannot be read from the URL.",
      400,
    );
  }
}

function positiveNumber(value: unknown, label: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new SelectionRequestError("invalid_request", `Provide a positive ${label}.`, 400);
  }
  return parsed;
}

function nonNegativeNumber(value: unknown, label: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new SelectionRequestError("invalid_request", `Provide a non-negative ${label}.`, 400);
  }
  return parsed;
}

function rate(value: unknown, label: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1) {
    throw new SelectionRequestError(
      "invalid_request",
      `Provide a ${label} greater than 0 and no greater than 1.`,
      400,
    );
  }
  return parsed;
}

function round(value: number): number {
  return Math.round((value + Number.EPSILON) * 1_000_000) / 1_000_000;
}
function roundToCents(value: number): number {
  return Math.round((value + 1e-9) * 100) / 100;
}
function ceilToCents(value: number): number {
  return Math.ceil((value - 1e-9) * 100) / 100;
}
function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}
