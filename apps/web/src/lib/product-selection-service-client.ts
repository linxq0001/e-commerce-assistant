import "server-only";
import { selectionServiceFetch } from "@/lib/selection-service-client";
import type { ForwarderDirectory, ProductSelectionPageData } from "@/lib/product-selection-types";

export interface ProductSelectionFilters {
  productCode?: string;
  category?: string;
  recommended?: string;
  createdDate?: string;
}

export async function loadProductSelections(
  pageNumber: number,
  pageSize = 10,
  filters: ProductSelectionFilters = {},
): Promise<ProductSelectionPageData> {
  const offset = Math.max(0, pageNumber - 1) * pageSize;
  const params = new URLSearchParams({ limit: String(pageSize), offset: String(offset) });
  if (filters.productCode) params.set("productCode", filters.productCode);
  if (filters.category) params.set("category", filters.category);
  if (filters.recommended) params.set("recommended", filters.recommended);
  if (filters.createdDate) params.set("createdDate", filters.createdDate);
  try {
    const response = await selectionServiceFetch(
      `/v1/product-selections?${params}`,
    );
    if (!response.ok) throw new Error("Selection service unavailable.");
    const body = await response.json() as Omit<ProductSelectionPageData, "available">;
    return { available: true, ...body };
  } catch {
    return {
      available: false,
      items: [],
      page: { limit: pageSize, offset, total: 0 },
    };
  }
}

export async function loadSelectedSupplierProductIds(): Promise<string[]> {
  try {
    const response = await selectionServiceFetch("/v1/selected-supplier-product-ids");
    if (!response.ok) throw new Error("Selection service unavailable.");
    const body = await response.json() as { productIds?: unknown };
    return Array.isArray(body.productIds) ? body.productIds.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export async function loadForwarderDirectory(): Promise<ForwarderDirectory | null> {
  try {
    const response = await selectionServiceFetch("/v1/forwarders");
    if (!response.ok) throw new Error("Selection service unavailable.");
    return await response.json() as ForwarderDirectory;
  } catch {
    return null;
  }
}
