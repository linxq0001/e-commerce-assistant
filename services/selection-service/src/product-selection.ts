import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { addSqliteColumnIfMissing } from "@commerce/service-runtime";
import { normalizeSourceUrl } from "./collection-url.js";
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
  CollectionServiceClient,
  PublishingServiceClient,
} from "./collection-service-client.js";
import { SelectionRequestError } from "./selection-errors.js";

export type ProductSelectionCategory = "women_apparel" | "women_shoes";

const originalProductDiscountRates: Record<ProductSelectionCategory, number> = {
  women_apparel: 0.6,
  women_shoes: 0.8,
};

const maximumBackupSupplierProductUrlCount = 10;

/** 跨货代共用、不进档案的全局常量。 */
export const globalSelectionParameters = {
  exchangeRateCnyPerUsd: 6.8,
  shippingSubsidyThresholdUsd: 29,
  targetShippingSubsidyThresholdCny: 150,
  shippingSubsidyCny: 21,
  womenApparelPurchaseLimitCny: 60,
  womenShoesPurchaseLimitCny: 50,
  minimumWeightKg: 0.05,
  maximumWeightKg: 0.8,
  minimumCompetitorMargin: 0.2,
  targetGrossMargin: 0.4,
  marketingDiscountRate: 0.5,
} as const;

/** 无货代档案时（纯函数调用）退回的默认报价。 */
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
    suggestedListPriceCny: number;
    suggestedListPriceUsd: number;
    targetGrossProfitCny: number;
    targetGrossMargin: number;
    competitorProfitCny: number;
    competitorMargin: number;
  };
  recommendation: {
    recommended: boolean;
    failedChecks: Array<"purchase_price" | "weight" | "competitor_margin">;
  };
  /** 各启用货代的对比结果，只有读取或预览时才算出来。 */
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

export function migrateProductSelections(database: DatabaseSync, now: Date = new Date()): void {
  database.exec(`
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
    ) STRICT;
    CREATE INDEX IF NOT EXISTS product_selections_created_idx
      ON product_selections(created_at DESC);
  `);
  migrateForwarders(database, now);
  addSqliteColumnIfMissing(database, "product_selections", "product_code", "TEXT NOT NULL DEFAULT ''");
  addSqliteColumnIfMissing(database, "product_selections", "shipping_cost_cny", "REAL NOT NULL DEFAULT 0");
  addSqliteColumnIfMissing(database, "product_selections", "forwarder_id", "TEXT");
  addSqliteColumnIfMissing(database, "product_selections", "publish_status", "TEXT NOT NULL DEFAULT 'not_started'");
  addSqliteColumnIfMissing(database, "product_selections", "publishing_store_id", "TEXT");
  addSqliteColumnIfMissing(database, "product_selections", "publishing_store_ids_json", "TEXT");
  addSqliteColumnIfMissing(database, "product_selections", "publishing_platform", "TEXT");
  addSqliteColumnIfMissing(database, "product_selections", "publishing_draft_id", "TEXT");
  addSqliteColumnIfMissing(database, "product_selections", "source_product_id", "TEXT");
  addSqliteColumnIfMissing(database, "product_selections", "publishing_result_json", "TEXT");
  addSqliteColumnIfMissing(database, "product_selections", "publish_error_detail", "TEXT");
  addSqliteColumnIfMissing(database, "product_selections", "pricing_quote_usd", "REAL");
  addSqliteColumnIfMissing(database, "product_selections", "pricing_discount_rate", "REAL");
  addSqliteColumnIfMissing(database, "product_selections", "backup_supplier_product_urls_json", "TEXT");
  const missingCodes = database.prepare(`
    SELECT selection_id AS selectionId, supplier_product_url AS supplierProductUrl
    FROM product_selections WHERE product_code = ''
  `).all() as Array<{ selectionId: string; supplierProductUrl: string }>;
  const updateCode = database.prepare(
    "UPDATE product_selections SET product_code = ? WHERE selection_id = ?",
  );
  for (const row of missingCodes) {
    const productId = normalizeSourceUrl(row.supplierProductUrl, "detail")?.productId;
    updateCode.run(productId ?? row.selectionId, row.selectionId);
  }
  recalculateStoredSelections(database);
}

/**
 * 货代报价、启用状态或主货代变更后，在同一个请求里重算受影响的选品记录，
 * 这样列表筛选和分页语义仍然只依赖落库的结果。
 */
