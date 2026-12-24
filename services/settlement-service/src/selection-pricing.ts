export interface SelectionPricing {
  /** 选品记录 ID，用于让页面按需触发采集。 */
  selectionId: string;
  productCode: string;
  /** 选品记录对应的采集商品，用来取商品图；没有采集结果时为空。 */
  sourceProductId: string;
  category: string;
  decision: string;
  supplierPriceCny: number;
  shippingCostCny: number;
  weightKg: number;
}

export interface SelectionPricingSource {
  listSelectionPricing: () => Promise<SelectionPricing[]>;
}

export interface SelectionPricingConnection {
  baseUrl: string;
  token: string;
}

/** 选品服务单页上限是 200；这里按页取全量，并给出上限避免失控翻页。 */
const pageSize = 200;
const maximumPages = 25;

export function createSelectionPricingClient(connection: SelectionPricingConnection): SelectionPricingSource {
  return {
    async listSelectionPricing(): Promise<SelectionPricing[]> {
      const items: SelectionPricing[] = [];
      const signal = AbortSignal.timeout(20_000);
      const baseUrl = connection.baseUrl.replace(/\/$/, "");
      for (let page = 0; page < maximumPages; page += 1) {
        const params = new URLSearchParams({ limit: String(pageSize), offset: String(page * pageSize) });
        const response = await fetch(`${baseUrl}/v1/product-selections?${params}`, {
          headers: { authorization: `Bearer ${connection.token}` },
          signal,
        });
        if (!response.ok) throw new Error(`Selection service responded with ${response.status}.`);
        const body = await response.json() as { items?: unknown };
        const pageItems = Array.isArray(body.items) ? body.items : [];
        for (const item of pageItems) {
          const pricing = readSelectionPricing(item);
          if (pricing) items.push(pricing);
        }
        if (pageItems.length < pageSize) break;
      }
      return items;
    },
  };
}

function readSelectionPricing(value: unknown): SelectionPricing | undefined {
  if (!value || typeof value !== "object") return undefined;
  const item = value as { selectionId?: unknown; decision?: unknown; input?: unknown; collection?: unknown };
  const input = item.input;
  if (!input || typeof input !== "object") return undefined;
  const fields = input as Record<string, unknown>;
  const collection = item.collection && typeof item.collection === "object"
    ? item.collection as Record<string, unknown>
    : {};
  const productCode = typeof fields.productCode === "string" ? fields.productCode : "";
  if (!productCode) return undefined;
  return {
    selectionId: typeof item.selectionId === "string" ? item.selectionId : "",
    productCode,
    sourceProductId: typeof collection.sourceProductId === "string" ? collection.sourceProductId : "",
    category: typeof fields.category === "string" ? fields.category : "",
    decision: typeof item.decision === "string" ? item.decision : "",
    supplierPriceCny: finite(fields.supplierPriceCny),
    shippingCostCny: finite(fields.shippingCostCny),
    weightKg: finite(fields.weightKg),
  };
}

function finite(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
