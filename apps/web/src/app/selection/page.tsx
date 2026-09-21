import { ProductSelectionWorkspace } from "@/components/product-selection-workspace";

export const dynamic = "force-dynamic";

export default async function ProductSelectionPage({
  searchParams,
}: {
  searchParams?: Promise<{ notice?: string; error?: string }>;
} = {}) {
  const params = await (searchParams ?? Promise.resolve<{
    notice?: string;
    error?: string;
  }>({}));

  return (
    <ProductSelectionWorkspace
      {...(params.notice ? { notice: params.notice } : {})}
      {...(params.error ? { error: params.error } : {})}
    />
  );
}
