import type { SyncedOrderLine, SyncedReturnCase } from "./settlement-store.js";

export interface SyncedStore {
  storeId: string;
  storeName: string;
  connectionStatus: string;
  connectionRecoveryActive?: boolean;
}

export interface CommercePage<T> {
  items: T[];
  nextCursor?: string;
}

export interface StoreCommerceSource {
  listStores(): Promise<SyncedStore[]>;
  readOrders(storeId: string, query: { from: string; to: string; cursor?: string }): Promise<CommercePage<SyncedOrderLine>>;
  readReturns(storeId: string, query: { from: string; to: string; cursor?: string }): Promise<CommercePage<SyncedReturnCase>>;
}

export interface StoreCommerceConnection {
  baseUrl: string;
  token: string;
  openApiBaseUrl?: string;
  internalToken?: string;
}

export class StoreCommerceError extends Error {
  constructor(readonly code: string, message: string, readonly status: number) {
    super(message);
  }
}

export function createStoreCommerceClient(connection: StoreCommerceConnection): StoreCommerceSource {
  const baseUrl = (connection.openApiBaseUrl?.trim() || connection.baseUrl).replace(/\/$/, "");
  const internalHeaders = connection.internalToken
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
      const body = await response.json().catch(() => undefined) as { code?: unknown; detail?: unknown } | undefined;
      throw new StoreCommerceError(
        typeof body?.code === "string" ? body.code : "store_service_rejected",
        typeof body?.detail === "string" ? body.detail : `店铺服务返回 ${response.status}。`,
        response.status,
      );
    }
    return response;
  };
  const read = async <T>(storeId: string, kind: "orders" | "returns", query: {
    from: string; to: string; cursor?: string;
  }): Promise<CommercePage<T>> => {
    const response = await request(`/v1/stores/${encodeURIComponent(storeId)}/commerce/${kind}`, {
      method: "POST",
      body: JSON.stringify(query),
    });
    return await response.json() as CommercePage<T>;
  };
  return {
    async listStores() {
      const response = await request("/v1/stores");
      const body = await response.json() as { items?: Array<Record<string, unknown>> };
      return (body.items ?? []).flatMap((item) =>
        typeof item.storeId === "string" && typeof item.name === "string"
          ? [{
            storeId: item.storeId,
            storeName: item.name,
            connectionStatus: item.openApiReady === true ? "connected" : typeof item.connectionStatus === "string" ? item.connectionStatus : "not_connected",
            connectionRecoveryActive: item.openApiReady !== true && item.connectionRecovery != null,
          }]
          : []);
    },
    async readOrders(storeId, query) {
      const page = await read<Record<string, unknown>>(storeId, "orders", query);
      return {
        ...page,
        items: page.items.map((item) => {
          const spec = string(item.spec);
          return {
            lineId: string(item.lineId),
            sourceRow: 0,
            orderNumber: string(item.orderNumber),
            orderStatus: string(item.orderStatus),
            orderCreatedAt: string(item.orderCreatedAt),
            updatedAt: string(item.updatedAt) || string(item.orderCreatedAt),
            requiredAt: string(item.requiredAt),
            productName: string(item.productName),
            productCode: string(item.productCode),
            spec,
            size: spec.includes("-") ? spec.slice(spec.lastIndexOf("-") + 1).trim() : "",
            sheinSku: string(item.sheinSku),
            skc: string(item.skc),
            productId: string(item.productId),
            trackingNumber: string(item.trackingNumber),
            packageCode: string(item.packageCode),
            currency: string(item.currency),
            expectedIncomeUsd: number(item.expectedIncome),
            consumptionTaxCny: number(item.consumptionTaxCny),
            fulfillmentServiceFeeCny: number(item.fulfillmentServiceFeeCny),
            stockMark: string(item.stockMark),
            state: string(item.state),
            city: string(item.city),
          };
        }),
      };
    },
    readReturns: (storeId, query) => read<SyncedReturnCase>(storeId, "returns", query),
  };
}

function string(value: unknown): string {
  return typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
}

function number(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}