export function recalculateStoredSelections(database: DatabaseSync): void {
  const rows = database.prepare(`
    SELECT selection_id AS selectionId, category, product_code AS productCode,
      supplier_product_url AS supplierProductUrl, supplier_price_cny AS supplierPriceCny,
      shipping_cost_cny AS shippingCostCny, weight_kg AS weightKg,
      competitor_product_url AS competitorProductUrl,
      competitor_price_usd AS competitorPriceUsd, pricing_quote_usd AS pricingQuoteUsd,
      pricing_discount_rate AS pricingDiscountRate, forwarder_id AS forwarderId
    FROM product_selections
  `).all() as Array<{
    selectionId: string;
    category: ProductSelectionCategory;
    productCode: string;
    supplierProductUrl: string;
    supplierPriceCny: number;
    shippingCostCny: number;
    weightKg: number;
    competitorProductUrl: string;
    competitorPriceUsd: number;
    pricingQuoteUsd: number | null;
    pricingDiscountRate: number | null;
    forwarderId: string | null;
  }>;
  const directory = readForwarderDirectory(database);
  const update = database.prepare(`
    UPDATE product_selections
    SET parameters_json = ?, calculations_json = ?, recommendation_json = ?
    WHERE selection_id = ?
  `);
  for (const row of rows) {
    const baseEvaluation = evaluateWithForwarder(comparisonInput(row), resolveEffectiveForwarder(directory, row.forwarderId));
    update.run(
      JSON.stringify(baseEvaluation.parameters),
      JSON.stringify(baseEvaluation.calculations),
      JSON.stringify(baseEvaluation.recommendation),
      row.selectionId,
    );
  }
}

export function evaluateProductSelection(body: unknown): ProductSelectionEvaluation {
  const input = parseInput(body);
  return evaluateProductSelectionWithForwarder(input, defaultForwarder);
}

export function evaluateWithForwarder(body: unknown, forwarder: ForwarderRecord | null | undefined): ProductSelectionEvaluation {
  return evaluateProductSelectionWithForwarder(parseInput(body), forwarder ?? defaultForwarder);
}

/** 预览请求的货代：缺省用主货代，显式指定必须是启用的货代。 */
export function requestForwarder(database: DatabaseSync, body: unknown): ForwarderRecord | null {
  const values = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
  return effectiveForwarder(database, nextForwarderId(database, values, null));
}

/** 在评估结果上补齐各货代对比表。 */
export function withForwarderComparison(
  database: DatabaseSync,
  evaluation: ProductSelectionEvaluation,
): ProductSelectionEvaluation {
  return {
    ...evaluation,
    forwarderComparison: buildComparison(
      evaluation.input,
      evaluation.forwarder.forwarderId,
      readForwarderDirectory(database),
    ),
  };
}

