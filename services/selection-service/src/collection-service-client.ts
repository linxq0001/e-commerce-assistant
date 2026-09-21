import { SelectionRequestError } from "./selection-errors.js";

export interface CollectionBatch {
  batchId: string;
  status: string;
  items: Array<{
    status?: string;
    sourceProductId?: string | null;
    errorDetail?: string | null;
  }>;
}

export interface CollectionServiceClient {
  createBatch(urls: string[], idempotencyKey: string): Promise<{ batchId: string }>;
  getBatch(batchId: string): Promise<CollectionBatch | undefined>;
}

export interface PublishingClaimResult {
  items: Array<{
    sourceProductId: string;
    platform: string;
    platformProductId: string;
    draftId: string;
    existing: boolean;
  }>;
}

export interface PublishingServiceClient {
  claimPublishingDraft(
    sourceProductId: string,
    platform: string,
    idempotencyKey: string,
  ): Promise<PublishingClaimResult>;
}

export interface PublishingServiceConnection {
  baseUrl: string;
  token: string;
}

export interface CollectionServiceConnection {
  baseUrl: string;
  token: string;
}

export function createCollectionServiceClient(
  connection: CollectionServiceConnection,
): CollectionServiceClient {
  const baseUrl = connection.baseUrl.replace(/\/$/, "");
  const request = async (path: string, init: RequestInit = {}) => {
    try {
      return await fetch(`${baseUrl}${path}`, {
        ...init,
        headers: {
          authorization: `Bearer ${connection.token}`,
          ...init.headers,
        },
        cache: "no-store",
      });
    } catch {
      throw new SelectionRequestError(
        "collection_service_unavailable",
        "The configured collection service could not be reached.",
        409,
      );
    }
  };

  return {
    async createBatch(urls, idempotencyKey) {
      const response = await request("/v1/collection-batches", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": idempotencyKey,
        },
        body: JSON.stringify({ urls }),
      });
      if (!response.ok) {
        throw new SelectionRequestError(
          "collection_service_unavailable",
          "The collection service could not create the collection batch.",
          409,
        );
      }
      const body = await response.json() as { batchId?: unknown };
      if (typeof body.batchId !== "string" || !body.batchId) {
        throw new SelectionRequestError(
          "collection_service_unavailable",
          "The collection service returned an invalid batch.",
          409,
        );
      }
      return { batchId: body.batchId };
    },

    async getBatch(batchId) {
      const response = await request(`/v1/collection-batches/${encodeURIComponent(batchId)}`);
      if (response.status === 404) return undefined;
      if (!response.ok) {
        throw new SelectionRequestError(
          "collection_service_unavailable",
          "The collection service could not read the collection batch.",
          409,
        );
      }
      return await response.json() as CollectionBatch;
    },
  };
}

export function createPublishingServiceClient(
  connection: PublishingServiceConnection,
): PublishingServiceClient {
  const baseUrl = connection.baseUrl.replace(/\/$/, "");
  const request = async (path: string, init: RequestInit = {}) => {
    try {
      return await fetch(`${baseUrl}${path}`, {
        ...init,
        headers: {
          authorization: `Bearer ${connection.token}`,
          ...init.headers,
        },
        cache: "no-store",
      });
    } catch {
      throw new SelectionRequestError(
        "publishing_service_unavailable",
        "The configured publishing service could not be reached.",
        409,
      );
    }
  };

  return {
    async claimPublishingDraft(sourceProductId, platform, idempotencyKey) {
      const response = await request("/v1/platform-drafts/claims", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": idempotencyKey,
        },
        body: JSON.stringify({ sourceProductIds: [sourceProductId], platform }),
      });
      if (!response.ok) {
        throw new SelectionRequestError(
          "publishing_service_unavailable",
          "The publishing service could not accept the collected product.",
          409,
        );
      }
      return await response.json() as PublishingClaimResult;
    },
  };
}
