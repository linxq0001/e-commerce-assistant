import { randomUUID } from "node:crypto";
import type { SchemaQueryable } from "../../db/schema-db.js";
import { SelectionRequestError } from "./errors.js";

export const PRESET_65_10_PLAN_SEED_KEY = "preset_65_discount_10_margin";
export const PRESET_65_10_COST_PLUS_MIGRATION_SEED_KEY = "preset_65_discount_10_cost_plus_v1";
export const PRESET_65_10_RENAME_SEED_KEY = "preset_65_discount_10_rename_v1";
export const LEGACY_PRESET_65_10_PLAN_NAME = "65% 10利润";
export const PRESET_65_10_PLAN_NAME = "65% 折扣 · 10% 毛利";
export const PRESET_65_10_DISCOUNT_RATE = 0.65;
export const PRESET_65_10_GROSS_MARGIN = 0.1;
export const PRESET_65_10_PROFIT_RATE = 0.1;
export const PRESET_75_10_PLAN_SEED_KEY = "preset_75_discount_10_cost_plus_v1";
export const PRESET_75_10_PLAN_NAME = "75% 折扣 · 10% 毛利";
export const PRESET_75_10_DISCOUNT_RATE = 0.75;
export const PRESET_75_10_PROFIT_RATE = 0.1;
export const DEFAULT_FLOOR_PROFIT_RATE = 0.1;

export interface ProductSelectionPricingPlan {
  planId: string;
  name: string;
  quoteUsd: number;
  discountRate: number;
  isCurrent: boolean;
}

export function calculateQuoteUsdForProfitRate(
  totalCostCny: number,
  exchangeRateCnyPerUsd: number,
  discountRate: number,
  profitRate: number = DEFAULT_FLOOR_PROFIT_RATE,
): number {
  const targetSupplyPriceCny = totalCostCny * (1 + profitRate);
  const rawQuoteUsd = targetSupplyPriceCny / discountRate / exchangeRateCnyPerUsd;
  return Math.max(0.01, Math.ceil((rawQuoteUsd - 1e-9) * 100) / 100);
}

export function calculateQuoteUsdForTargetMargin(
  totalCostCny: number,
  parameters: {
    exchangeRateCnyPerUsd: number;
    shippingSubsidyCny: number;
    targetShippingSubsidyThresholdCny: number;
  },
  discountRate: number,
  grossMargin: number,
): number {
  return calculateQuoteUsdForProfitRate(
    totalCostCny,
    parameters.exchangeRateCnyPerUsd,
    discountRate,
    grossMargin,
  );
}

type PricingPlanRow = Omit<ProductSelectionPricingPlan, "isCurrent"> & {
  forwarderId: string;
  isCurrent: number;
};

