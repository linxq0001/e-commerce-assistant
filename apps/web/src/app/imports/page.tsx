import { ImportSnapshotPackageWorkspace } from "@/components/import-snapshot-package-workspace";
import {
  loadImportedProduct,
  loadImportedProducts,
} from "@/lib/publishing-service-client";

export const dynamic = "force-dynamic";

interface ImportsPageProps {
  searchParams: Promise<{
    importedProductId?: string;
    imported?: string;
    error?: string;
  }>;
}

export default async function ImportsPage({ searchParams }: ImportsPageProps) {
  const params = await searchParams;
  const importedProducts = await loadImportedProducts();
  const selectedProduct = params.importedProductId
    ? await loadImportedProduct(params.importedProductId)
    : importedProducts[0];

  return (
    <ImportSnapshotPackageWorkspace
      importedProducts={importedProducts}
      selectedProduct={selectedProduct}
      success={params.imported === "1"}
      error={params.error}
    />
  );
}
