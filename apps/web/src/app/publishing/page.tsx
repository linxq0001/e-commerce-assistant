import { PublishingWorkspace } from "@/components/publishing-workspace";
import { loadPublicationConsole } from "@/lib/publication-console-client";

export const dynamic = "force-dynamic";

export default async function PublishingPage({
  searchParams,
}: {
  searchParams?: Promise<{ success?: string; error?: string; draftStoreId?: string }>;
} = {}) {
  const params = await (searchParams ?? Promise.resolve<{ success?: string; error?: string }>({}));
  return <PublishingWorkspace
    data={await loadPublicationConsole()}
    {...(params.success ? { success: params.success } : {})}
    {...(params.error ? { error: params.error } : {})}
  />;
}
