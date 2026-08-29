import { CollectionWorkspace } from "@/components/collection-workspace";
import { loadCollectionWorkspace } from "@/lib/collection-service-client";

export const dynamic = "force-dynamic";

interface CollectionPageProps {
  searchParams: Promise<{
    error?: string;
    notice?: string;
  }>;
}

export default async function CollectionPage({ searchParams }: CollectionPageProps) {
  const params = await searchParams;
  const workspace = await loadCollectionWorkspace();
  const error =
    params.error ??
    (workspace.available ? undefined : "采集服务当前不可用。发布工作区仍可继续使用。");
  return (
    <CollectionWorkspace
      connections={workspace.connections}
      batches={workspace.batches}
      {...(params.notice ? { notice: params.notice } : {})}
      {...(error ? { error } : {})}
    />
  );
}
