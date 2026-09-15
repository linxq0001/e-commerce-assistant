import { PublishingRequestError } from "./target-store.js";

export interface StoreServiceConnection {
  baseUrl: string;
  token: string;
}

export interface StoreServiceClient {
  createStore(body: unknown, idempotencyKey: string, storeId: string): Promise<{ storeId: string; idempotent: boolean }>;
  deleteStore(storeId: string): Promise<void>;
  setConnectionStatus(storeId: string, status: string): Promise<void>;
}

export function createStoreServiceClient(connection: StoreServiceConnection): StoreServiceClient {
  const request = async (path: string, init: RequestInit = {}) => {
    try {
      return await fetch(`${connection.baseUrl.replace(/\/$/, "")}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${connection.token}`, ...init.headers },
      });
    } catch {
      throw new PublishingRequestError("store_service_unavailable", "The store service could not be reached.", 409);
    }
  };
  return {
    async createStore(body, idempotencyKey, storeId) {
      const response = await request("/v1/stores", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
        body: JSON.stringify({ ...(body as Record<string, unknown>), storeId }),
      });
      if (!response.ok) throw new PublishingRequestError("store_service_rejected", "The store service rejected this store.", response.status === 409 ? 409 : 422);
      return await response.json() as { storeId: string; idempotent: boolean };
    },
    async deleteStore(storeId) {
      const response = await request(`/v1/stores/${encodeURIComponent(storeId)}`, { method: "DELETE" });
      if (response.status === 404) return;
      if (!response.ok) throw new PublishingRequestError("store_service_rejected", "The store service could not delete this store.", 409);
    },
    async setConnectionStatus(storeId, status) {
      const response = await request(`/v1/stores/${encodeURIComponent(storeId)}/connection-status`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status }),
      });
      // A legacy store that never reached the store service has nothing to update.
      if (response.status === 404) return;
      if (!response.ok) {
        throw new PublishingRequestError(
          "store_service_rejected",
          "The store service could not record the connection status.",
          409,
        );
      }
    },
  };
}
