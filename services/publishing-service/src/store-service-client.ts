import { PublishingRequestError } from "./target-store.js";
import type { FirstListingAction, FirstListingObservation, FirstListingTarget } from "@commerce/publishing-contracts";
import type { FirstListingBrowser } from "./first-listing-workflow.js";

export interface StoreServiceConnection {
  baseUrl: string;
  token: string;
  openApiBaseUrl?: string;
  internalToken?: string;
}

export const storeConnectionRecoveryStatuses = [
  "waiting_login",
  "connected",
  "identity_mismatch",
  "needs_attention",
  "proxy_unavailable",
  "cancelled",
] as const;

export type StoreConnectionRecoveryStatus = (typeof storeConnectionRecoveryStatuses)[number];

/** 店铺服务是恢复流程的唯一所有者，这里只缓存它返回的视图。 */
export interface StoreConnectionRecoveryView {
  recoveryId: string;
  storeId: string;
  status: StoreConnectionRecoveryStatus;
  detailCode: string | null;
  attempts: number;
  lastCheckedAt: string | null;
  nextCheckAt: string | null;
  createdAt: string;
  updatedAt: string;
  endedAt: string | null;
  reused?: boolean;
}

export interface StoreConnectionStateView {
  connectionStatus: string;
  openApiReady?: boolean;
  recovery: StoreConnectionRecoveryView | null;
}

/** 发布服务用到的店铺服务能力子集；测试替身只需要实现这些方法。 */
export interface StoreConnectionRecoveryBoundary {
  startConnectionRecovery(storeId: string): Promise<StoreConnectionRecoveryView>;
  readConnectionRecovery(storeId: string): Promise<StoreConnectionStateView | undefined>;
}

export type StorePublishQuotaSnapshot =
  | {
      storeId: string;
      status: "ok";
      isControlled: boolean;
      totalQuota: number | null;
      availableQuota: number | null;
      limitCount?: number | null;
      usedCount: number | null;
      remainingCount?: number | null;
      quotaDate?: string;
      fetchedAt?: string;
      cached?: boolean;
    }
  | { storeId: string; status: "unsupported" }
  | { storeId: string; status: "error"; detail?: string };

export interface StoreServiceClient extends Partial<FirstListingBrowser> {
  verifyFirstListingWarehouse?(storeId: string): Promise<boolean>;
  readPublishQuotas?(storeIds: string[], options?: { refresh?: boolean }): Promise<StorePublishQuotaSnapshot[]>;
  readPublishQuota?(storeId: string, options?: { refresh?: boolean }): Promise<StorePublishQuotaSnapshot | undefined>;
  refreshPublishQuota?(storeId: string): Promise<StorePublishQuotaSnapshot | undefined>;
  consumePublishQuota?(storeId: string): Promise<void>;
  createStore(body: unknown, idempotencyKey: string, storeId: string): Promise<{ storeId: string; idempotent: boolean }>;
  deleteStore(storeId: string): Promise<void>;
  setConnectionStatus(storeId: string, status: string): Promise<void>;
  startConnectionRecovery(storeId: string): Promise<StoreConnectionRecoveryView>;
  readConnectionRecovery(storeId: string): Promise<StoreConnectionStateView | undefined>;
}

/** 外部状态读取都有明确超时：挂起的店铺服务不能把发布 worker 拖住。 */
const stateReadTimeoutMs = Number(process.env.STORE_SERVICE_STATE_TIMEOUT_MS ?? 8_000);
const recoveryStartTimeoutMs = Number(process.env.STORE_SERVICE_START_TIMEOUT_MS ?? 15_000);

