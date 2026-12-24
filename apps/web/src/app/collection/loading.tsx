import { PageLoadingSkeleton } from "@/components/ui/skeleton";

export default function CollectionLoading() {
  return <PageLoadingSkeleton variant="cards" label="正在加载采集任务与通道…" />;
}
