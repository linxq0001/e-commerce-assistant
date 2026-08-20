import "server-only";

export interface ImportedProductSummary {
  importedProductId: string;
  schemaVersion: string;
  source: { platform: string; productId: string };
  mediaCount: number;
  verification: "verified";
  assets: ImportedAsset[];
}

export interface ImportedAsset {
  assetRef: string;
  kind: "original-media" | "raw-evidence";
  sha256: string;
  byteSize: number;
  mimeType: string;
}

export function publishingServiceConnection() {
  return {
    baseUrl: (process.env.PUBLISHING_SERVICE_URL ?? "http://127.0.0.1:4102").replace(/\/$/, ""),
    token: process.env.PUBLISHING_SERVICE_TOKEN ?? "",
  };
}

export async function loadImportedProducts(): Promise<ImportedProductSummary[]> {
  try {
    const response = await publishingServiceFetch("/v1/imported-products");
    if (!response.ok) {
      return [];
    }
    const body = (await response.json()) as { items?: unknown };
    return Array.isArray(body.items) ? body.items as ImportedProductSummary[] : [];
  } catch {
    return [];
  }
}

export async function loadImportedProduct(
  importedProductId: string,
): Promise<ImportedProductSummary | undefined> {
  try {
    const response = await publishingServiceFetch(
      `/v1/imported-products/${encodeURIComponent(importedProductId)}`,
    );
    if (!response.ok) {
      return undefined;
    }
    return await response.json() as ImportedProductSummary;
  } catch {
    return undefined;
  }
}

export async function publishingServiceFetch(
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const connection = publishingServiceConnection();
  return fetch(`${connection.baseUrl}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${connection.token}`,
      ...init?.headers,
    },
    cache: "no-store",
  });
}