function evaluateProductSelectionWithForwarder(
  input: ProductSelectionInput,
  forwarder: ForwarderRecord,
): ProductSelectionEvaluation {
  const parameters: ProductSelectionParameters = {
    ...globalSelectionParameters,
    internationalFreightCnyPerKg: forwarder.internationalFreightCnyPerKg,
    packingFeeCny: forwarder.packingFeeCny,
    operationFeeCny: forwarder.operationFeeCny,
    lastMileFeeCny: forwarder.lastMileFeeCny,
    discountRate: originalProductDiscountRates[input.category],
  };
  const purchaseLimitCny = input.category === "women_apparel"
    ? parameters.womenApparelPurchaseLimitCny
    : parameters.womenShoesPurchaseLimitCny;
  const competitorPriceCny = input.competitorPriceUsd * parameters.exchangeRateCnyPerUsd;
  const competitorShippingSubsidyCny = input.competitorPriceUsd < parameters.shippingSubsidyThresholdUsd
    ? parameters.shippingSubsidyCny
    : 0;
  const competitorRevenueCny = competitorPriceCny + competitorShippingSubsidyCny;
  const internationalFreightCny = input.weightKg * parameters.internationalFreightCnyPerKg;
  const totalCostCny = input.supplierPriceCny + input.shippingCostCny + internationalFreightCny
    + parameters.packingFeeCny + parameters.operationFeeCny + parameters.lastMileFeeCny;
  const targetRevenueCny = totalCostCny / (1 - parameters.targetGrossMargin);
  const targetShippingSubsidyCny = targetRevenueCny < parameters.targetShippingSubsidyThresholdCny
    ? parameters.shippingSubsidyCny
    : 0;
  const targetProductRevenueCny = targetRevenueCny - targetShippingSubsidyCny;
  // 成品评估使用原始产品折扣；营销折扣只用于入选后的人工调价。
  const productOriginalPriceCny = targetProductRevenueCny / parameters.discountRate;
  const requotedPriceUsd = productOriginalPriceCny / parameters.exchangeRateCnyPerUsd;
  const suggestedListPriceCny = productOriginalPriceCny;
  const suggestedListPriceUsd = requotedPriceUsd;
  const suggestedSalePriceUsd = requotedPriceUsd;
  const competitorProfitCny = competitorRevenueCny - totalCostCny;
  const competitorMargin = competitorProfitCny / competitorRevenueCny;
  const failedChecks: ProductSelectionEvaluation["recommendation"]["failedChecks"] = [];
  if (input.supplierPriceCny > purchaseLimitCny) failedChecks.push("purchase_price");
  if (input.weightKg < parameters.minimumWeightKg || input.weightKg > parameters.maximumWeightKg) failedChecks.push("weight");
  if (competitorMargin < parameters.minimumCompetitorMargin) failedChecks.push("competitor_margin");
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
      suggestedListPriceCny: round(suggestedListPriceCny),
      suggestedListPriceUsd: round(suggestedListPriceUsd),
      targetGrossProfitCny: round(targetRevenueCny - totalCostCny),
      targetGrossMargin: parameters.targetGrossMargin,
      competitorProfitCny: round(competitorProfitCny),
      competitorMargin: round(competitorMargin),
    },
    recommendation: { recommended: failedChecks.length === 0, failedChecks },
  };
}

export function saveSelectedProduct(database: DatabaseSync, body: unknown, idempotencyKey: string, now: Date) {
  if (!idempotencyKey.trim()) throw new SelectionRequestError("invalid_request", "Provide an idempotency key.", 400);
  const values = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
  const forwarderId = nextForwarderId(database, values, null);
  const evaluation = evaluateWithForwarder(body, effectiveForwarder(database, forwarderId));
  requireSelectionLinks(evaluation.input);
  const requestSha256 = sha256(JSON.stringify(evaluation.input));
  const existing = database.prepare(`
    SELECT selection_id AS selectionId, request_sha256 AS requestSha256
    FROM product_selections WHERE idempotency_key = ?
  `).get(idempotencyKey) as { selectionId: string; requestSha256: string } | undefined;
  if (existing) {
    if (existing.requestSha256 !== requestSha256) throw new SelectionRequestError("idempotency_key_reused", "This idempotency key was used for a different product selection.", 409);
    return { item: mapRow(readSelectionRow(database, existing.selectionId)!, readForwarderDirectory(database)), idempotent: true };
  }
  const selectionId = randomUUID();
  const timestamp = now.toISOString();
  database.prepare(`
    INSERT INTO product_selections (
      selection_id, category, product_code, supplier_product_url, supplier_price_cny, shipping_cost_cny,
      weight_kg, competitor_product_url, competitor_price_usd, parameters_json, calculations_json,
      recommendation_json, decision, forwarder_id, idempotency_key, request_sha256, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'selected', ?, ?, ?, ?, ?)
  `).run(
    selectionId, evaluation.input.category, evaluation.input.productCode, evaluation.input.supplierProductUrl,
    evaluation.input.supplierPriceCny, evaluation.input.shippingCostCny, evaluation.input.weightKg,
    evaluation.input.competitorProductUrl, evaluation.input.competitorPriceUsd,
    JSON.stringify(evaluation.parameters), JSON.stringify(evaluation.calculations),
    JSON.stringify(evaluation.recommendation), forwarderId, idempotencyKey, requestSha256, timestamp, timestamp,
  );
  return { item: mapRow(readSelectionRow(database, selectionId)!, readForwarderDirectory(database)), idempotent: false };
}

