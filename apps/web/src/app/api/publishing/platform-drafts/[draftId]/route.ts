import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingProxy, publishingServiceUnavailable } from "@/lib/publishing-route-response";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ draftId: string }> },
) {
  const { draftId } = await params;
  try {
    return await publishingProxy(await publishingServiceFetch(
      `/v1/platform-drafts/${encodeURIComponent(draftId)}`,
    ));
  } catch {
    return publishingServiceUnavailable();
  }
}
