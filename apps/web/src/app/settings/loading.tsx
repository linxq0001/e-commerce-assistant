import { PageLoadingSkeleton } from "@/components/ui/skeleton";

export default function SettingsLoading() {
  return <PageLoadingSkeleton variant="settings" label="正在加载应用设置…" />;
}
