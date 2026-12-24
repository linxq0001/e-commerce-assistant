import { isAbsolute } from "node:path";
import { PublishingRequestError } from "./target-store.js";

export interface PublishingCollectionPort {
  readCollectedProduct(sourceProductId: string): Promise<CollectedProduct | undefined>;
  readCollectedAssetBytes(sourceProductId: string, resourceRef: string): Promise<Uint8Array | undefined>;
}

export type CollectionServiceConnection =
  | {
      baseUrl: string;
      token: string;
    }
  | PublishingCollectionPort;

export interface CollectedProduct {
  sourceProductId: string;
  archived: boolean;
  source: { platform: string; productId: string; canonicalUrl: string };
  title: { language: string; text: string };
  sourceCategory?: { id?: string | null; name: string; path: string[] };
  attributes?: Array<{
    attributeId?: string | null;
    name: string;
    valueId?: string | null;
    value: string;
  }>;
  package?: {
    weightGrams?: number;
    dimensionsCm?: { length: number; width: number; height: number };
    volumeCubicCm?: number;
  };
  standardCategoryId?: string;
  variants: {
    axes: Array<{
      code: string;
      name?: string;
      values: Array<{ valueId: string; label: string }>;
    }>;
    skus: Array<{
      sourceSkuId: string;
      enabled: boolean;
      selections?: Array<{ axisCode: string; valueId: string }>;
      imageResourceIds?: string[];
      package?: {
        weightGrams?: number;
        dimensionsCm?: { length: number; width: number; height: number };
      };
    }>;
  };
  purchasePrice?: unknown;
  resources: Array<{
    resourceId: string;
    kind: "image" | "video";
    role: string | null;
    skcId: string | null;
    sourceUrl: string;
    resourceRef: string;
    localPath: string;
    mimeType: string;
    sha256: string;
    byteSize: number;
    width: number | null;
    height: number | null;
  }>;
}

export function collectedProductCode(product: CollectedProduct): string {
  return product.source.productId;
}

export async function readCollectedProduct(
  connection: CollectionServiceConnection | undefined,
  sourceProductId: string,
): Promise<CollectedProduct> {
  if (!connection) {
    throw new PublishingRequestError(
      "collection_service_unavailable",
      "The collection service connection is not configured.",
      409,
    );
  }
  if (!sourceProductId || sourceProductId.includes("/")) {
    throw new PublishingRequestError("invalid_request", "Source product ID is required.", 400);
  }
  let product: CollectedProduct | undefined;
  if ("readCollectedProduct" in connection) {
    product = await connection.readCollectedProduct(sourceProductId);
    if (!product) {
      throw new PublishingRequestError(
        "collected_product_unavailable",
        "The collected product could not be read from the collection service.",
        404,
      );
    }
  } else {
    let response: Response;
    try {
      response = await fetch(
        `${connection.baseUrl.replace(/\/$/, "")}/v1/shared-products/${encodeURIComponent(sourceProductId)}`,
        { headers: { authorization: `Bearer ${connection.token}` } },
      );
    } catch {
      throw new PublishingRequestError(
        "collection_service_unavailable",
        "The configured collection service could not be reached.",
        409,
      );
    }
    if (!response.ok) {
      throw new PublishingRequestError(
        "collected_product_unavailable",
        "The collected product could not be read from the collection service.",
        response.status === 404 ? 404 : 409,
      );
    }
    product = (await response.json()) as CollectedProduct;
  }
  if (product.archived) {
    throw new PublishingRequestError(
      "collected_product_archived",
      "Archived collected products cannot be uploaded.",
      409,
    );
  }
  const images = Array.isArray(product.resources)
    ? product.resources.filter((resource) => resource.kind === "image")
    : [];
  if (!images.length || images.some((resource) =>
    typeof resource.localPath !== "string" || !isAbsolute(resource.localPath))) {
    throw new PublishingRequestError(
      "collected_product_media_missing",
      "The collected product has no local images.",
      409,
    );
  }
  return product;
}

export async function readCollectedAssetBytes(
  connection: CollectionServiceConnection | undefined,
  sourceProductId: string,
  resourceRef: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Uint8Array> {
  if (!connection) {
    throw new PublishingRequestError(
      "collection_service_unavailable",
      "The collection service connection is not configured.",
      409,
    );
  }
  if (!sourceProductId || sourceProductId.includes("/") || !resourceRef) {
    throw new PublishingRequestError("invalid_request", "Source product ID and resource ref are required.", 400);
  }
  let bytes: Uint8Array;
  if ("readCollectedAssetBytes" in connection) {
    const resolved = await connection.readCollectedAssetBytes(sourceProductId, resourceRef);
    if (!resolved) {
      throw new PublishingRequestError(
        "collected_product_media_missing",
        "The collected product asset could not be read from the collection service.",
        404,
      );
    }
    bytes = resolved;
  } else {
    let response: Response;
    try {
      response = await fetchImpl(
        `${connection.baseUrl.replace(/\/$/, "")}/v1/shared-products/${encodeURIComponent(sourceProductId)}/assets?ref=${encodeURIComponent(resourceRef)}`,
        {
          headers: { authorization: `Bearer ${connection.token}` },
          signal: AbortSignal.timeout(15_000),
        },
      );
    } catch {
      throw new PublishingRequestError(
        "collection_service_unavailable",
        "The configured collection service could not be reached.",
        409,
      );
    }
    if (!response.ok) {
      throw new PublishingRequestError(
        "collected_product_media_missing",
        "The collected product asset could not be read from the collection service.",
        response.status === 404 ? 404 : 409,
      );
    }
    bytes = new Uint8Array(await response.arrayBuffer());
  }
  if (!bytes.byteLength) {
    throw new PublishingRequestError(
      "collected_product_media_missing",
      "The collected product asset is empty.",
      404,
    );
  }
  return bytes;
}