export function updateSelectedProduct(
  database: DatabaseSync,
  selectionId: string,
  body: unknown,
  now: Date,
) {
  const selection = readSelectionRow(database, selectionId);
  if (!selection) {
    throw new SelectionRequestError("not_found", "The product selection does not exist.", 404);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new SelectionRequestError("invalid_request", "Provide product selection changes.", 400);
  }
  const values = body as Record<string, unknown>;
  const forwarderId = nextForwarderId(database, values, selection.forwarderId);
  const baseEvaluation = evaluateWithForwarder({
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
  }, effectiveForwarder(database, forwarderId));
  const quoteUsd = positiveNumber(values.suggestedSalePriceUsd, "SHEIN quote");
  const marketingDiscountRate = rate(values.marketingDiscountRate, "marketing discount rate");
  database.prepare(`
    UPDATE product_selections
    SET supplier_price_cny = ?, shipping_cost_cny = ?, weight_kg = ?, competitor_product_url = ?,
      forwarder_id = ?,
      pricing_quote_usd = ?, pricing_discount_rate = ?,
      parameters_json = ?, calculations_json = ?,
      recommendation_json = ?, updated_at = ?
    WHERE selection_id = ?
  `).run(
    baseEvaluation.input.supplierPriceCny,
    baseEvaluation.input.shippingCostCny,
    baseEvaluation.input.weightKg,
    baseEvaluation.input.competitorProductUrl,
    forwarderId,
    quoteUsd,
    marketingDiscountRate,
    JSON.stringify(baseEvaluation.parameters),
    JSON.stringify(baseEvaluation.calculations),
    JSON.stringify(baseEvaluation.recommendation),
    now.toISOString(),
    selectionId,
  );
  return mapRow(readSelectionRow(database, selectionId)!, readForwarderDirectory(database));
}

export function updateProductSelectionBackupLinks(
  database: DatabaseSync,
  selectionId: string,
  body: unknown,
  now: Date,
) {
  const selection = readSelectionRow(database, selectionId);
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
  database.prepare(`
    UPDATE product_selections
    SET backup_supplier_product_urls_json = ?, updated_at = ?
    WHERE selection_id = ?
  `).run(
    backupSupplierProductUrls.length ? JSON.stringify(backupSupplierProductUrls) : null,
    now.toISOString(),
    selectionId,
  );
  return mapRow(readSelectionRow(database, selectionId)!, readForwarderDirectory(database));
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
      throw new SelectionRequestError("invalid_request", "Provide a 1688 product detail URL for every backup supplier link.", 400);
    }
    const canonicalUrl = optionalPlatformUrl(candidate, "1688", "backup supplier").canonicalUrl;
    if (canonicalUrl !== primarySupplierProductUrl && !urls.includes(canonicalUrl)) urls.push(canonicalUrl);
  }
  return urls;
}

function calculateMarketingPricing(
  evaluation: Pick<ProductSelectionEvaluation, "parameters" | "calculations">,
  quoteUsd: number,
  marketingDiscountRate: number,
): ProductSelectionMarketingPricing {
  const parameters = evaluation.parameters;
  const productOriginalPriceCny = quoteUsd * parameters.exchangeRateCnyPerUsd;
  const productRevenueCny = productOriginalPriceCny * marketingDiscountRate;
  const shippingSubsidyCny = productRevenueCny < parameters.targetShippingSubsidyThresholdCny
    ? parameters.shippingSubsidyCny
    : 0;
  const totalRevenueCny = productRevenueCny + shippingSubsidyCny;
  const grossProfitCny = totalRevenueCny - evaluation.calculations.totalCostCny;
  return {
    quoteUsd: round(quoteUsd),
    discountRate: marketingDiscountRate,
    productOriginalPriceCny: round(productOriginalPriceCny),
    productRevenueCny: round(productRevenueCny),
    shippingSubsidyCny,
    totalRevenueCny: round(totalRevenueCny),
    grossProfitCny: round(grossProfitCny),
    grossMargin: round(grossProfitCny / totalRevenueCny),
  };
}

export interface ProductSelectionListFilters {
  limit?: number;
  offset?: number;
  productCode?: string;
  category?: ProductSelectionCategory;
  recommended?: boolean;
  createdDate?: string;
}

export function listSelectedSupplierProductIds(database: DatabaseSync): string[] {
  const rows = database.prepare(`
    SELECT supplier_product_url AS supplierProductUrl, product_code AS productCode FROM product_selections
  `).all() as Array<{ supplierProductUrl: string; productCode: string }>;
  const productIds = new Set<string>();
  for (const row of rows) {
    const productId = /\/offer\/(\d+)\.html/i.exec(row.supplierProductUrl)?.[1] ?? row.productCode.trim();
    if (productId) productIds.add(productId);
  }
  return [...productIds];
}

