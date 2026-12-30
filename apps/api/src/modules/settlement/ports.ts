import type { OnlineCatalogSnapshot } from "../store/types.js";
import type { SyncedOrderLine, SyncedReturnCase } from "./store.js";

export interface SelectionPricing {
  selectionId: string;
  productCode: string;
  sourceProductId: string;
  category: string;
  decision: string;
  supplierPriceCny: number;
  shippingCostCny: number;
  weightKg: number;
}

export interface SettlementSelectionPricingPort {
  listSelectionPricing: () => Promise<SelectionPricing[]>;
}

export interface SyncedStore {
  storeId: string;
  storeName: string;
  connectionStatus: string;
  connectionRecoveryActive?: boolean;
  openApiReady?: boolean;
  ziniaoExternalStoreId?: string;
  ziniaoExternalStoreName?: string;
}

export interface CommercePage<T> {
  items: T[];
  nextCursor?: string;
}

export interface SettlementStoreCommercePort {
  listStores(): Promise<SyncedStore[]>;
  readOrders(
    storeId: string,
    query: { from: string; to: string; cursor?: string },
  ): Promise<CommercePage<SyncedOrderLine>>;
  readReturns(
    storeId: string,
    query: { from: string; to: string; cursor?: string },
  ): Promise<CommercePage<SyncedReturnCase>>;
  readOnlineProductCatalog?(storeId: string): Promise<OnlineCatalogSnapshot>;
}

export class StoreCommerceError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "StoreCommerceError";
  }
}

const pageSize = 200;
const maximumPages = 25;

