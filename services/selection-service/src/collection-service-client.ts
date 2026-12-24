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

export type SheinDiscoveryChannel = "keyword" | "new_arrivals" | "promotions" | "bestsellers";

export interface SheinSearchCompetitorItem {
  productId: string;
  goodsSn?: string;
  productRelationId?: string;
  platformCategoryId?: string;
  platformCategoryName?: string;
  canonicalUrl: string;
  title: string;
  priceUsd: number;
  retailPriceUsd?: number;
  discountPercent?: number;
  isPromotion?: boolean;
  priceSuspect?: boolean;
  channel?: SheinDiscoveryChannel;
  reviewCount: number;
  salesCount?: number | null;
  salesText?: string | null;
  listedAt?: string | null;
  mainImageUrl: string;
  imageDhash?: string | null;
  isNewArrival: boolean;
}

export interface AlibabaSupplierMatch {
  productId: string;
  canonicalUrl: string;
  title: string;
  mainImageUrl: string;
  supplierPriceCny: number;
  shippingCostCny: number | null;
  weightKg: number | null;
  packageDimensionsCm?: { length: number; width: number; height: number };
  moq: number | null;
  salesHint: string | null;
  availableSizes: string[];
  coreSizeCoverage: {
    covered: number;
    total: number;
    missingSizes: string[];
  };
  warnings?: string[];
  detailAuthBlocked?: boolean;
  authRecoveryUrl?: string;
}

export interface AlibabaSizeConfig {
  coreSizes?: readonly string[];
  sizePattern?: string;
}

export class CollectionDiscoveryAuthError extends Error {
  constructor(
    readonly platform: "shein" | "1688",
    readonly recoveryUrl: string | null,
    message: string,
  ) {
    super(message);
  }
}

export class CollectionProfileBusyError extends Error {
  constructor(
    readonly platform: "shein" | "1688",
    message: string,
  ) {
    super(message);
  }
}

export class CollectionCompetitorImageUnavailableError extends Error {}

export interface CollectionServiceClient {
  createBatch(urls: string[], idempotencyKey: string, options?: { force?: boolean }): Promise<{ batchId: string }>;
  getBatch(batchId: string): Promise<CollectionBatch | undefined>;
  getBatches?(batchIds: string[]): Promise<CollectionBatch[] | undefined>;
  searchSheinCompetitors?(input: {
    keyword?: string;
    channel?: SheinDiscoveryChannel;
    category?: string;
    categoryUrl?: string;
    promoSlug?: string;
    categoryId?: string;
    sort?: "newest" | "recommend" | "bestselling";
    page?: number;
    limit?: number;
    forceCleanSession?: boolean;
  }): Promise<SheinSearchCompetitorItem[]>;
  search1688ByImage?(input: {
    imageUrl: string;
    limit?: number;
    enrichDetails?: boolean;
    maxDetailEnrich?: number;
    sizeConfig?: AlibabaSizeConfig;
    bypassCache?: boolean;
  }): Promise<AlibabaSupplierMatch[]>;
  enrich1688Suppliers?(input: {
    candidates: AlibabaSupplierMatch[];
    sizeConfig?: AlibabaSizeConfig;
    bypassCache?: boolean;
  }): Promise<{ items: AlibabaSupplierMatch[]; warnings: string[] }>;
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
  batchLookupBaseUrl?: string;
}