export async function listProductSelections(
  database: DatabaseSync,
  options: ProductSelectionListFilters = {},
  collectionService?: CollectionServiceClient,
) {
  const limit = Math.max(1, Math.min(options.limit ?? 20, 200));
  const offset = Math.max(0, options.offset ?? 0);
  const conditions: string[] = [];
  const filterParameters: Array<string | number> = [];
  const productCode = options.productCode?.trim() ?? "";
  if (productCode) {
    conditions.push("product_code LIKE ? ESCAPE '\\'");
    filterParameters.push(`%${escapeLike(productCode)}%`);
  }
  if (options.category) {
    conditions.push("category = ?");
    filterParameters.push(options.category);
  }
  if (options.recommended !== undefined) {
    conditions.push("json_extract(recommendation_json, '$.recommended') = ?");
    filterParameters.push(options.recommended ? 1 : 0);
  }
  if (options.createdDate) {
    conditions.push("substr(created_at, 1, 10) = ?");
    filterParameters.push(options.createdDate);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const total = Number(((await database.prepare(`SELECT COUNT(*) AS total FROM product_selections ${where}`).get(...filterParameters)) as { total: number }).total);
  const directory = readForwarderDirectory(database);
  const rows = await database.prepare(`
    SELECT selection_id AS selectionId, category, product_code AS productCode,
      supplier_product_url AS supplierProductUrl, supplier_price_cny AS supplierPriceCny,
      shipping_cost_cny AS shippingCostCny, weight_kg AS weightKg,
      competitor_product_url AS competitorProductUrl, competitor_price_usd AS competitorPriceUsd,
      backup_supplier_product_urls_json AS backupSupplierProductUrlsJson,
      pricing_quote_usd AS pricingQuoteUsd, pricing_discount_rate AS pricingDiscountRate,
      parameters_json AS parametersJson, calculations_json AS calculationsJson,
      recommendation_json AS recommendationJson, decision, collection_batch_id AS collectionBatchId,
      forwarder_id AS forwarderId,
      publish_status AS publishStatus, publishing_store_id AS publishingStoreId,
      publishing_store_ids_json AS publishingStoreIdsJson, publishing_platform AS publishingPlatform,
      publishing_draft_id AS publishingDraftId,
      source_product_id AS sourceProductId, publishing_result_json AS publishingResultJson,
      publish_error_detail AS publishErrorDetail,
      created_at AS createdAt, updated_at AS updatedAt
    FROM product_selections ${where} ORDER BY created_at DESC, selection_id DESC LIMIT ? OFFSET ?
  `).all(...filterParameters, limit, offset) as unknown as ProductSelectionRow[];
  const items = await Promise.all(rows.map(async (row) => mapRow(row, directory, await readBatch(collectionService, row.collectionBatchId))));
  return { items, page: { limit, offset, total } };
}

export async function getProductSelection(database: DatabaseSync, selectionId: string, collectionService?: CollectionServiceClient) {
  const row = await readSelectionRow(database, selectionId);
  return row ? mapRow(row, readForwarderDirectory(database), await readBatch(collectionService, row.collectionBatchId)) : undefined;
}

export async function startProductSelectionCollection(
  database: DatabaseSync,
  selectionId: string,
  now: Date,
  collectionService: CollectionServiceClient,
) {
  const selection = await readSelectionRow(database, selectionId);
  if (!selection) throw new SelectionRequestError("not_found", "The product selection does not exist.", 404);
  if (selection.collectionBatchId) {
    const existing = await getProductSelection(database, selectionId, collectionService);
    if (existing?.collection.sourceProductId || ["queued", "collecting"].includes(existing?.collection.itemStatus ?? "") || ["queued", "collecting"].includes(existing?.collection.batchStatus ?? "")) return existing;
  }
  const { batchId } = await collectionService.createBatch(
    [selection.supplierProductUrl],
    selection.collectionBatchId ? `product-selection:${selectionId}:${now.getTime()}` : `product-selection:${selectionId}`,
  );
  await database.prepare("UPDATE product_selections SET collection_batch_id = ?, updated_at = ? WHERE selection_id = ?")
    .run(batchId, now.toISOString(), selectionId);
  return getProductSelection(database, selectionId, collectionService);
}

export async function startProductSelectionPublishing(
  database: DatabaseSync,
  selectionId: string,
  platform: string | undefined,
  now: Date,
  collectionService: CollectionServiceClient,
) {
  const selection = await readSelectionRow(database, selectionId);
  if (!selection) throw new SelectionRequestError("not_found", "The product selection does not exist.", 404);
  const targetPlatform = validatePublishingPlatform(platform);
  if (selection.publishStatus === "draft_created" && selection.publishingPlatform === targetPlatform) {
    return getProductSelection(database, selectionId, collectionService);
  }
  let batchId = selection.collectionBatchId;
  if (!batchId) {
    const created = await collectionService.createBatch(
      [selection.supplierProductUrl],
      `product-selection:${selectionId}`,
    );
    batchId = created.batchId;
  }
  await database.prepare(`
    UPDATE product_selections
    SET collection_batch_id = ?, publishing_platform = ?, publishing_draft_id = NULL,
      publish_status = 'collecting', publishing_result_json = NULL, publish_error_detail = NULL, updated_at = ?
    WHERE selection_id = ?
  `).run(batchId, targetPlatform, now.toISOString(), selectionId);
  return getProductSelection(database, selectionId, collectionService);
}

export async function processProductSelectionPublishing(
  database: DatabaseSync,
  now: Date,
  collectionService: CollectionServiceClient,
  publishingService: PublishingServiceClient,
): Promise<boolean> {
  const row = await database.prepare(`
    SELECT selection_id AS selectionId, collection_batch_id AS collectionBatchId,
      publishing_platform AS publishingPlatform,
      publish_status AS publishStatus
    FROM product_selections
    WHERE collection_batch_id IS NOT NULL AND publish_status IN ('collecting', 'publishing')
    ORDER BY updated_at, selection_id LIMIT 1
  `).get() as {
    selectionId: string;
    collectionBatchId: string;
    publishingPlatform: string | null;
    publishStatus: string;
  } | undefined;
  if (!row) return false;
  const batch = await collectionService.getBatch(row.collectionBatchId);
  if (!batch) {
    await setPublishFailure(database, row.selectionId, "Collection batch no longer exists.", "collection_failed", now);
    return true;
  }
  const item = batch.items[0];
  if (batch.status === "queued" || batch.status === "collecting" || item?.status === "queued" || item?.status === "collecting") {
    return false;
  }
  if (batch.status === "needs_login" || batch.status === "interrupted") {
    return false;
  }
  const collected = item?.status === "succeeded" || item?.status === "duplicate";
  if (!collected || !["succeeded", "completed_with_errors"].includes(batch.status) || !item.sourceProductId) {
    await setPublishFailure(database, row.selectionId, item?.errorDetail ?? "Collection failed.", "collection_failed", now);
    return true;
  }
  if (!row.publishingPlatform) {
    await setPublishFailure(database, row.selectionId, "No target platform is configured.", "publishing_failed", now);
    return true;
  }
  await database.prepare(`
    UPDATE product_selections
    SET publish_status = 'publishing', source_product_id = ?, updated_at = ?
    WHERE selection_id = ?
  `).run(item.sourceProductId, now.toISOString(), row.selectionId);
  try {
    const result = await publishingService.claimPublishingDraft(
      item.sourceProductId,
      row.publishingPlatform,
      `product-selection-publish:${row.selectionId}`,
    );
    const draft = result.items[0];
    if (!draft?.draftId) {
      await setPublishFailure(database, row.selectionId, "Publishing service did not return a publishing draft.", "publishing_failed", now, result);
      return true;
    }
    await database.prepare(`
      UPDATE product_selections
      SET publish_status = 'draft_created', publishing_draft_id = ?, publishing_result_json = ?, publish_error_detail = NULL,
        updated_at = ?
      WHERE selection_id = ?
  `).run(draft.draftId, JSON.stringify(result.items), now.toISOString(), row.selectionId);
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

export async function deleteProductSelections(database: DatabaseSync, selectionIds: string[]): Promise<{ deleted: number; selectionIds: string[] }> {
  const ids = [...new Set(selectionIds.map((id) => id.trim()).filter(Boolean))];
  if (!ids.length || ids.length > 100) throw new SelectionRequestError("invalid_request", "Select between one and 100 product selections.", 400);
  const placeholders = ids.map(() => "?").join(", ");
  const result = await database.prepare(`DELETE FROM product_selections WHERE selection_id IN (${placeholders})`).run(...ids);
  return { deleted: Number(result.changes), selectionIds: ids };
}

async function readBatch(client: CollectionServiceClient | undefined, batchId: string | null) {
  return client && batchId ? client.getBatch(batchId) : undefined;
}

function readSelectionRow(database: DatabaseSync, selectionId: string) {
  return database.prepare(`
    SELECT selection_id AS selectionId, category, product_code AS productCode,
      supplier_product_url AS supplierProductUrl, supplier_price_cny AS supplierPriceCny,
      shipping_cost_cny AS shippingCostCny, weight_kg AS weightKg,
      competitor_product_url AS competitorProductUrl, competitor_price_usd AS competitorPriceUsd,
      backup_supplier_product_urls_json AS backupSupplierProductUrlsJson,
      pricing_quote_usd AS pricingQuoteUsd, pricing_discount_rate AS pricingDiscountRate,
      parameters_json AS parametersJson, calculations_json AS calculationsJson,
      recommendation_json AS recommendationJson, decision, collection_batch_id AS collectionBatchId,
      forwarder_id AS forwarderId,
      publish_status AS publishStatus, publishing_store_id AS publishingStoreId,
      publishing_store_ids_json AS publishingStoreIdsJson, publishing_platform AS publishingPlatform,
      publishing_draft_id AS publishingDraftId,
      source_product_id AS sourceProductId, publishing_result_json AS publishingResultJson,
      publish_error_detail AS publishErrorDetail,
      created_at AS createdAt, updated_at AS updatedAt
    FROM product_selections WHERE selection_id = ?
  `).get(selectionId) as unknown as ProductSelectionRow | undefined;
}

function mapRow(row: ProductSelectionRow, directory: ForwarderDirectory, batch?: CollectionBatch) {
  const item = batch?.items[0];
  const evaluation = {
    input: {
      category: row.category,
      productCode: row.productCode,
      supplierProductUrl: row.supplierProductUrl,
      supplierPriceCny: row.supplierPriceCny,
      shippingCostCny: row.shippingCostCny,
      weightKg: row.weightKg,
      competitorProductUrl: row.competitorProductUrl,
      competitorPriceUsd: row.competitorPriceUsd,
    },
    parameters: JSON.parse(row.parametersJson) as ProductSelectionEvaluation["parameters"],
    calculations: JSON.parse(row.calculationsJson) as ProductSelectionEvaluation["calculations"],
    recommendation: JSON.parse(row.recommendationJson) as ProductSelectionEvaluation["recommendation"],
  };
  return {
    selectionId: row.selectionId,
    ...evaluation,
    forwarderId: row.forwarderId,
    forwarder: toForwarderSummary(resolveEffectiveForwarder(directory, row.forwarderId)),
    forwarderComparison: buildForwarderComparison(row, directory),
    marketingPricing: row.pricingQuoteUsd !== null && row.pricingDiscountRate !== null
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
    throw new SelectionRequestError("invalid_request", "Choose a target platform before creating a publishing draft.", 400);
  }
  return normalized;
}

function selectedPublishingStoreIds(row: { publishingStoreId: string | null; publishingStoreIdsJson: string | null }): string[] {
  if (row.publishingStoreIdsJson) {
    try {
      const parsed = JSON.parse(row.publishingStoreIdsJson) as unknown;
      if (Array.isArray(parsed)) return parsed.filter((storeId): storeId is string => typeof storeId === "string" && Boolean(storeId));
    } catch { /* Legacy rows fall back to their single target store. */ }
  }
  return row.publishingStoreId ? [row.publishingStoreId] : [];
}

function selectedBackupSupplierProductUrls(row: { backupSupplierProductUrlsJson: string | null }): string[] {
  if (!row.backupSupplierProductUrlsJson) return [];
  try {
    const parsed = JSON.parse(row.backupSupplierProductUrlsJson) as unknown;
    if (Array.isArray(parsed)) return parsed.filter((url): url is string => typeof url === "string" && Boolean(url));
  } catch { /* Legacy rows without backup links fall back to an empty list. */ }
  return [];
}

function toForwarderSummary(forwarder: ForwarderRecord | null | undefined): ProductSelectionForwarder {
  return {
    forwarderId: forwarder?.forwarderId ?? defaultForwarder.forwarderId,
    name: forwarder?.name ?? defaultForwarder.name,
    isPrimary: forwarder?.isPrimary ?? true,
  };
}

function effectiveForwarder(database: DatabaseSync, forwarderId: string | null): ForwarderRecord | null {
  return resolveEffectiveForwarder(readForwarderDirectory(database), forwarderId);
}

/**
 * 请求里的货代 ID：未提供保持原值；空值改回跟随主货代；显式指定必须是启用的货代。
 */
function nextForwarderId(
  database: DatabaseSync,
  values: Record<string, unknown>,
  currentForwarderId: string | null,
): string | null {
  if (!Object.hasOwn(values, "forwarderId")) return currentForwarderId;
  const raw = values.forwarderId;
  const forwarderId = typeof raw === "string" ? raw.trim() : "";
  if (!forwarderId) return null;
  const forwarder = readForwarderDirectory(database).items.find((item) => item.forwarderId === forwarderId);
  if (!forwarder?.enabled) {
    throw new SelectionRequestError("invalid_request", "Choose an enabled forwarder.", 400);
  }
  return forwarderId;
}

function buildForwarderComparison(row: ProductSelectionRow, directory: ForwarderDirectory): ForwarderComparisonEntry[] {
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
  database: DatabaseSync,
  selectionId: string,
  detail: string,
  _code: "collection_failed" | "publishing_failed",
  now: Date,
  result?: unknown,
) {
  await database.prepare(`
    UPDATE product_selections
    SET publish_status = 'failed', publish_error_detail = ?, publishing_result_json = ?, updated_at = ?
    WHERE selection_id = ?
  `).run(detail, result ? JSON.stringify(result) : null, now.toISOString(), selectionId);
}

function parseInput(body: unknown): ProductSelectionInput {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new SelectionRequestError("invalid_request", "Provide product selection inputs.", 400);
  const input = body as Record<string, unknown>;
  if (input.category !== "women_apparel" && input.category !== "women_shoes") throw new SelectionRequestError("invalid_request", "Choose women apparel or women shoes.", 400);
  const supplierProduct = optionalPlatformUrl(input.supplierProductUrl, "1688", "supplier");
  const competitorProduct = optionalPlatformUrl(input.competitorProductUrl, "shein", "competitor");
  const explicitProductCode = typeof input.productCode === "string" ? input.productCode.trim() : "";
  const productCode = explicitProductCode || supplierProduct.productId || "";
  return {
    category: input.category,
    productCode,
    supplierProductUrl: supplierProduct.canonicalUrl,
    supplierPriceCny: positiveNumber(input.supplierPriceCny, "supplier price"),
    shippingCostCny: nonNegativeNumber(input.shippingCostCny ?? 0, "shipping cost"),
    weightKg: positiveNumber(input.weightKg, "weight"),
    competitorProductUrl: competitorProduct.canonicalUrl,
    competitorPriceUsd: positiveNumber(input.competitorPriceUsd, "competitor price"),
  };
}

function optionalPlatformUrl(value: unknown, platform: "1688" | "shein", label: string): { canonicalUrl: string; productId?: string } {
  const url = typeof value === "string" ? value.trim() : "";
  if (!url) return { canonicalUrl: "" };
  const normalized = normalizeSourceUrl(url, "detail");
  if (normalized?.platform !== platform) throw new SelectionRequestError("invalid_request", `Provide a supported ${platform} product detail URL for the ${label}.`, 400);
  return normalized;
}

function requireSelectionLinks(input: ProductSelectionInput): void {
  if (!input.supplierProductUrl) {
    throw new SelectionRequestError("invalid_request", "Provide a 1688 supplier product URL before saving.", 400);
  }
  if (!input.productCode) {
    throw new SelectionRequestError("invalid_request", "Provide a product code when the 1688 product ID cannot be read from the URL.", 400);
  }
}

function positiveNumber(value: unknown, label: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new SelectionRequestError("invalid_request", `Provide a positive ${label}.`, 400);
  return parsed;
}

function nonNegativeNumber(value: unknown, label: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) throw new SelectionRequestError("invalid_request", `Provide a non-negative ${label}.`, 400);
  return parsed;
}

function rate(value: unknown, label: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1) {
    throw new SelectionRequestError("invalid_request", `Provide a ${label} greater than 0 and no greater than 1.`, 400);
  }
  return parsed;
}

function round(value: number): number { return Math.round((value + Number.EPSILON) * 1_000_000) / 1_000_000; }
function sha256(value: string): string { return createHash("sha256").update(value).digest("hex"); }
function escapeLike(value: string): string { return value.replace(/[\\%_]/g, "\\$&"); }
