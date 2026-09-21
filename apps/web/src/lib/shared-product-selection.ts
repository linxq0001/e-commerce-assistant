import type { SharedProduct } from "@/lib/collection-service-client";

export function isSelectedSharedProduct(
  product: Pick<SharedProduct, "source">,
  selectedSupplierProductIds: ReadonlySet<string>,
): boolean {
  return product.source.platform === "1688" && selectedSupplierProductIds.has(product.source.productId);
}