export function createCollectionServiceClient(
  connection: CollectionServiceConnection,
): CollectionServiceClient {
  const baseUrl = connection.baseUrl.replace(/\/$/, "");
  const request = async (path: string, init: RequestInit = {}, requestBaseUrl = baseUrl) => {
    try {
      return await fetch(`${requestBaseUrl}${path}`, {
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

  const readErrorDetail = async (response: Response, fallback: string): Promise<string> => {
    const body = await response.json().catch(() => null) as { detail?: unknown; message?: unknown } | null;
    if (typeof body?.detail === "string" && body.detail.trim()) return body.detail.trim();
    if (typeof body?.message === "string" && body.message.trim()) return body.message.trim();
    return fallback;
  };

  return {
    async createBatch(urls, idempotencyKey, options) {
      const response = await request("/v1/collection-batches", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": idempotencyKey,
        },
        body: JSON.stringify(options?.force ? { urls, force: true } : { urls }),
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

    async getBatches(batchIds) {
      const response = await request("/v1/collection-batches/lookup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ batchIds }),
      }, connection.batchLookupBaseUrl?.replace(/\/$/, "") || baseUrl);
      if (response.status === 404 || response.status === 405) return undefined;
      if (!response.ok) throw new SelectionRequestError("collection_service_unavailable", "The collection service could not read collection batches.", 409);
      const body = await response.json() as { items?: CollectionBatch[] };
      if (!Array.isArray(body.items)) throw new SelectionRequestError("collection_service_unavailable", "The collection service returned invalid batches.", 409);
      return body.items;
    },

    async searchSheinCompetitors(input) {
      const response = await request("/v1/discovery/shein/search", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      if (response.status === 409) {
        const body = await response.json().catch(() => null) as {
          code?: unknown; platform?: unknown; recoveryUrl?: unknown; detail?: unknown;
        } | null;
        if (body?.code === "source_auth_required") {
          throw new CollectionDiscoveryAuthError(
            "shein",
            typeof body.recoveryUrl === "string" ? body.recoveryUrl : null,
            typeof body.detail === "string" ? body.detail : "The shein collection connection needs login.",
          );
        }
        if (body?.code === "source_profile_busy") {
          throw new CollectionProfileBusyError(
            "shein",
            typeof body.detail === "string" ? body.detail : "The shein collection profile is currently in use.",
          );
        }
        throw new SelectionRequestError(
          "collection_discovery_conflict",
          typeof body?.detail === "string" ? body.detail : "SHEIN search discovery could not run.",
          409,
        );
      }
      if (!response.ok) {
        throw new SelectionRequestError(
          "collection_service_unavailable",
          await readErrorDetail(response, "The collection service failed during SHEIN search discovery."),
          409,
        );
      }
      const body = await response.json() as { items?: SheinSearchCompetitorItem[] };
      return Array.isArray(body.items) ? body.items : [];
    },

    async search1688ByImage(input) {
      const response = await request("/v1/discovery/1688/image-search", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      if (response.status === 409) {
        const body = await response.json().catch(() => null) as {
          code?: unknown; platform?: unknown; recoveryUrl?: unknown; detail?: unknown;
        } | null;
        if (body?.code === "source_auth_required") {
          throw new CollectionDiscoveryAuthError(
            "1688",
            typeof body.recoveryUrl === "string" ? body.recoveryUrl : null,
            typeof body.detail === "string" ? body.detail : "The 1688 collection connection needs login.",
          );
        }
        if (body?.code === "source_profile_busy") {
          throw new CollectionProfileBusyError(
            "1688",
            typeof body.detail === "string" ? body.detail : "The 1688 collection profile is currently in use.",
          );
        }
        throw new SelectionRequestError(
          "collection_discovery_conflict",
          typeof body?.detail === "string" ? body.detail : "1688 image search discovery could not run.",
          409,
        );
      }
      if (response.status === 422) {
        const detail = await response.clone().json().catch(() => null) as { code?: string; detail?: string } | null;
        if (detail?.code === "competitor_image_unavailable") {
          throw new CollectionCompetitorImageUnavailableError(detail.detail ?? "竞品图片无法下载。");
        }
      }
      if (!response.ok) {
        throw new SelectionRequestError(
          "collection_service_unavailable",
          await readErrorDetail(response, "The collection service failed during 1688 image search discovery."),
          409,
        );
      }
      const body = await response.json() as { items?: AlibabaSupplierMatch[] };
      return Array.isArray(body.items) ? body.items : [];
    },

    async enrich1688Suppliers(input) {
      const response = await request("/v1/discovery/1688/enrich-details", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      if (response.status === 409) {
        const body = await response.json().catch(() => null) as {
          code?: unknown; platform?: unknown; recoveryUrl?: unknown; detail?: unknown;
        } | null;
        if (body?.code === "source_auth_required") {
          throw new CollectionDiscoveryAuthError(
            "1688",
            typeof body.recoveryUrl === "string" ? body.recoveryUrl : null,
            typeof body.detail === "string" ? body.detail : "The 1688 collection connection needs login.",
          );
        }
        if (body?.code === "source_profile_busy") {
          throw new CollectionProfileBusyError(
            "1688",
            typeof body.detail === "string" ? body.detail : "The 1688 collection profile is currently in use.",
          );
        }
        throw new SelectionRequestError(
          "collection_discovery_conflict",
          typeof body?.detail === "string" ? body.detail : "1688 detail enrichment could not run.",
          409,
        );
      }
      if (!response.ok) {
        throw new SelectionRequestError(
          "collection_service_unavailable",
          await readErrorDetail(response, "The collection service failed during 1688 detail enrichment."),
          409,
        );
      }
      const body = await response.json() as { items?: AlibabaSupplierMatch[]; warnings?: string[] };
      return {
        items: Array.isArray(body.items) ? body.items : [],
        warnings: Array.isArray(body.warnings) ? body.warnings : [],
      };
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
