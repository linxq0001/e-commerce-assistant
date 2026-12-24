import { PageLoadingSkeleton } from "@/components/ui/skeleton";

export default function SharedProductsLoading() {
  return <PageLoadingSkeleton variant="table" label="正在加载共享商品池…" />;
}
