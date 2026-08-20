import { CollectionWorkspace } from "@/components/collection-workspace";
import { loadCollectionWorkspace } from "@/lib/collection-service-client";

export const dynamic = "force-dynamic";

interface CollectionPageProps {
  searchParams: Promise<{ error?: string }>;
}

export default async function CollectionPage({ searchParams }: CollectionPageProps) {
  const [workspace, params] = await Promise.all([
    loadCollectionWorkspace(),
    searchParams,
  ]);
  const error =
    params.error ??
    (workspace.available ? undefined : "采集服务当前不可用。发布工作区仍可继续使用。");
  return (
    <CollectionWorkspace
      connections={workspace.connections}
      batches={workspace.batches}
      products={workspace.products}
      duplicateHintCount={workspace.duplicateHintCount}
      duplicateHints={workspace.duplicateHints}
      {...(error ? { error } : {})}
    />
  );
}