export function createStoreServiceClient(connection: StoreServiceConnection): StoreServiceClient {
  const localBaseUrl = connection.baseUrl.replace(/\/$/, "");
  const openApiBaseUrl = connection.openApiBaseUrl?.trim().replace(/\/$/, "") || localBaseUrl;
  const internalHeaders = connection.internalToken
    ? { "x-internal-token": connection.internalToken }
    : {};
  const request = async (
    path: string,
    init: RequestInit = {},
    target: "local" | "openapi" | "hybrid" = "local",
  ) => {
    const call = async (base: string) => fetch(`${base}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${connection.token}`,
        ...internalHeaders,
        ...init.headers,
      },
    });
    try {
      if (target === "local") {
        return await call(localBaseUrl);
      }
      if (target === "openapi") {
        return await call(openApiBaseUrl);
      }
      const primary = await call(openApiBaseUrl);
      if (primary.status === 501 && openApiBaseUrl !== localBaseUrl) {
        return await call(localBaseUrl);
      }
      return primary;
    } catch (error) {
      if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
        throw new PublishingRequestError("store_service_timeout", "The store service request timed out.", 409);
      }
      throw new PublishingRequestError("store_service_unavailable", "The store service could not be reached.", 409);
    }
  };
  const throwStoreProblem = async (
    response: Response,
    fallbackCode: string,
    fallbackMessage: string,
    fallbackStatus: 400 | 404 | 409 | 422,
  ): Promise<never> => {
    let code = fallbackCode;
    let detail = fallbackMessage;
    try {
      const body = await response.json() as { code?: unknown; detail?: unknown };
      if (typeof body.code === "string" && body.code) code = body.code;
      if (typeof body.detail === "string" && body.detail) detail = body.detail;
    } catch {
      // 店铺服务未返回标准 Problem JSON 时回退到预设稳定错误码。
    }
    const status: 400 | 404 | 409 | 422 = response.status === 400 || response.status === 404
      || response.status === 409 || response.status === 422
      ? response.status
      : fallbackStatus;
    throw new PublishingRequestError(code, detail, status);
  };
  const firstListing = async (storeId: string, target: FirstListingTarget, action?: FirstListingAction, quoteCents?: number) => {
    const response = await request(`/v1/stores/${encodeURIComponent(storeId)}/first-listing`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(120_000),
      body: JSON.stringify({ target, action, quoteCents }),
    }, "hybrid");
    if (!response.ok) await throwStoreProblem(response, "first_listing_browser_unavailable", "未能读取 SHEIN 首次上架页面。", 409);
    return response.json();
  };
  return {
    async verifyFirstListingWarehouse(storeId) {
      const response = await request(`/v1/stores/${encodeURIComponent(storeId)}/first-listing/warehouse`, {
        method: "POST", signal: AbortSignal.timeout(30_000),
      }, "hybrid");
      if (!response.ok) await throwStoreProblem(response, "first_listing_warehouse_unverified", "未能验证店铺的 JFK 仓库。", 409);
      return (await response.json() as { exists?: boolean }).exists === true;
    },
    async readPublishQuotas(storeIds, options = {}) {
      if (!storeIds.length) return [];
      const params = new URLSearchParams(storeIds.map((id): [string, string] => ["storeId", id]));
      if (options.refresh) params.set("refresh", "1");
      const response = await request(`/v1/stores/publish-quotas?${params.toString()}`, {
        method: "GET",
        signal: AbortSignal.timeout(stateReadTimeoutMs),
      }, "openapi");
      if (!response.ok) return [];
      const body = await response.json().catch(() => ({})) as { items?: unknown };
      return Array.isArray(body.items) ? body.items as StorePublishQuotaSnapshot[] : [];
    },
    async readPublishQuota(storeId, options = {}) {
      const params = new URLSearchParams({ storeId });
      if (options.refresh) params.set("refresh", "1");
      const response = await request(`/v1/stores/publish-quotas?${params.toString()}`, {
        method: "GET",
        signal: AbortSignal.timeout(stateReadTimeoutMs),
      }, "openapi");
      if (!response.ok) return undefined;
      const body = await response.json().catch(() => ({})) as { items?: unknown };
      if (!Array.isArray(body.items)) return undefined;
      return (body.items as StorePublishQuotaSnapshot[]).find((item) => item.storeId === storeId);
    },
    async refreshPublishQuota(storeId) {
      const response = await request(`/v1/stores/${encodeURIComponent(storeId)}/publish-quota/refresh`, {
        method: "POST",
        signal: AbortSignal.timeout(stateReadTimeoutMs),
      }, "openapi");
      if (!response.ok) return undefined;
      return await response.json().catch(() => undefined) as StorePublishQuotaSnapshot | undefined;
    },
    async consumePublishQuota(storeId) {
      await request(`/v1/stores/${encodeURIComponent(storeId)}/publish-quota/consume`, {
        method: "POST",
        signal: AbortSignal.timeout(stateReadTimeoutMs),
      }, "openapi").catch(() => undefined);
    },
    observeFirstListing: async (storeId, target) => await firstListing(storeId, target) as FirstListingObservation | null,
    applyFirstListing: async (storeId, target, action, quoteCents) => {
      const result = await firstListing(storeId, target, action, quoteCents) as { state?: string };
      return result.state === "submitted" || result.state === "not_applied" ? result.state : "unknown";
    },
    async createStore(body, idempotencyKey, storeId) {
      const response = await request("/v1/stores", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
        body: JSON.stringify({ ...(body as Record<string, unknown>), storeId }),
      }, "openapi");
      if (!response.ok) {
        return await throwStoreProblem(
          response,
          "store_service_rejected",
          "The store service rejected this store.",
          response.status === 409 ? 409 : 422,
        );
      }
      return await response.json() as { storeId: string; idempotent: boolean };
    },
    async deleteStore(storeId) {
      const response = await request(`/v1/stores/${encodeURIComponent(storeId)}`, { method: "DELETE" }, "openapi");
      if (response.status === 404) return;
      if (!response.ok) {
        await throwStoreProblem(
          response,
          "store_service_rejected",
          "The store service could not delete this store.",
          409,
        );
      }
    },
    async setConnectionStatus(storeId, status) {
      const response = await request(`/v1/stores/${encodeURIComponent(storeId)}/connection-status`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status }),
      }, "openapi");
      // A legacy store that never reached the store service has nothing to update.
      if (response.status === 404) return;
      if (!response.ok) {
        await throwStoreProblem(
          response,
          "store_service_rejected",
          "The store service could not record the connection status.",
          409,
        );
      }
    },
    async startConnectionRecovery(storeId) {
      const response = await request(
        `/v1/stores/${encodeURIComponent(storeId)}/connection-recoveries`,
        { method: "POST", signal: AbortSignal.timeout(recoveryStartTimeoutMs) },
      );
      if (!response.ok) {
        return await throwStoreProblem(
          response,
          "store_recovery_rejected",
          "The store service could not start the connection recovery.",
          response.status === 404 ? 404 : 409,
        );
      }
      return await response.json() as StoreConnectionRecoveryView;
    },
    async readConnectionRecovery(storeId) {
      const response = await request(
        `/v1/stores/${encodeURIComponent(storeId)}/connection-recovery`,
        { signal: AbortSignal.timeout(stateReadTimeoutMs) },
      );
      // 店铺在恢复期间被删除时没有可读状态，调用方按不可用退避即可。
      if (response.status === 404) return undefined;
      if (!response.ok) {
        throw new PublishingRequestError(
          "store_service_rejected",
          "The store service could not report the connection recovery state.",
          409,
        );
      }
      return await response.json() as StoreConnectionStateView;
    },
  };
}
