import { PageLoadingSkeleton } from "@/components/ui/skeleton";

export default function SelectionsLoading() {
  return <PageLoadingSkeleton variant="table" label="正在加载已入选商品…" />;
}
