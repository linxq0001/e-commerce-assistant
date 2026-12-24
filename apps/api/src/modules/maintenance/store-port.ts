import { MaintenanceRequestError } from "./errors.js";
import type {
  Cn46BackfillPlan,
  MaintenanceStore,
  MaintenanceStorePort,
  MaintenanceSubmissionResult,
  OnlineProductList,
  OnlineProductSnapshot,
  OnlineProductSummary,
} from "./types.js";

export interface StoreHttpConnection {
  baseUrl: string;
  token: string;
  openApiBaseUrl?: string;
  internalToken?: string;
}

export function createHttpMaintenanceStorePort(
  connection: StoreHttpConnection,
): MaintenanceStorePort {
  const baseUrl = (connection.openApiBaseUrl?.trim() || connection.baseUrl).replace(/\/$/, "");
  const internalHeaders: Record<string, string> = connection.internalToken
    ? { "x-internal-token": connection.internalToken }
    : {};

  const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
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
      });
    } catch {
      throw new MaintenanceRequestError(
        "store_service_unavailable",
        "暂时无法连接店铺服务。",
        503,
        true,
      );
    }
    if (!response.ok) {
      const body = (await response.json().catch(() => undefined)) as
        | { detail?: unknown; code?: unknown; retryable?: unknown }
        | undefined;
      throw new MaintenanceRequestError(
        typeof body?.code === "string" ? body.code : "store_service_error",
        typeof body?.detail === "string" ? body.detail : `店铺服务返回 ${response.status}。`,
        response.status,
        (body?.retryable === true && body.code !== "browser_action_unavailable")
          || response.status >= 500,
      );
    }
    return (await response.json()) as T;
  };

  return {
    async listStores() {
      const body = await call<{
        items: Array<
          MaintenanceStore & {
            browserBindings?: { ziniao?: { externalStoreName?: unknown } };
            openApiReady?: unknown;
          }
        >;
      }>("/v1/stores");
      return body.items.map((store) => {
        const ziniao = store.browserBindings?.ziniao;
        const externalStoreName =
          typeof ziniao?.externalStoreName === "string"
            ? ziniao.externalStoreName.trim()
            : "";
        return {
          storeId: store.storeId,
          name: store.name,
          platform: store.platform,
          ...(ziniao ? { browserProvider: "ziniao" as const } : {}),
          ...(store.openApiReady === true ? { openApiReady: true } : {}),
          ...(externalStoreName ? { browserStoreName: externalStoreName } : {}),
          ...(store.connectionStatus ? { connectionStatus: store.connectionStatus } : {}),
        };
      });
    },
    listOnlineProducts(storeId) {
      return call<OnlineProductList>(
        `/v1/stores/${encodeURIComponent(storeId)}/maintenance/online-products`,
        { method: "POST" },
      );
    },
    readOnlineProduct(storeId, product: OnlineProductSummary) {
      return call<OnlineProductSnapshot>(
        `/v1/stores/${encodeURIComponent(storeId)}/maintenance/online-products/${encodeURIComponent(product.spu)}`,
        {
          method: "POST",
          body: JSON.stringify({ itemCode: product.itemCode }),
        },
      );
    },
    submitCn46Backfill(storeId, plan: Cn46BackfillPlan) {
      return call<MaintenanceSubmissionResult>(
        `/v1/stores/${encodeURIComponent(storeId)}/maintenance/online-products/${encodeURIComponent(plan.spu)}/cn46`,
        {
          method: "POST",
          body: JSON.stringify(plan),
        },
      );
    },
  };
}
