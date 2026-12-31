import type { CollectedProduct } from "./collection-service-import.js";
import { dollarsToCents, type FirstListingQuote } from "./first-listing-rules.js";
import { PublishingRequestError } from "./target-store.js";

export interface PublishingSelectionPort {
  readFirstListingQuote(
    draftId: string,
    sourceProductId: string,
    productCode?: string,
  ): Promise<FirstListingQuote | undefined>;
  readSelectionPrefill(product: CollectedProduct): Promise<SelectionPrefill | undefined>;
}

export type SelectionServiceConnection =
  | {
      baseUrl: string;
      token: string;
    }
  | PublishingSelectionPort;

export interface SelectionPrefill {
  selectionId: string;
  weightGrams?: number;
}

interface SelectionListingSource {
  selectionId?: string;
  decision?: string;
  input?: { category?: string; productCode?: string };
  collection?: { sourceProductId?: string };
  forwarder?: { forwarderId?: string };
  pricingPlans?: Array<{
    planId?: string;
    forwarderId?: string;
    name?: string;
    quoteUsd?: number;
    discountRate?: number;
    isCurrent?: boolean;
  }>;
  publishing?: { draftId?: string; sourceProductId?: string; platform?: string };
}

export async function readFirstListingQuote(
  connection: SelectionServiceConnection | undefined,
  draftId: string,
  sourceProductId: string,
  productCode?: string,
): Promise<FirstListingQuote | undefined> {
  const unavailable = new PublishingRequestError(
    "first_listing_selection_unavailable", "无法验证这份草稿的入选记录和当前定价方案。", 409,
  );
  if (!connection) throw unavailable;
  if ("readFirstListingQuote" in connection) {
    return await connection.readFirstListingQuote(draftId, sourceProductId, productCode);
  }
  const lookup = async (filter: Record<string, string>, limit = "2") => {
    const query = new URLSearchParams({ ...filter, limit });
    try {
      const response = await fetch(`${connection.baseUrl.replace(/\/$/, "")}/v1/product-selections?${query}`, {
        headers: { authorization: `Bearer ${connection.token}` },
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) throw unavailable;
      const result = await response.json() as { items?: SelectionListingSource[]; page?: { total?: number } };
      if (!Array.isArray(result.items)) throw unavailable;
      return { items: result.items, total: result.page?.total };
    } catch { throw unavailable; }
  };
  const extractQuote = (selected: SelectionListingSource): FirstListingQuote | undefined => {
    if (!selected.selectionId || selected.decision !== "selected") throw unavailable;
    if (selected.input?.category !== "women_shoes") return undefined;
    const forwarderId = selected.forwarder?.forwarderId;
    const [plan, duplicate] = (selected.pricingPlans ?? []).filter((entry) => entry.isCurrent && entry.forwarderId === forwarderId);
    const quoteCents = dollarsToCents(plan?.quoteUsd);
    if (!forwarderId || !plan?.planId || duplicate || quoteCents === undefined || quoteCents < 2) {
      throw new PublishingRequestError(
        "first_listing_quote_invalid", "入选商品实际使用的货代需要一套有效当前定价方案，美元报价须大于 0.01。", 409,
      );
    }
    const discountRate =
      typeof plan.discountRate === "number"
      && Number.isFinite(plan.discountRate)
      && plan.discountRate > 0
      && plan.discountRate <= 1
        ? plan.discountRate
        : undefined;
    const planName = typeof plan.name === "string" && plan.name.trim() ? plan.name.trim() : undefined;
    return {
      selectionId: selected.selectionId,
      forwarderId,
      planId: plan.planId,
      quoteCents,
      ...(discountRate !== undefined ? { discountRate } : {}),
      ...(planName !== undefined ? { planName } : {}),
    };
  };

  const draftLookup = await lookup({ publishingDraftId: draftId });
  if (draftLookup.items.length > 1 || (draftLookup.items.length === 1 && draftLookup.total !== 1)) {
    throw unavailable;
  }
  const linked = draftLookup.items[0];
  if (linked) {
    if (linked.publishing?.draftId !== draftId || linked.publishing.sourceProductId !== sourceProductId
      || linked.publishing.platform !== "shein-us-marketplace") throw unavailable;
    return extractQuote(linked);
  }
  if (!productCode) return undefined;
  const fallbackLookup = await lookup({ productCode, exactProductCode: productCode, decision: "selected" }, "10");
  const candidates = fallbackLookup.items;
  if (!candidates.length) return undefined;
  if (candidates.length === 1) {
    const item = candidates[0]!;
    if (item.publishing?.draftId || item.publishing?.sourceProductId
      || (item.collection?.sourceProductId && item.collection.sourceProductId !== sourceProductId)
      || item.input?.productCode !== productCode) throw unavailable;
    return extractQuote(item);
  }
  if (candidates.some((item) => item.input?.productCode !== productCode)) throw unavailable;
  const eligible = candidates.filter((item) =>
    !item.publishing?.draftId && !item.publishing?.sourceProductId
    && (!item.collection?.sourceProductId || item.collection.sourceProductId === sourceProductId));
  if (!eligible.length) throw unavailable;
  const bySource = eligible.filter((item) => item.collection?.sourceProductId === sourceProductId);
  if (bySource.length === 1) return extractQuote(bySource[0]!);
  const quotes = eligible.map((item) => extractQuote(item));
  const womenShoesQuotes = quotes.filter((q): q is FirstListingQuote => q !== undefined);
  if (womenShoesQuotes.length === 0) return undefined;
  if (womenShoesQuotes.length !== eligible.length) throw unavailable;
  if (new Set(womenShoesQuotes.map((q) => q.quoteCents)).size !== 1) throw unavailable;
  return womenShoesQuotes[0];
}

interface SelectionListResponse {
  items?: Array<{
    selectionId?: unknown;
    input?: {
      productCode?: unknown;
      supplierProductUrl?: unknown;
      weightKg?: unknown;
    };
    collection?: {
      sourceProductId?: unknown;
    };
    publishing?: {
      sourceProductId?: unknown;
    };
  }>;
}

/**
 * 从选品服务只读查询已录入的商品重量，用于补全采集缺失的包装重量。
 * 选品服务未配置、不可达或无匹配记录时返回 undefined，不阻塞认领流程。
 */
export async function readSelectionPrefill(
  connection: SelectionServiceConnection | undefined,
  product: CollectedProduct,
): Promise<SelectionPrefill | undefined> {
  if (!connection) return undefined;
  if ("readSelectionPrefill" in connection) {
    return await connection.readSelectionPrefill(product);
  }
  const productCode = product.source.productId?.trim();
  if (!productCode) return undefined;
  let response: Response;
  try {
    response = await fetch(
      `${connection.baseUrl.replace(/\/$/, "")}/v1/product-selections?productCode=${encodeURIComponent(productCode)}&limit=20`,
      {
        headers: { authorization: `Bearer ${connection.token}` },
        signal: AbortSignal.timeout(5_000),
      },
    );
  } catch {
    return undefined;
  }
  if (!response.ok) return undefined;
  let payload: SelectionListResponse;
  try {
    payload = await response.json() as SelectionListResponse;
  } catch {
    return undefined;
  }
  const items = Array.isArray(payload.items) ? payload.items : [];
  const matched = items.find((item) =>
    item.collection?.sourceProductId === product.sourceProductId
    || item.publishing?.sourceProductId === product.sourceProductId
    || item.input?.productCode === productCode
    || extractOfferId(item.input?.supplierProductUrl) === productCode);
  if (!matched || typeof matched.selectionId !== "string" || !matched.selectionId) return undefined;

  const weightKg = typeof matched.input?.weightKg === "number" ? matched.input.weightKg : undefined;
  const weightGrams = weightKg !== undefined && Number.isFinite(weightKg) && weightKg > 0
    ? Math.round(weightKg * 1000)
    : undefined;

  if (weightGrams === undefined) return undefined;
  return {
    selectionId: matched.selectionId,
    weightGrams,
  };
}

function extractOfferId(url: unknown): string | undefined {
  if (typeof url !== "string") return undefined;
  return /\/offer\/(\d+)\.html/i.exec(url)?.[1];
}
