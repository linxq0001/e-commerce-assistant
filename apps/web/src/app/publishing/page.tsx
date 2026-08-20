import { PublishingWorkspace } from "@/components/publishing-workspace";
import { loadPublishingWorkspace } from "@/lib/publishing-service-client";

export const dynamic = "force-dynamic";

export default async function PublishingPage({
  searchParams,
}: {
  searchParams?: Promise<{
    success?: string;
    error?: string;
    service?: string;
    action?: string;
    from?: string;
    to?: string;
    result?: string;
    draftStoreId?: string;
    draftStatus?: string;
    draftCategoryId?: string;
    draftIssue?: string;
  }>;
} = {}) {
  const params = await (searchParams ?? Promise.resolve<{
    success?: string;
    error?: string;
    service?: string;
    action?: string;
    from?: string;
    to?: string;
    result?: string;
    draftStoreId?: string;
    draftStatus?: string;
    draftCategoryId?: string;
    draftIssue?: string;
  }>({}));
  return <PublishingWorkspace
    data={await loadPublishingWorkspace({
      ...(params.service ? { service: params.service } : {}),
      ...(params.action ? { action: params.action } : {}),
      ...(params.from ? { from: params.from } : {}),
      ...(params.to ? { to: params.to } : {}),
      ...(params.result ? { result: params.result } : {}),
      ...(params.draftStoreId ? { draftStoreId: params.draftStoreId } : {}),
      ...(params.draftStatus ? { draftStatus: params.draftStatus } : {}),
      ...(params.draftCategoryId ? { draftCategoryId: params.draftCategoryId } : {}),
      ...(params.draftIssue ? { draftIssue: params.draftIssue } : {}),
    })}
    {...(params.success ? { success: params.success } : {})}
    {...(params.error ? { error: params.error } : {})}
  />;
}