export function createHttpSelectionPricingPort(connection: {
  baseUrl: string;
  token: string;
}): SettlementSelectionPricingPort {
  return {
    async listSelectionPricing(): Promise<SelectionPricing[]> {
      const items: SelectionPricing[] = [];
      const signal = AbortSignal.timeout(20_000);
      const baseUrl = connection.baseUrl.replace(/\/$/, "");
      for (let page = 0; page < maximumPages; page += 1) {
        const params = new URLSearchParams({
          limit: String(pageSize),
          offset: String(page * pageSize),
        });
        const response = await fetch(`${baseUrl}/v1/product-selections?${params}`, {
          headers: { authorization: `Bearer ${connection.token}` },
          signal,
        });
        if (!response.ok) {
          throw new Error(`Selection service responded with ${response.status}.`);
        }
        const body = (await response.json()) as { items?: unknown };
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
  const item = value as {
    selectionId?: unknown;
    decision?: unknown;
    input?: unknown;
    collection?: unknown;
  };
  const input = item.input;
  if (!input || typeof input !== "object") return undefined;
  const fields = input as Record<string, unknown>;
  const collection =
    item.collection && typeof item.collection === "object"
      ? (item.collection as Record<string, unknown>)
      : {};
  const productCode = typeof fields.productCode === "string" ? fields.productCode : "";
  if (!productCode) return undefined;
  return {
    selectionId: typeof item.selectionId === "string" ? item.selectionId : "",
    productCode,
    sourceProductId:
      typeof collection.sourceProductId === "string" ? collection.sourceProductId : "",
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

export function createHttpStoreCommercePort(connection: {
  baseUrl: string;
  token: string;
  openApiBaseUrl?: string;
  internalToken?: string;
}): SettlementStoreCommercePort {
  const baseUrl = (connection.openApiBaseUrl?.trim() || connection.baseUrl).replace(/\/$/, "");
  const internalHeaders: Record<string, string> = connection.internalToken
    ? { "x-internal-token": connection.internalToken }
    : {};
  const request = async (path: string, init?: RequestInit) => {
    let response: Response;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        ...init,
        headers: {
          authorization: `Bearer ${connection.token}`,
          ...internalHeaders,
          "content-type": "application/json",
          ...init?.headers,
        },
        signal: init?.signal ?? AbortSignal.timeout(180_000),
      });
    } catch {
      throw new StoreCommerceError("store_service_unavailable", "店铺服务暂时不可用。", 502);
    }
    if (!response.ok) {
      const body = (await response.json().catch(() => undefined)) as
        | { code?: unknown; detail?: unknown }
        | undefined;
      throw new StoreCommerceError(
        typeof body?.code === "string" ? body.code : "store_service_rejected",
        typeof body?.detail === "string" ? body.detail : `店铺服务返回 ${response.status}。`,
        response.status,
      );
    }
    return response;
  };
  const read = async <T>(
    storeId: string,
    kind: "orders" | "returns",
    query: { from: string; to: string; cursor?: string },
  ): Promise<CommercePage<T>> => {
    const response = await request(`/v1/stores/${encodeURIComponent(storeId)}/commerce/${kind}`, {
      method: "POST",
      body: JSON.stringify(query),
    });
    return (await response.json()) as CommercePage<T>;
  };

  return {
    async listStores() {
      const response = await request("/v1/stores");
      const body = (await response.json()) as { items?: Array<Record<string, unknown>> };
      return (body.items ?? []).flatMap((item) =>
        typeof item.storeId === "string" && typeof item.name === "string"
          ? [
              {
                storeId: item.storeId,
                storeName: item.name,
                connectionStatus:
                  item.openApiReady === true
                    ? "connected"
                    : typeof item.connectionStatus === "string"
                      ? item.connectionStatus
                      : "not_connected",
                connectionRecoveryActive:
                  item.openApiReady !== true && item.connectionRecovery != null,
              },
            ]
          : [],
      );
    },
    async readOrders(storeId, query) {
      const page = await read<Record<string, unknown>>(storeId, "orders", query);
      return {
        ...page,
        items: page.items.map((item) => {
          const spec = toStr(item.spec);
          return {
            lineId: toStr(item.lineId),
            sourceRow: 0,
            orderNumber: toStr(item.orderNumber),
            orderStatus: toStr(item.orderStatus),
            orderCreatedAt: toStr(item.orderCreatedAt),
            updatedAt: toStr(item.updatedAt) || toStr(item.orderCreatedAt),
            requiredAt: toStr(item.requiredAt),
            productName: toStr(item.productName),
            productCode: toStr(item.productCode),
            spec,
            size: spec.includes("-") ? spec.slice(spec.lastIndexOf("-") + 1).trim() : "",
            sheinSku: toStr(item.sheinSku),
            skc: toStr(item.skc),
            productId: toStr(item.productId),
            trackingNumber: toStr(item.trackingNumber),
            packageCode: toStr(item.packageCode),
            currency: toStr(item.currency),
            expectedIncomeUsd: toNum(item.expectedIncome),
            consumptionTaxCny: toNum(item.consumptionTaxCny),
            fulfillmentServiceFeeCny: toNum(item.fulfillmentServiceFeeCny),
            fulfillmentFeeUsd:
              item.fulfillmentFeeUsd === null || item.fulfillmentFeeUsd === undefined
                ? null
                : toNum(item.fulfillmentFeeUsd),
            shippingSubsidyUsd:
              item.shippingSubsidyUsd === null || item.shippingSubsidyUsd === undefined
                ? null
                : toNum(item.shippingSubsidyUsd),
            stockMark: toStr(item.stockMark),
            fulfillmentMode: toStr(item.fulfillmentMode),
            signedAt: toStr(item.signedAt),
            productImageUrl: toStr(item.productImageUrl),
            state: toStr(item.state),
            city: toStr(item.city),
          };
        }),
      };
    },
    readReturns: (storeId, query) => read<SyncedReturnCase>(storeId, "returns", query),
  };
}

function toStr(value: unknown): string {
  return typeof value === "string"
    ? value
    : value === undefined || value === null
      ? ""
      : String(value);
}

function toNum(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}
