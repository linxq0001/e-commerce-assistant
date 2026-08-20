import { CollectionWorkspace } from "@/components/collection-workspace";
import { loadCollectionWorkspace } from "@/lib/collection-service-client";

export const dynamic = "force-dynamic";

interface CollectionPageProps {
  searchParams: Promise<{
    error?: string;
    notice?: string;
    platform?: string;
    standardCategoryId?: string;
    qualityIssue?: string;
    archived?: string;
    offset?: string;
    hintOffset?: string;
  }>;
}

export default async function CollectionPage({ searchParams }: CollectionPageProps) {
  const params = await searchParams;
  const offset = Math.max(0, Number.parseInt(params.offset ?? "0", 10) || 0);
  const hintOffset = Math.max(0, Number.parseInt(params.hintOffset ?? "0", 10) || 0);
  const filters = {
    ...(params.platform ? { platform: params.platform } : {}),
    ...(params.standardCategoryId ? { standardCategoryId: params.standardCategoryId } : {}),
    ...(params.qualityIssue ? { qualityIssue: params.qualityIssue } : {}),
    ...(params.archived ? { archived: params.archived } : {}),
    offset,
    hintOffset,
  };
  const workspace = await loadCollectionWorkspace(filters);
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
      filters={filters}
      hasNextPage={workspace.hasNextPage}
      hasNextHintPage={workspace.hasNextHintPage}
      {...(params.notice ? { notice: params.notice } : {})}
      {...(error ? { error } : {})}
    />
  );
}
