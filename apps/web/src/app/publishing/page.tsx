import { PublishingWorkspace } from "@/components/publishing-workspace";
import { loadPublicationConsole, type ManagementParams } from "@/lib/publication-console-client";

export const dynamic = "force-dynamic";

export default async function PublishingPage({
  searchParams,
}: {
  searchParams?: Promise<ManagementParams>;
}) {
  const params = await searchParams ?? {};
  return <PublishingWorkspace
    data={await loadPublicationConsole(params)} params={params}
    {...(params.attemptId ? { attemptId: params.attemptId } : {})}
    {...(params.success ? { success: params.success } : {})}
    {...(params.error ? { error: params.error } : {})}
  />;
}