export async function migratePricingPlans(database: SchemaQueryable) {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS product_selection_pricing_plans (
      plan_id TEXT PRIMARY KEY,
      selection_id TEXT NOT NULL,
      forwarder_id TEXT NOT NULL,
      name TEXT NOT NULL,
      quote_usd DOUBLE PRECISION NOT NULL CHECK (quote_usd > 0),
      discount_rate DOUBLE PRECISION NOT NULL CHECK (discount_rate > 0 AND discount_rate <= 1),
      is_current INTEGER NOT NULL CHECK (is_current IN (0, 1)),
      UNIQUE (selection_id, forwarder_id, name),
      FOREIGN KEY (selection_id, forwarder_id)
        REFERENCES product_selection_forwarder_settings(selection_id, forwarder_id) ON DELETE CASCADE
    );
    CREATE UNIQUE INDEX IF NOT EXISTS product_selection_pricing_plans_current_idx
      ON product_selection_pricing_plans(selection_id, forwarder_id) WHERE is_current = 1;
    CREATE TABLE IF NOT EXISTS product_selection_pricing_plan_seeds (
      selection_id TEXT NOT NULL,
      forwarder_id TEXT NOT NULL,
      seed_key TEXT NOT NULL,
      PRIMARY KEY (selection_id, forwarder_id, seed_key),
      FOREIGN KEY (selection_id, forwarder_id)
        REFERENCES product_selection_forwarder_settings(selection_id, forwarder_id) ON DELETE CASCADE
    );
  `);
}

export async function hasPricingPlanSeed(
  database: SchemaQueryable,
  selectionId: string,
  forwarderId: string,
  seedKey: string,
): Promise<boolean> {
  const row = await database.queryOne<{ found: number }>(
    `
      SELECT 1 AS found
      FROM product_selection_pricing_plan_seeds
      WHERE selection_id = $1 AND forwarder_id = $2 AND seed_key = $3
    `,
    [selectionId, forwarderId, seedKey],
  );
  return Boolean(row);
}

export async function recordPricingPlanSeed(
  database: SchemaQueryable,
  selectionId: string,
  forwarderId: string,
  seedKey: string,
): Promise<void> {
  await database.execute(
    `
      INSERT INTO product_selection_pricing_plan_seeds (selection_id, forwarder_id, seed_key)
      VALUES ($1, $2, $3)
      ON CONFLICT(selection_id, forwarder_id, seed_key) DO NOTHING
    `,
    [selectionId, forwarderId, seedKey],
  );
}

export async function readPricingPlans(database: SchemaQueryable, selectionId: string) {
  const rows = await database.query<PricingPlanRow & Record<string, unknown>>(
    `
      SELECT plan_id AS "planId", forwarder_id AS "forwarderId", name, quote_usd AS "quoteUsd",
        discount_rate AS "discountRate", is_current AS "isCurrent"
      FROM product_selection_pricing_plans WHERE selection_id = $1
      ORDER BY is_current DESC, name, plan_id
    `,
    [selectionId],
  );
  return rows.map((row) => ({ ...row, isCurrent: row.isCurrent === 1 }));
}

export async function insertPricingPlan(
  database: SchemaQueryable,
  selectionId: string,
  forwarderId: string,
  values: Omit<ProductSelectionPricingPlan, "planId">,
): Promise<ProductSelectionPricingPlan> {
  const plan = { ...values, planId: randomUUID() };
  await database.execute(
    `
      INSERT INTO product_selection_pricing_plans
        (plan_id, selection_id, forwarder_id, name, quote_usd, discount_rate, is_current)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
    `,
    [
      plan.planId,
      selectionId,
      forwarderId,
      plan.name,
      plan.quoteUsd,
      plan.discountRate,
      Number(plan.isCurrent),
    ],
  );
  return plan;
}

export async function updatePricingPlan(
  database: SchemaQueryable,
  planId: string,
  values: Pick<ProductSelectionPricingPlan, "name" | "quoteUsd" | "discountRate">,
) {
  await database.execute(
    `
      UPDATE product_selection_pricing_plans SET name = $1, quote_usd = $2, discount_rate = $3 WHERE plan_id = $4
    `,
    [values.name, values.quoteUsd, values.discountRate, planId],
  );
}

export async function activatePricingPlan(
  database: SchemaQueryable,
  current: ProductSelectionPricingPlan,
  target: ProductSelectionPricingPlan,
) {
  if (target.isCurrent) return;
  await database.execute("UPDATE product_selection_pricing_plans SET is_current = 0 WHERE plan_id = $1", [
    current.planId,
  ]);
  await database.execute("UPDATE product_selection_pricing_plans SET is_current = 1 WHERE plan_id = $1", [
    target.planId,
  ]);
}

export async function deletePricingPlan(
  database: SchemaQueryable,
  plan: ProductSelectionPricingPlan,
) {
  if (plan.isCurrent) {
    throw new SelectionRequestError("invalid_request", "请先将其他方案设为当前。", 409);
  }
  await database.execute("DELETE FROM product_selection_pricing_plans WHERE plan_id = $1", [plan.planId]);
}
