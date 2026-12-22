import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingProxy, publishingServiceUnavailable } from "@/lib/publishing-route-response";

async function handle(request: Request, { params }: { params: Promise<{ draftId: string }> }) {
  const { draftId } = await params;
  try {
    return await publishingProxy(await publishingServiceFetch(
      `/v1/platform-drafts/${encodeURIComponent(draftId)}/media-classification`,
      { method: request.method },
    ));
  } catch {
    return publishingServiceUnavailable();
  }
}

export { handle as GET, handle as POST };
